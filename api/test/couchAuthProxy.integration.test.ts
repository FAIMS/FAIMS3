// SPDX-License-Identifier: Apache-2.0
/**
 * Integration tests for couch-auth-proxy guest/contributor ACL on data DBs.
 *
 * Ownership under test: proxy installs `_design/acl` (map/validate_doc_update); FAIMS patches
 * `dbacl` and enforces `faims_acl_shape` — see `Authorisation/SyncAccessControl.md`.
 *
 * Requires a live stack:
 *   - CouchDB on COUCHDB_INTERNAL_URL (admin)
 *   - couch-auth-proxy on COUCHDB_PUBLIC_URL
 *
 * Auth uses Couch `_users` + Basic through the proxy with FAIMS-encoded role
 * tokens (`projectId||ROLE`). That matches production JWT `_couchdb.roles`
 * after Couch session resolution.
 *
 * Run (stack up):
 *   pnpm --filter=@faims3/api run test:couch-auth-proxy
 *
 * TODO: Fold these scenarios into `@faims3/e2e` and/or improve the CI harness
 * so general integration tests (live Couch + couch-auth-proxy) can run
 * without a one-off package script. Prefer e2e for guest isolation coverage
 * once that path is solid; keep this file as a local/manual proof until then.
 */
import {afterAll, beforeAll, describe, expect, it} from 'vitest';
import PouchDB from 'pouchdb';
import {
  couchInitialiser,
  encodeClaim,
  ensureDataDbAclOverlay,
  initDataDB,
  isPouchNotFound,
  Role,
} from '@faims3/data-model';

const INTERNAL_URL =
  process.env.COUCHDB_INTERNAL_URL ?? 'http://localhost:5984';
const PUBLIC_URL = process.env.COUCHDB_PUBLIC_URL ?? 'http://localhost:5985';
const COUCH_USER = process.env.COUCHDB_USER ?? 'admin';
const COUCH_PASSWORD =
  process.env.COUCHDB_PASSWORD ?? 'aSecretPasswordThatCantBeGuessed';

const PROJECT_ID = `acl-it-${Date.now()}`;
const DATA_DB = `data-${PROJECT_ID}`;

async function proxyReady(): Promise<boolean> {
  try {
    const res = await fetch(`${PUBLIC_URL}/_couch-auth-proxy/health`);
    return res.ok;
  } catch {
    return false;
  }
}

function adminDbUrl(dbName: string): string {
  const u = new URL(INTERNAL_URL);
  u.username = COUCH_USER;
  u.password = COUCH_PASSWORD;
  return `${u.toString().replace(/\/$/, '')}/${dbName}`;
}

function publicAuthedUrl(name: string, password: string, path = ''): string {
  const u = new URL(PUBLIC_URL);
  u.username = name;
  u.password = password;
  const base = u.toString().replace(/\/$/, '');
  return path ? `${base}/${path.replace(/^\//, '')}` : base;
}

async function ensureCouchUser(args: {
  name: string;
  password: string;
  roles: string[];
}): Promise<void> {
  const usersDb = new PouchDB(adminDbUrl('_users'));
  const id = `org.couchdb.user:${args.name}`;
  const doc = {
    _id: id,
    name: args.name,
    password: args.password,
    roles: args.roles,
    type: 'user',
  };
  try {
    const existing = await usersDb.get(id);
    await usersDb.put({...doc, _rev: existing._rev});
  } catch {
    await usersDb.put(doc);
  }
}

function userDb(name: string, password: string): PouchDB.Database {
  return new PouchDB(`${publicAuthedUrl(name, password)}/${DATA_DB}`);
}

function couchErrorInfo(err: unknown): {
  status?: unknown;
  statusCode?: unknown;
  name?: unknown;
  message?: unknown;
} {
  return err && typeof err === 'object'
    ? (err as {
        status?: unknown;
        statusCode?: unknown;
        name?: unknown;
        message?: unknown;
      })
    : {};
}

async function expectNotFound(p: Promise<unknown>): Promise<void> {
  try {
    await p;
    expect.fail('expected document access to fail');
  } catch (err: unknown) {
    const e = couchErrorInfo(err);
    const status = e.status || e.statusCode || e.name;
    // Proxy may briefly return 503 while the ACL follower starts; treat other
    // denials as isolation success.
    expect([404, 403, 'not_found', 'forbidden']).toContain(status);
  }
}

async function expectForbidden(p: Promise<unknown>): Promise<void> {
  try {
    await p;
    expect.fail('expected write to be forbidden');
  } catch (err: unknown) {
    const e = couchErrorInfo(err);
    const status = e.status || e.statusCode || e.name;
    expect([403, 404, 'forbidden', 'not_found']).toContain(status);
  }
}

