// SPDX-License-Identifier: Apache-2.0
import {createHash} from 'node:crypto';
import {
  COUCHDB_ROLES_PATH,
  couchInitialiser,
  encodeClaim,
  initDataDB,
  Role,
} from '@faims3/data-model';
import PouchDB from 'pouchdb-browser';
import {afterEach, describe, expect, it, vi} from 'vitest';
import {ATTACHMENT_FILTER_CONFIG} from './databaseHelpers';
import {
  buildHttpFallbackRemoteId,
  clearPullCheckpoints,
  computePouchPullCheckpointId,
  derivePullCheckpointScope,
  doesScopeChangeRequirePullReset,
  md5BinaryStringToBase64,
  reconcilePullCheckpointBeforeReplication,
  resolvePullCheckpointIdsForSource,
} from './pullCheckpointReset';

const PROJECT_ID = 'proj-acl-test';

function makeJwt({
  username = 'alice',
  resourceRoles = [],
  globalRoles = [],
}: {
  username?: string;
  resourceRoles?: string[];
  globalRoles?: string[];
}): string {
  const encode = (value: object) =>
    Buffer.from(JSON.stringify(value)).toString('base64url');
  const payload = {
    sub: username,
    exp: Math.floor(Date.now() / 1000) + 3600,
    server: 'https://conductor.example',
    name: username,
    [COUCHDB_ROLES_PATH]: [...globalRoles, ...resourceRoles],
    resourceRoles,
    globalRoles,
  };
  return `${encode({alg: 'none', typ: 'JWT'})}.${encode(payload)}.`;
}

const guestJwt = (username = 'alice') =>
  makeJwt({
    username,
    resourceRoles: [
      encodeClaim({resourceId: PROJECT_ID, claim: Role.PROJECT_GUEST}),
    ],
  });

const contributorJwt = (username = 'alice') =>
  makeJwt({
    username,
    resourceRoles: [
      encodeClaim({resourceId: PROJECT_ID, claim: Role.PROJECT_CONTRIBUTOR}),
    ],
  });

const adminJwt = (username = 'admin-user') =>
  makeJwt({
    username,
    globalRoles: [Role.GENERAL_ADMIN],
  });

type TestMemoryDb = PouchDB.Database<any> & {id: () => Promise<string>};

const createdDbs: TestMemoryDb[] = [];
let dbCounter = 0;

function createMemoryDb(prefix: string): TestMemoryDb {
  const db = new PouchDB(`${prefix}-${Date.now()}-${++dbCounter}`, {
    adapter: 'memory',
  }) as TestMemoryDb;
  createdDbs.push(db);
  return db;
}

afterEach(async () => {
  while (createdDbs.length > 0) {
    const db = createdDbs.pop()!;
    try {
      await db.destroy();
    } catch {
      /* already destroyed */
    }
  }
});

function installSimulatedProxyFilter(
  remote: TestMemoryDb,
  hiddenDocId: string,
  isGuest: () => boolean
) {
  const realChanges = remote.changes.bind(remote);
  const changesSpy = vi.fn((opts?: PouchDB.Core.ChangesOptions) => {
    const feed = realChanges(opts);
    const originalOn = feed.on.bind(feed);
    (feed as any).on = (event: string, listener: (...args: any[]) => void) => {
      if (event === 'change') {
        return originalOn('change', (change: {id: string}, ...rest: any[]) => {
          if (isGuest() && change.id === hiddenDocId) {
            return;
          }
          listener(change, ...rest);
        });
      }
      return originalOn(event, listener);
    };
    const originalThen = feed.then.bind(feed);
    // PouchDB's Changes emitter is already a Promise/thenable; wrap its `then`
    // in place so simulated proxy filtering strips hidden rows from `results`.
    // oxlint-disable-next-line unicorn/no-thenable
    Object.defineProperty(feed, 'then', {
      configurable: true,
      value: (
        onFulfilled?: (val: any) => any,
        onRejected?: (err: any) => any
      ) =>
        originalThen((res: any) => {
          if (isGuest() && res?.results) {
            res = {
              ...res,
              results: res.results.filter(
                (row: {id: string}) => row.id !== hiddenDocId
              ),
            };
          }
          return onFulfilled ? onFulfilled(res) : res;
        }, onRejected),
    });
    return feed;
  });
  (remote as any).changes = changesSpy;
  return changesSpy;
}