/**
 * Wait until the proxy ACL cache/follower is ready for this DB handle
 * (non-admin GET succeeds or 404/403). Separate from **warm** below, which
 * pings via the public URL so `_design/acl` is installed.
 */
async function waitForAclReady(db: PouchDB.Database): Promise<void> {
  const deadline = Date.now() + 30000;
  let lastErr: unknown;
  while (Date.now() < deadline) {
    try {
      await db.info();
      return;
    } catch (err: unknown) {
      lastErr = err;
      const e = couchErrorInfo(err);
      const msg = String(e.message || err);
      if (!msg.includes('ACL cache unavailable') && e.status !== 503) {
        // info() itself can 404 for non-members; any non-503 means follower up
        if (e.status === 404 || e.status === 403) return;
        throw err;
      }
      await new Promise(r => setTimeout(r, 500));
    }
  }
  throw lastErr instanceof Error
    ? lastErr
    : new Error(`ACL cache not ready: ${String(lastErr)}`);
}

/**
 * Seed PUT with a short retry for transient proxy/Couch errors (503, ACL cache
 * not ready). couch-auth-proxy 1.4.1+ fixed Location double-wrap 500 on PUT/COPY;
 * keep a light retry for remaining flakiness under load.
 */
async function putWithRetry(
  db: PouchDB.Database,
  doc: Record<string, unknown>,
  attempts = 3
): Promise<PouchDB.Core.Response> {
  let lastErr: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await db.put(
        doc as PouchDB.Core.PutDocument<Record<string, unknown>>
      );
    } catch (err: unknown) {
      lastErr = err;
      const e = couchErrorInfo(err);
      const status = e.status || e.statusCode;
      const msg = String(e.message || err);
      const retryable =
        status === 500 ||
        status === 503 ||
        msg.includes('Internal server error') ||
        msg.includes('ACL cache unavailable');
      if (!retryable || i === attempts - 1) throw err;
      await new Promise(r => setTimeout(r, 250 * (i + 1)));
    }
  }
  throw lastErr;
}

describe('couch-auth-proxy data DB ACL', () => {
  let shouldRun = false;
  const guestA = `guest-a-${PROJECT_ID}`;
  const guestB = `guest-b-${PROJECT_ID}`;
  const contributor = `contrib-${PROJECT_ID}`;
  const password = 'test-pass-acl';

  const guestRole = encodeClaim({
    resourceId: PROJECT_ID,
    claim: Role.PROJECT_GUEST,
  });
  const contributorRole = encodeClaim({
    resourceId: PROJECT_ID,
    claim: Role.PROJECT_CONTRIBUTOR,
  });

  const recordId = `rec-${PROJECT_ID}-1`;
  const revId = `frev-${PROJECT_ID}-1`;
  const avpId = `avp-${PROJECT_ID}-1`;

  beforeAll(async () => {
    shouldRun = await proxyReady();
    if (!shouldRun) {
      const msg =
        `couch-auth-proxy not reachable at ${PUBLIC_URL}/_couch-auth-proxy/health. ` +
        `Start with: docker compose up -d couchdb couch-auth-proxy`;
      // In CI the e2e job ("Run couch-auth-proxy ACL integration tests") must
      // bring the stack up — skip would hide a broken compose/image pin.
      if (process.env.CI === 'true' || process.env.CI === '1') {
        throw new Error(msg);
      }
      // eslint-disable-next-line no-console
      console.warn(`Skipping couch-auth-proxy integration tests (${msg})`);
      return;
    }

    // Fresh DB each run (ignore missing)
    try {
      await new PouchDB(adminDbUrl(DATA_DB)).destroy();
    } catch {
      /* ignore */
    }

    const adminData = new PouchDB(adminDbUrl(DATA_DB));
    await couchInitialiser({
      db: adminData as any,
      content: initDataDB({projectId: PROJECT_ID}),
      config: {applyPermissions: true, forceWrite: true},
    });

    // Warm: ping via public URL so the proxy installs `_design/acl`, then
    // patch FAIMS dbacl (admin/internal path alone never triggers auto-install).
    const warmAuth = Buffer.from(`${COUCH_USER}:${COUCH_PASSWORD}`).toString(
      'base64'
    );
    const warmRes = await fetch(`${PUBLIC_URL.replace(/\/$/, '')}/${DATA_DB}`, {
      headers: {Authorization: `Basic ${warmAuth}`},
    });
    if (!warmRes.ok && warmRes.status !== 503) {
      throw new Error(
        `Failed to warm proxy ACL for ${DATA_DB}: HTTP ${warmRes.status}`
      );
    }
    const overlay = await ensureDataDbAclOverlay({
      db: adminData,
      projectId: PROJECT_ID,
    });
    if (overlay.status === 'missing_proxy_ddoc') {
      throw new Error(
        `Proxy did not install _design/acl on ${DATA_DB} after warm`
      );
    }

    await ensureCouchUser({
      name: guestA,
      password,
      roles: [guestRole],
    });
    await ensureCouchUser({
      name: guestB,
      password,
      roles: [guestRole],
    });
    await ensureCouchUser({
      name: contributor,
      password,
      roles: [contributorRole],
    });

    const dbA = userDb(guestA, password);
    await waitForAclReady(dbA);

    await putWithRetry(dbA, {
      _id: recordId,
      record_format_version: 1,
      created: new Date().toISOString(),
      created_by: guestA,
      revisions: [revId],
      heads: [revId],
      type: 'FormA',
    });
    await putWithRetry(dbA, {
      _id: revId,
      revision_format_version: 1,
      avps: {field1: avpId},
      record_id: recordId,
      parents: [],
      created: new Date().toISOString(),
      created_by: guestA,
      type: 'FormA',
    });
    await putWithRetry(dbA, {
      _id: avpId,
      avp_format_version: 1,
      type: 'faims-core::String',
      data: 'secret-from-a',
      revision_id: revId,
      record_id: recordId,
      created: new Date().toISOString(),
      created_by: guestA,
    });

    // Attachment on the revision doc (JSON doc + putAttachment path)
    const revDoc = await dbA.get<{_rev: string}>(revId);
    await dbA.putAttachment(
      revId,
      'photo.txt',
      revDoc._rev,
      Buffer.from('private-bytes'),
      'text/plain'
    );
  }, 90_000);

  afterAll(async () => {
    if (!shouldRun) return;
    try {
      const adminData = new PouchDB(adminDbUrl(DATA_DB));
      await adminData.destroy();
    } catch {
      /* ignore */
    }
  });

  it('isolates guest records from another guest (get / allDocs / changes)', async ctx => {
    if (!shouldRun) ctx.skip();
    const dbB = userDb(guestB, password);
    await waitForAclReady(dbB);

    await expectNotFound(dbB.get(recordId));
    await expectNotFound(dbB.get(revId));
    await expectNotFound(dbB.get(avpId));

    const bAll = await dbB.allDocs({include_docs: true});
    const bIds = new Set(bAll.rows.map(r => r.id));
    expect(bIds.has(recordId)).toBe(false);
    expect(bIds.has(revId)).toBe(false);
    expect(bIds.has(avpId)).toBe(false);

    // Keyed lists may return placeholders — assert no document body leak
    const keyed = await dbB.allDocs({
      keys: [recordId, revId, avpId],
      include_docs: true,
    });
    for (const row of keyed.rows as Array<{
      id?: string;
      doc?: unknown;
      error?: string;
      value?: {deleted?: boolean};
    }>) {
      expect(row.doc == null || Boolean(row.error)).toBe(true);
      if (row.doc) {
        expect.fail('keyed allDocs must not return denied document bodies');
      }
    }

    const changes = await dbB.changes({include_docs: true, since: 0});
    const changeIds = new Set(changes.results.map(r => r.id));
    expect(changeIds.has(recordId)).toBe(false);
    expect(changeIds.has(revId)).toBe(false);
    expect(changeIds.has(avpId)).toBe(false);
  }, 90_000);

  it('denies guest B attachment GET and bulk_get body leak', async ctx => {
    if (!shouldRun) ctx.skip();
    const auth = Buffer.from(`${guestB}:${password}`).toString('base64');
    const attUrl = `${PUBLIC_URL.replace(/\/$/, '')}/${DATA_DB}/${revId}/photo.txt`;
    const attRes = await fetch(attUrl, {
      headers: {Authorization: `Basic ${auth}`},
    });
    expect([404, 403]).toContain(attRes.status);
    const attText = await attRes.text();
    expect(attText).not.toContain('private-bytes');

    const bulkUrl = `${PUBLIC_URL.replace(/\/$/, '')}/${DATA_DB}/_bulk_get`;
    const bulkRes = await fetch(bulkUrl, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${auth}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        docs: [{id: recordId}, {id: revId}, {id: avpId}],
      }),
    });
    expect(bulkRes.ok).toBe(true);
    const bulkJson = (await bulkRes.json()) as {
      results: Array<{
        id: string;
        docs: Array<{
          ok?: {data?: string; created_by?: string};
          error?: unknown;
        }>;
      }>;
    };
    for (const result of bulkJson.results) {
      for (const docEntry of result.docs) {
        if (docEntry.ok) {
          expect.fail(
            `_bulk_get leaked body for ${result.id}: ${JSON.stringify(docEntry.ok)}`
          );
        }
      }
    }
  }, 90_000);

  it('allows contributor read-all and record_id ACL inheritance after edit', async ctx => {
    if (!shouldRun) ctx.skip();
    const dbA = userDb(guestA, password);
    const dbB = userDb(guestB, password);
    const dbC = userDb(contributor, password);
    await waitForAclReady(dbC);

    const cRec = await dbC.get<{created_by: string}>(recordId);
    expect(cRec.created_by).toBe(guestA);

    const contribRev = `frev-${PROJECT_ID}-contrib`;
    await dbC.put({
      _id: contribRev,
      revision_format_version: 1,
      avps: {field1: avpId},
      record_id: recordId,
      parents: [revId],
      created: new Date().toISOString(),
      created_by: contributor,
      type: 'FormA',
    });

    const aSeesContrib = await dbA.get<{
      created_by: string;
      record_id: string;
    }>(contribRev);
    expect(aSeesContrib.created_by).toBe(contributor);
    expect(aSeesContrib.record_id).toBe(recordId);

    await expectNotFound(dbB.get(contribRev));
  }, 90_000);

  it('denies guest B updating guest A record', async ctx => {
    if (!shouldRun) ctx.skip();
    const dbB = userDb(guestB, password);
    await waitForAclReady(dbB);
    // Even with a guessed body, B must not update A's record
    await expectForbidden(
      dbB.put({
        _id: recordId,
        _rev: '1-forged',
        record_format_version: 1,
        created: new Date().toISOString(),
        created_by: guestA,
        revisions: [revId],
        heads: [revId],
        type: 'FormA',
      })
    );
  }, 90_000);

  it('denies creates without created_by (ACL_REQUIRE_CREATOR + faims_acl_shape)', async ctx => {
    if (!shouldRun) ctx.skip();
    const dbA = userDb(guestA, password);
    await waitForAclReady(dbA);
    await expectForbidden(
      dbA.put({
        _id: `rec-${PROJECT_ID}-nocreator`,
        record_format_version: 1,
        created: new Date().toISOString(),
        revisions: [],
        heads: [],
        type: 'FormA',
      })
    );
  }, 90_000);

  it('denies forging created_by on create (ACL validate_doc_update)', async ctx => {
    if (!shouldRun) ctx.skip();
    const dbB = userDb(guestB, password);
    await waitForAclReady(dbB);
    await expectForbidden(
      dbB.put({
        _id: `rec-${PROJECT_ID}-forged-creator`,
        record_format_version: 1,
        created: new Date().toISOString(),
        created_by: guestA,
        revisions: [],
        heads: [],
        type: 'FormA',
      })
    );
  }, 90_000);

  it('denies record create with record_id set (faims_acl_shape validate_doc_update)', async ctx => {
    if (!shouldRun) ctx.skip();
    const dbA = userDb(guestA, password);
    await waitForAclReady(dbA);
    await expectForbidden(
      dbA.put({
        _id: `rec-${PROJECT_ID}-bad-inherit`,
        record_format_version: 1,
        record_id: recordId,
        created: new Date().toISOString(),
        created_by: guestA,
        revisions: [],
        heads: [],
        type: 'FormA',
      })
    );
  }, 90_000);

  it('denies child create without record_id (faims_acl_shape validate_doc_update)', async ctx => {
    if (!shouldRun) ctx.skip();
    const dbA = userDb(guestA, password);
    await waitForAclReady(dbA);
    await expectForbidden(
      dbA.put({
        _id: `frev-${PROJECT_ID}-missing-record-id`,
        revision_format_version: 1,
        created: new Date().toISOString(),
        created_by: guestA,
        type: 'FormA',
      })
    );
  }, 90_000);

  it('denies explicit acl:r grant arrays (faims_acl_shape validate_doc_update)', async ctx => {
    if (!shouldRun) ctx.skip();
    const dbA = userDb(guestA, password);
    await waitForAclReady(dbA);
    await expectForbidden(
      dbA.put({
        _id: `rec-${PROJECT_ID}-explicit-acl`,
        record_format_version: 1,
        created: new Date().toISOString(),
        created_by: guestA,
        'acl:r': [`r-${guestRole}`],
        revisions: [],
        heads: [],
        type: 'FormA',
      })
    );
  }, 90_000);

  it('allows guests to read sync design docs (attachment_filter)', async ctx => {
    if (!shouldRun) ctx.skip();
    const dbB = userDb(guestB, password);
    await waitForAclReady(dbB);
    const ddoc = await dbB.get('_design/attachment_filter');
    expect(ddoc._id).toBe('_design/attachment_filter');
  }, 90_000);

  it('admin internal URL still sees all records (API bypass)', async ctx => {
    if (!shouldRun) ctx.skip();
    const adminData = new PouchDB(adminDbUrl(DATA_DB));
    const rec = await adminData.get(recordId);
    expect(rec._id).toBe(recordId);
    const all = await adminData.allDocs({include_docs: false});
    const ids = new Set(all.rows.map(r => r.id));
    expect(ids.has(recordId)).toBe(true);
    expect(ids.has(revId)).toBe(true);
  }, 90_000);
});