describe('md5BinaryStringToBase64 (RFC 1321 + SparkMD5 appendBinary parity)', () => {
  const nodeBinaryMd5Base64 = (input: string) =>
    createHash('md5').update(Buffer.from(input, 'latin1')).digest('base64');

  it.each([
    '',
    'a',
    'abc',
    'message digest',
    'abcdefghijklmnopqrstuvwxyz',
    'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789',
    'a'.repeat(55),
    'a'.repeat(56),
    'a'.repeat(63),
    'a'.repeat(64),
    'a'.repeat(65),
    'a'.repeat(200),
    'uuid-1234-data-proj_local_id_viewattachment_filter/attachment_filter',
    // High-bit latin-1 characters exercise SparkMD5's `charCodeAt & 0xff` path
    'caf\u00e9-\u00ff-\u0141',
  ])('matches Node MD5 base64 digest for input %j', input => {
    expect(md5BinaryStringToBase64(input)).toBe(nodeBinaryMd5Base64(input));
  });

  it('replaces "/" with "." and "+" with "_" in computed checkpoint IDs', () => {
    // Search a small deterministic range for inputs whose base64 MD5 contains
    // '+' and '/' so we prove both PouchDB character substitutions run.
    let sawSlash = false;
    let sawPlus = false;
    for (let i = 0; i < 200 && (!sawSlash || !sawPlus); i++) {
      const srcId = `src-${i}`;
      const targetId = `target-${i}`;
      const rawB64 = md5BinaryStringToBase64(srcId + targetId);
      const id = computePouchPullCheckpointId({srcId, targetId});
      expect(id.startsWith('_local/')).toBe(true);
      expect(id).not.toContain('+');
      expect(id.slice('_local/'.length)).not.toContain('/');
      if (rawB64.includes('/')) {
        sawSlash = true;
        expect(id).toBe(
          '_local/' + rawB64.replace(/\//g, '.').replace(/\+/g, '_')
        );
      }
      if (rawB64.includes('+')) {
        sawPlus = true;
        expect(id).toBe(
          '_local/' + rawB64.replace(/\//g, '.').replace(/\+/g, '_')
        );
      }
    }
    expect(sawSlash).toBe(true);
    expect(sawPlus).toBe(true);
  });
});

describe('PouchDB internal contract guards (real pouchdb-browser)', () => {
  it('computes the exact _local/<repId> written by unfiltered PouchDB.replicate (checkpoint: target)', async () => {
    const remote = createMemoryDb('contract-remote-unfiltered');
    const local = createMemoryDb('contract-local-unfiltered');

    await remote.put({_id: 'rec-1', created_by: 'bob', type: 'record'});

    await PouchDB.replicate(remote, local, {checkpoint: 'target'});

    const expectedId = computePouchPullCheckpointId({
      srcId: await remote.id(),
      targetId: await local.id(),
    });

    const checkpointDoc = await local.get<{
      replicator: string;
      last_seq: number | string;
    }>(expectedId);
    expect(checkpointDoc.replicator).toBe('pouchdb');
    expect(checkpointDoc.last_seq).toBeTruthy();

    // Source must NOT have a checkpoint when checkpoint === 'target'
    await expect(remote.get(expectedId)).rejects.toMatchObject({status: 404});
  });

  it('computes the exact _local/<repId> written by ATTACHMENT_FILTER_CONFIG (_view) pull replication', async () => {
    const remote = createMemoryDb('contract-remote-filtered');
    const local = createMemoryDb('contract-local-filtered');

    // Install the real FAIMS attachment_filter design document used in prod.
    await couchInitialiser({
      db: remote as any,
      content: initDataDB({projectId: PROJECT_ID}),
      config: {applyPermissions: false, forceWrite: true},
    });
    await remote.put({_id: 'rec-1', created_by: 'bob', type: 'record'});

    await PouchDB.replicate(remote, local, {
      checkpoint: 'target',
      ...ATTACHMENT_FILTER_CONFIG,
    });

    const expectedFilteredId = computePouchPullCheckpointId({
      srcId: await remote.id(),
      targetId: await local.id(),
      filter: ATTACHMENT_FILTER_CONFIG.filter,
      view: ATTACHMENT_FILTER_CONFIG.view,
    });
    const unfilteredId = computePouchPullCheckpointId({
      srcId: await remote.id(),
      targetId: await local.id(),
    });

    expect(expectedFilteredId).not.toBe(unfilteredId);

    const checkpointDoc = await local.get<{
      replicator: string;
      last_seq: number | string;
    }>(expectedFilteredId);
    expect(checkpointDoc.replicator).toBe('pouchdb');
    expect(checkpointDoc.last_seq).toBeTruthy();
  });

  it('clearPullCheckpoints deletes BOTH unfiltered and attachment-filtered checkpoints in one pass', async () => {
    const remote = createMemoryDb('contract-remote-both');
    const local = createMemoryDb('contract-local-both');

    await couchInitialiser({
      db: remote as any,
      content: initDataDB({projectId: PROJECT_ID}),
      config: {applyPermissions: false, forceWrite: true},
    });
    await remote.put({_id: 'rec-1', created_by: 'bob', type: 'record'});

    // Run both filter variants so two distinct _local/ checkpoints exist.
    await PouchDB.replicate(remote, local, {checkpoint: 'target'});
    await PouchDB.replicate(remote, local, {
      checkpoint: 'target',
      ...ATTACHMENT_FILTER_CONFIG,
    });

    const [unfilteredId, filteredId] = resolvePullCheckpointIdsForSource(
      await remote.id(),
      await local.id()
    );
    await expect(local.get(unfilteredId)).resolves.toBeDefined();
    await expect(local.get(filteredId)).resolves.toBeDefined();

    const result = await clearPullCheckpoints({
      localDb: local,
      remoteDb: remote,
    });

    expect(result).toEqual({
      status: 'cleared',
      removedCount: 2,
      remotePouchId: await remote.id(),
    });
    await expect(local.get(unfilteredId)).rejects.toMatchObject({status: 404});
    await expect(local.get(filteredId)).rejects.toMatchObject({status: 404});
  });

  it('end-to-end guest -> contributor replay: pulls previously-filtered docs while preserving unsynced local records', async () => {
    const remote = createMemoryDb('e2e-proxy-remote');
    const local = createMemoryDb('e2e-proxy-local');

    // Existing remote records: Bob's record (hidden from guest Alice) and
    // Alice's own record (visible to guest Alice).
    await remote.put({_id: 'rec-bob-1', created_by: 'bob', title: 'Bob 1'});
    await remote.put({
      _id: 'rec-alice-1',
      created_by: 'alice',
      title: 'Alice 1',
    });

    // Unsynced local record written offline by Alice — must survive reset!
    await local.put({
      _id: 'rec-alice-local-unsynced',
      created_by: 'alice',
      title: 'Offline draft',
    });

    // Simulate couch-auth-proxy filtering `_changes` for PROJECT_GUEST Alice:
    // Bob's rows are stripped from both the `'change'` stream and final
    // `results` array while `last_seq` still advances to CouchDB's real head.
    let actingAsGuest = true;
    const changesSpy = installSimulatedProxyFilter(
      remote,
      'rec-bob-1',
      () => actingAsGuest
    );

    // 1. Initial sync as PROJECT_GUEST
    await PouchDB.replicate(remote, local, {checkpoint: 'target'});
    await expect(local.get('rec-alice-1')).resolves.toMatchObject({
      title: 'Alice 1',
    });
    await expect(local.get('rec-bob-1')).rejects.toMatchObject({status: 404});

    // 2. Upgrade Alice to PROJECT_CONTRIBUTOR on the server (proxy stops filtering)
    actingAsGuest = false;

    // 3. Reproduce the edge case: WITHOUT clearing checkpoint, PouchDB resumes
    //    from the guest's advanced `last_seq` and still misses Bob's record!
    await PouchDB.replicate(remote, local, {checkpoint: 'target'});
    await expect(local.get('rec-bob-1')).rejects.toMatchObject({status: 404});

    // 4. Apply our fix: clear pull checkpoints, then run normal replication
    const cleared = await clearPullCheckpoints({
      localDb: local,
      remoteDb: remote,
    });
    expect(cleared.status).toBe('cleared');
    if (cleared.status === 'cleared') {
      expect(cleared.removedCount).toBe(1);
    }

    await PouchDB.replicate(remote, local, {checkpoint: 'target'});

    // 5. Bob's pre-existing record is now pulled, Alice's records (including
    //    her unsynced local draft) are intact, and a new checkpoint was written
    //    so subsequent syncs resume incrementally instead of from 0.
    await expect(local.get('rec-bob-1')).resolves.toMatchObject({
      title: 'Bob 1',
    });
    await expect(local.get('rec-alice-1')).resolves.toMatchObject({
      title: 'Alice 1',
    });
    await expect(local.get('rec-alice-local-unsynced')).resolves.toMatchObject({
      title: 'Offline draft',
    });

    const newCheckpointId = computePouchPullCheckpointId({
      srcId: await remote.id(),
      targetId: await local.id(),
    });
    const newCheckpoint = await local.get<{last_seq: number | string}>(
      newCheckpointId
    );
    expect(newCheckpoint.last_seq).toBeTruthy();

    // Verify next incremental sync starts from the new checkpoint, NOT 0.
    changesSpy.mockClear();
    await PouchDB.replicate(remote, local, {checkpoint: 'target'});
    expect(changesSpy).toHaveBeenCalledWith(
      expect.objectContaining({since: newCheckpoint.last_seq})
    );
  });

  it('end-to-end guest -> contributor replay under default ATTACHMENT_FILTER_CONFIG (_view) pull mode', async () => {
    const remote = createMemoryDb('e2e-filtered-remote');
    const local = createMemoryDb('e2e-filtered-local');

    await couchInitialiser({
      db: remote as any,
      content: initDataDB({projectId: PROJECT_ID}),
      config: {applyPermissions: false, forceWrite: true},
    });
    await remote.put({_id: 'rec-bob-1', created_by: 'bob', title: 'Bob 1'});
    await remote.put({
      _id: 'rec-alice-1',
      created_by: 'alice',
      title: 'Alice 1',
    });

    let actingAsGuest = true;
    installSimulatedProxyFilter(remote, 'rec-bob-1', () => actingAsGuest);

    // Initial filtered sync as guest
    await PouchDB.replicate(remote, local, {
      checkpoint: 'target',
      ...ATTACHMENT_FILTER_CONFIG,
    });
    await expect(local.get('rec-alice-1')).resolves.toMatchObject({
      title: 'Alice 1',
    });
    await expect(local.get('rec-bob-1')).rejects.toMatchObject({status: 404});

    // Upgrade to contributor, clear checkpoints, and re-replicate with same filter
    actingAsGuest = false;
    const cleared = await clearPullCheckpoints({
      localDb: local,
      remoteDb: remote,
    });
    expect(cleared).toEqual({
      status: 'cleared',
      removedCount: 1,
      remotePouchId: await remote.id(),
    });

    await PouchDB.replicate(remote, local, {
      checkpoint: 'target',
      ...ATTACHMENT_FILTER_CONFIG,
    });
    await expect(local.get('rec-bob-1')).resolves.toMatchObject({
      title: 'Bob 1',
    });
  });
});

describe('HttpPouch.id() silent-fallback guards', () => {
  it('defers when remote.info() rejects and no cachedRemotePouchId exists (does not trust fallback remote.id())', async () => {
    const local = createMemoryDb('fallback-defer-local');
    const trueOnlineRemoteId = 'couch-uuid-abc123data-proj-1';
    const fallbackUrlRemoteId = buildHttpFallbackRemoteId(
      'https://proxy.example:5985',
      'data-proj-1'
    );

    // Seed the real online checkpoint in localDb
    const trueCheckpointId = computePouchPullCheckpointId({
      srcId: trueOnlineRemoteId,
      targetId: await local.id(),
    });
    await local.put({_id: trueCheckpointId, last_seq: '50-abc'});

    // Simulate offline HttpPouch: info() rejects, id() silently returns URL!
    const offlineRemote = {
      info: vi.fn().mockRejectedValue(new Error('Failed to fetch')),
      id: vi.fn().mockResolvedValue(fallbackUrlRemoteId),
    } as unknown as TestMemoryDb;

    const result = await clearPullCheckpoints({
      localDb: local,
      remoteDb: offlineRemote,
      cachedRemotePouchId: undefined,
      connectionConfiguration: {
        couchUrl: 'https://proxy.example:5985',
        databaseName: 'data-proj-1',
      },
    });

    expect(result).toEqual({status: 'deferred'});
    // Offline fallback id() must NOT have been called
    expect(offlineRemote.id).not.toHaveBeenCalled();
    // Real checkpoint is still present, awaiting next online retry
    await expect(local.get(trueCheckpointId)).resolves.toMatchObject({
      last_seq: '50-abc',
    });
  });

  it('clears the true online checkpoint even when offline if cachedRemotePouchId is known', async () => {
    const local = createMemoryDb('fallback-cached-local');
    const trueOnlineRemoteId = 'couch-uuid-abc123data-proj-1';
    const fallbackUrlRemoteId = buildHttpFallbackRemoteId(
      'https://proxy.example:5985/',
      'data-proj-1'
    );

    const trueCheckpointId = computePouchPullCheckpointId({
      srcId: trueOnlineRemoteId,
      targetId: await local.id(),
    });
    const fallbackCheckpointId = computePouchPullCheckpointId({
      srcId: fallbackUrlRemoteId,
      targetId: await local.id(),
    });
    await local.put({_id: trueCheckpointId, last_seq: '50-abc'});
    await local.put({_id: fallbackCheckpointId, last_seq: '10-def'});

    const offlineRemote = {
      info: vi.fn().mockRejectedValue(new Error('offline')),
      id: vi.fn().mockResolvedValue(fallbackUrlRemoteId),
    } as unknown as TestMemoryDb;

    const result = await clearPullCheckpoints({
      localDb: local,
      remoteDb: offlineRemote,
      cachedRemotePouchId: trueOnlineRemoteId,
      connectionConfiguration: {
        couchUrl: 'https://proxy.example:5985/',
        databaseName: 'data-proj-1',
      },
    });

    expect(result).toEqual({
      status: 'cleared',
      removedCount: 2,
      remotePouchId: trueOnlineRemoteId,
    });
    await expect(local.get(trueCheckpointId)).rejects.toMatchObject({
      status: 404,
    });
    await expect(local.get(fallbackCheckpointId)).rejects.toMatchObject({
      status: 404,
    });
  });

  it('buildHttpFallbackRemoteId normalises trailing slashes to match HttpPouch genDBUrl', () => {
    expect(
      buildHttpFallbackRemoteId('http://localhost:5985', 'data-proj-1')
    ).toBe('http://localhost:5985/data-proj-1/');
    expect(
      buildHttpFallbackRemoteId('http://localhost:5985/', '/data-proj-1/')
    ).toBe('http://localhost:5985/data-proj-1/');
  });
});

describe('derivePullCheckpointScope & doesScopeChangeRequirePullReset', () => {
  it('derives canReadAll=false for PROJECT_GUEST and canReadAll=true for contributor/admin', () => {
    expect(derivePullCheckpointScope(guestJwt('alice'), PROJECT_ID)).toEqual({
      username: 'alice',
      canReadAll: false,
    });
    expect(
      derivePullCheckpointScope(contributorJwt('alice'), PROJECT_ID)
    ).toEqual({
      username: 'alice',
      canReadAll: true,
    });
    expect(derivePullCheckpointScope(adminJwt('root'), PROJECT_ID)).toEqual({
      username: 'root',
      canReadAll: true,
    });
  });

  it('returns undefined fail-soft for empty or unparseable JWT fixtures', () => {
    expect(derivePullCheckpointScope('', PROJECT_ID)).toBeUndefined();
    expect(derivePullCheckpointScope('jwt-123', PROJECT_ID)).toBeUndefined();
  });

  it('evaluates the full scope-transition truth table accurately', () => {
    const guestAlice = {username: 'alice', canReadAll: false};
    const guestBob = {username: 'bob', canReadAll: false};
    const contribAlice = {username: 'alice', canReadAll: true};
    const contribBob = {username: 'bob', canReadAll: true};

    // Upgrades & cross-guest switches MUST reset
    expect(doesScopeChangeRequirePullReset(guestAlice, contribAlice)).toBe(
      true
    );
    expect(doesScopeChangeRequirePullReset(guestAlice, contribBob)).toBe(true);
    expect(doesScopeChangeRequirePullReset(guestAlice, guestBob)).toBe(true);

    // Unknown prior scope (pre-migration / preserved local DB) resets once
    expect(doesScopeChangeRequirePullReset(undefined, guestAlice)).toBe(true);
    expect(doesScopeChangeRequirePullReset(undefined, contribAlice)).toBe(true);

    // Same user unchanged, contributor->contributor, downgrade, or unknown next
    expect(doesScopeChangeRequirePullReset(guestAlice, guestAlice)).toBe(false);
    expect(doesScopeChangeRequirePullReset(contribAlice, contribAlice)).toBe(
      false
    );
    expect(doesScopeChangeRequirePullReset(contribAlice, contribBob)).toBe(
      false
    );
    expect(doesScopeChangeRequirePullReset(contribAlice, guestAlice)).toBe(
      false
    );
    expect(doesScopeChangeRequirePullReset(guestAlice, undefined)).toBe(false);
  });

  it('reconcilePullCheckpointBeforeReplication makes zero network/DB calls when scope is unchanged', async () => {
    const local = {
      id: vi.fn(),
      get: vi.fn(),
      remove: vi.fn(),
    } as unknown as TestMemoryDb;
    const remote = {
      info: vi.fn(),
      id: vi.fn(),
    } as unknown as TestMemoryDb;

    const scope = {username: 'alice', canReadAll: false};
    const result = await reconcilePullCheckpointBeforeReplication({
      localDb: local,
      remoteDb: remote,
      previousScope: scope,
      nextScope: scope,
      cachedRemotePouchId: 'uuid-data-proj',
      pullActive: true,
    });

    expect(result).toEqual({
      status: 'unchanged',
      pullCheckpointScope: scope,
      pullCheckpointRemoteId: 'uuid-data-proj',
    });
    expect(remote.info).not.toHaveBeenCalled();
    expect(remote.id).not.toHaveBeenCalled();
    expect(local.id).not.toHaveBeenCalled();
  });

  it('records downgraded scope only when pullActive=true so contributor -> guest -> contributor resets on re-upgrade', async () => {
    const contrib = {username: 'alice', canReadAll: true};
    const guest = {username: 'alice', canReadAll: false};

    const pushOnlyDowngrade = await reconcilePullCheckpointBeforeReplication({
      localDb: undefined,
      remoteDb: undefined,
      previousScope: contrib,
      nextScope: guest,
      cachedRemotePouchId: 'uuid-data-proj',
      pullActive: false,
    });
    expect(pushOnlyDowngrade.pullCheckpointScope).toEqual(contrib);

    const pullActiveDowngrade = await reconcilePullCheckpointBeforeReplication({
      localDb: undefined,
      remoteDb: undefined,
      previousScope: contrib,
      nextScope: guest,
      cachedRemotePouchId: 'uuid-data-proj',
      pullActive: true,
    });
    expect(pullActiveDowngrade.pullCheckpointScope).toEqual(guest);
    expect(
      doesScopeChangeRequirePullReset(
        pullActiveDowngrade.pullCheckpointScope,
        contrib
      )
    ).toBe(true);
  });

  it('preserves previousScope when deferred offline so the next online reconciliation retries', async () => {
    const local = createMemoryDb('reconcile-defer-local');
    const offlineRemote = {
      info: vi.fn().mockRejectedValue(new Error('offline')),
      id: vi.fn(),
    } as unknown as PouchDB.Database<any>;

    const guest = {username: 'alice', canReadAll: false};
    const contrib = {username: 'alice', canReadAll: true};

    const deferred = await reconcilePullCheckpointBeforeReplication({
      localDb: local,
      remoteDb: offlineRemote,
      previousScope: guest,
      nextScope: contrib,
      cachedRemotePouchId: undefined,
      pullActive: true,
    });

    expect(deferred).toEqual({
      status: 'deferred',
      pullCheckpointScope: guest,
      pullCheckpointRemoteId: undefined,
    });
  });

  it('completely bypasses checkpoint clearing and remote probes when enabled=false', async () => {
    const local = createMemoryDb('reconcile-disabled-local');
    const remote = createMemoryDb('reconcile-disabled-remote');
    const remoteId = await remote.id();
    const checkpointId = computePouchPullCheckpointId({
      srcId: remoteId,
      targetId: await local.id(),
    });
    await local.put({_id: checkpointId, last_seq: '42-guest'});
    const infoSpy = vi.spyOn(remote, 'info');

    const guest = {username: 'alice', canReadAll: false};
    const contrib = {username: 'alice', canReadAll: true};

    const result = await reconcilePullCheckpointBeforeReplication({
      localDb: local,
      remoteDb: remote,
      previousScope: guest,
      nextScope: contrib,
      cachedRemotePouchId: remoteId,
      pullActive: true,
      enabled: false,
    });

    expect(result).toEqual({
      status: 'unchanged',
      pullCheckpointScope: guest,
      pullCheckpointRemoteId: remoteId,
    });
    expect(infoSpy).not.toHaveBeenCalled();
    await expect(local.get(checkpointId)).resolves.toMatchObject({
      last_seq: '42-guest',
    });
  });
});