/**
 * Prove proxy 1.6.0+ `COUCH_PRELOAD_DB_INCLUDE=/^data-/` installs `_design/acl`
 * at boot for matching DBs created only via admin (never warmed through the
 * proxy). Requires local docker compose for the proxy service.
 */
describe('couch-auth-proxy COUCH_PRELOAD_DB_INCLUDE', () => {
  let shouldRun = false;
  const stamp = Date.now();
  const dataDbName = `data-preload-${stamp}`;
  const metaDbName = `meta-preload-${stamp}`;

  async function designAclPresent(dbName: string): Promise<boolean> {
    const db = new PouchDB(adminDbUrl(dbName));
    try {
      await db.get('_design/acl');
      return true;
    } catch (err: unknown) {
      if (isPouchNotFound(err)) return false;
      throw err;
    } finally {
      await db.close().catch(() => undefined);
    }
  }

  async function destroyDb(dbName: string): Promise<void> {
    try {
      await new PouchDB(adminDbUrl(dbName)).destroy();
    } catch {
      /* ignore */
    }
  }

  async function recreateProxyFromCompose(): Promise<void> {
    const {execFile} = await import('node:child_process');
    const {promisify} = await import('node:util');
    const path = await import('node:path');
    const execFileAsync = promisify(execFile);
    const repoRoot = path.resolve(__dirname, '../..');
    await execFileAsync(
      'docker',
      [
        'compose',
        'up',
        '-d',
        '--force-recreate',
        '--no-deps',
        'couch-auth-proxy',
      ],
      {cwd: repoRoot, timeout: 90000}
    );
    for (let i = 0; i < 60; i++) {
      if (await proxyReady()) return;
      await new Promise(r => setTimeout(r, 1000));
    }
    throw new Error('couch-auth-proxy did not become healthy after recreate');
  }

  beforeAll(async () => {
    if (!(await proxyReady())) {
      const msg = `couch-auth-proxy not reachable at ${PUBLIC_URL}/_couch-auth-proxy/health`;
      if (process.env.CI === 'true' || process.env.CI === '1') {
        throw new Error(msg);
      }
      // eslint-disable-next-line no-console
      console.warn(`Skipping preload integration tests (${msg})`);
      return;
    }

    await destroyDb(dataDbName);
    await destroyDb(metaDbName);

    // Admin-only create — must not touch the proxy before recreate.
    await new PouchDB(adminDbUrl(dataDbName)).info();
    await new PouchDB(adminDbUrl(metaDbName)).info();

    expect(
      await designAclPresent(dataDbName),
      `${dataDbName} must not have _design/acl before preload`
    ).toBe(false);
    expect(
      await designAclPresent(metaDbName),
      `${metaDbName} must not have _design/acl before preload`
    ).toBe(false);

    try {
      await recreateProxyFromCompose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (process.env.CI === 'true' || process.env.CI === '1') {
        throw err;
      }
      // eslint-disable-next-line no-console
      console.warn(`Skipping preload integration tests (${msg})`);
      return;
    }

    shouldRun = true;
  }, 120_000);

  afterAll(async () => {
    await destroyDb(dataDbName);
    await destroyDb(metaDbName);
  });

  it('boot-preloads _design/acl onto data-* but not meta-*', async ctx => {
    if (!shouldRun) ctx.skip();
    let dataReady = false;
    for (let i = 0; i < 30; i++) {
      dataReady = await designAclPresent(dataDbName);
      if (dataReady) break;
      await new Promise(r => setTimeout(r, 500));
    }
    expect(
      dataReady,
      `${dataDbName} should receive _design/acl from COUCH_PRELOAD_DB_INCLUDE at boot`
    ).toBe(true);
    expect(
      await designAclPresent(metaDbName),
      `${metaDbName} must stay outside ACL_DB_INCLUDE / preload regex`
    ).toBe(false);
  }, 120_000);
});
