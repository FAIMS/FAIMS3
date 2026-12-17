// SPDX-License-Identifier: Apache-2.0
/**
 * Unit tests for couch-auth-proxy warm / ensure gating.
 * Does not require a live Couch or proxy.
 */
import {buildDbAclOverlay, FAIMS_ACL_SHAPE_DDOC_ID} from '@faims3/data-model';
import PouchDB from 'pouchdb';
import PouchDBMemoryAdapter from 'pouchdb-adapter-memory';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {config} from '../src/buildconfig';
import {
  computeBackoffDelayMs,
  createProxyAclReconciler,
  ensureProjectDataDbAcl,
  ProxyAclDesignDocMissingError,
  resolveCouchAuthProxyWarmUrl,
  warmCouchAuthProxyAclDesignDoc,
} from '../src/couchdb/couchAuthProxyAcl';

PouchDB.plugin(PouchDBMemoryAdapter);

describe('couchAuthProxyAcl warm gating', () => {
  let fetchSpy: ReturnType<typeof vi.spyOn>;
  let originalEnabled: boolean;
  let originalPublic: string;
  let originalInternal: string;
  let originalProxyInternal: string | undefined;

  beforeEach(() => {
    originalEnabled = config.couchAuthProxyEnabled;
    originalPublic = config.couchdbPublicUrl;
    originalInternal = config.couchdbInternalUrl;
    originalProxyInternal = config.couchAuthProxyInternalUrl;
    config.couchAuthProxyInternalUrl = undefined;
    fetchSpy = vi.spyOn(globalThis, 'fetch');
  });

  afterEach(() => {
    config.couchAuthProxyEnabled = originalEnabled;
    config.couchdbPublicUrl = originalPublic;
    config.couchdbInternalUrl = originalInternal;
    config.couchAuthProxyInternalUrl = originalProxyInternal;
    fetchSpy.mockRestore();
  });

  it('does not call fetch when COUCH_AUTH_PROXY_ENABLED is false', async () => {
    config.couchAuthProxyEnabled = false;
    config.couchdbPublicUrl = 'http://localhost:5985';
    config.couchAuthProxyInternalUrl = 'http://couch-auth-proxy:8000';
    config.couchdbInternalUrl = 'http://localhost:5984';

    await warmCouchAuthProxyAclDesignDoc('data-test-project');

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('does not call fetch when public URL equals internal URL', async () => {
    config.couchAuthProxyEnabled = true;
    config.couchdbPublicUrl = 'http://localhost:5984';
    config.couchdbInternalUrl = 'http://localhost:5984';

    await warmCouchAuthProxyAclDesignDoc('data-test-project');

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('GETs the public URL with Basic auth header when proxy is enabled and internal proxy URL is unset', async () => {
    config.couchAuthProxyEnabled = true;
    config.couchdbPublicUrl = 'http://localhost:5985';
    config.couchdbInternalUrl = 'http://localhost:5984';

    fetchSpy.mockResolvedValue(new Response(null, {status: 200}));

    await warmCouchAuthProxyAclDesignDoc('data-test-project');

    expect(resolveCouchAuthProxyWarmUrl()).toBe('http://localhost:5985');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0] ?? [];
    expect(url).toBe('http://localhost:5985/data-test-project');
    const expectedAuth =
      'Basic ' +
      Buffer.from(
        `${config.localCouchdbAuth.username}:${config.localCouchdbAuth.password}`
      ).toString('base64');
    expect((init as RequestInit)?.headers).toEqual({
      Authorization: expectedAuth,
      Accept: 'application/json',
    });
  });

  it('prefers COUCH_AUTH_PROXY_INTERNAL_URL over COUCHDB_PUBLIC_URL when set', async () => {
    config.couchAuthProxyEnabled = true;
    config.couchdbPublicUrl = 'http://localhost:5985';
    config.couchAuthProxyInternalUrl = 'http://couch-auth-proxy:8000/';
    config.couchdbInternalUrl = 'http://couchdb:5984';

    fetchSpy.mockResolvedValue(new Response(null, {status: 200}));

    await warmCouchAuthProxyAclDesignDoc('data-test-project');

    expect(resolveCouchAuthProxyWarmUrl()).toBe('http://couch-auth-proxy:8000');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy.mock.calls[0]?.[0]).toBe(
      'http://couch-auth-proxy:8000/data-test-project'
    );
  });

  it('does not call fetch if COUCH_AUTH_PROXY_INTERNAL_URL matches COUCHDB_INTERNAL_URL', async () => {
    config.couchAuthProxyEnabled = true;
    config.couchdbPublicUrl = 'http://localhost:5985';
    config.couchAuthProxyInternalUrl = 'http://couchdb:5984';
    config.couchdbInternalUrl = 'http://couchdb:5984';

    await warmCouchAuthProxyAclDesignDoc('data-test-project');

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('throws a clear error on 404 from the proxy without retrying', async () => {
    config.couchAuthProxyEnabled = true;
    config.couchdbPublicUrl = 'http://localhost:5985';
    config.couchdbInternalUrl = 'http://localhost:5984';
    const sleep = vi.fn(async () => {});
    fetchSpy.mockResolvedValue(new Response(null, {status: 404}));

    await expect(
      warmCouchAuthProxyAclDesignDoc('data-missing', {sleep})
    ).rejects.toThrow(/not found via proxy \(404\)/);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('retries on 503 with exponential backoff and succeeds when proxy returns 200', async () => {
    config.couchAuthProxyEnabled = true;
    config.couchdbPublicUrl = 'http://localhost:5985';
    config.couchdbInternalUrl = 'http://localhost:5984';
    const delays: number[] = [];
    fetchSpy
      .mockResolvedValueOnce(new Response(null, {status: 503}))
      .mockResolvedValueOnce(new Response(null, {status: 502}))
      .mockResolvedValueOnce(new Response(null, {status: 200}));

    await warmCouchAuthProxyAclDesignDoc('data-warming', {
      sleep: async ms => {
        delays.push(ms);
      },
    });

    expect(fetchSpy).toHaveBeenCalledTimes(3);
    expect(delays).toEqual([500, 1000]);
  });

  it('retries on transient network/DNS fetch errors and succeeds when proxy comes up', async () => {
    config.couchAuthProxyEnabled = true;
    config.couchdbPublicUrl = 'http://localhost:5985';
    config.couchdbInternalUrl = 'http://localhost:5984';
    const delays: number[] = [];
    fetchSpy
      .mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockResolvedValueOnce(new Response(null, {status: 200}));

    await warmCouchAuthProxyAclDesignDoc('data-boot-race', {
      sleep: async ms => {
        delays.push(ms);
      },
    });

    expect(fetchSpy).toHaveBeenCalledTimes(3);
    expect(delays).toEqual([500, 1000]);
  });

  it('throws when 503 retries are exhausted', async () => {
    config.couchAuthProxyEnabled = true;
    config.couchdbPublicUrl = 'http://localhost:5985';
    config.couchdbInternalUrl = 'http://localhost:5984';
    const delays: number[] = [];
    fetchSpy.mockResolvedValue(new Response(null, {status: 503}));

    await expect(
      warmCouchAuthProxyAclDesignDoc('data-stuck', {
        sleep: async ms => {
          delays.push(ms);
        },
      })
    ).rejects.toThrow(/still not ready \(503\)/);
    expect(fetchSpy).toHaveBeenCalledTimes(5);
    expect(delays).toEqual([500, 1000, 2000, 4000]);
  });

  it('throws when network error retries are exhausted', async () => {
    config.couchAuthProxyEnabled = true;
    config.couchdbPublicUrl = 'http://localhost:5985';
    config.couchdbInternalUrl = 'http://localhost:5984';
    fetchSpy.mockRejectedValue(new TypeError('fetch failed'));

    await expect(
      warmCouchAuthProxyAclDesignDoc('data-unreachable', {
        maxAttempts: 3,
        sleep: async () => {},
      })
    ).rejects.toThrow(/failed after 3 attempt\(s\): fetch failed/);
    expect(fetchSpy).toHaveBeenCalledTimes(3);
  });

  it('throws on other non-OK status codes such as 500 without retrying', async () => {
    config.couchAuthProxyEnabled = true;
    config.couchdbPublicUrl = 'http://localhost:5985';
    config.couchdbInternalUrl = 'http://localhost:5984';
    const sleep = vi.fn(async () => {});
    fetchSpy.mockResolvedValue(new Response(null, {status: 500}));

    await expect(
      warmCouchAuthProxyAclDesignDoc('data-error', {sleep})
    ).rejects.toThrow(/failed \(500\)/);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('caps exponential backoff delay at maxDelayMs', () => {
    expect(computeBackoffDelayMs(1, 500, 4000)).toBe(500);
    expect(computeBackoffDelayMs(2, 500, 4000)).toBe(1000);
    expect(computeBackoffDelayMs(4, 500, 4000)).toBe(4000);
    expect(computeBackoffDelayMs(6, 500, 4000)).toBe(4000);
  });
});

describe('ensureProjectDataDbAcl', () => {
  let fetchSpy: ReturnType<typeof vi.spyOn>;
  let originalEnabled: boolean;
  let originalPublic: string;
  let originalInternal: string;
  let originalProxyInternal: string | undefined;
  let db: PouchDB.Database;

  beforeEach(() => {
    originalEnabled = config.couchAuthProxyEnabled;
    originalPublic = config.couchdbPublicUrl;
    originalInternal = config.couchdbInternalUrl;
    originalProxyInternal = config.couchAuthProxyInternalUrl;
    config.couchdbPublicUrl = 'http://localhost:5985';
    config.couchAuthProxyInternalUrl = undefined;
    config.couchdbInternalUrl = 'http://localhost:5984';
    fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(null, {status: 200}));
    db = new PouchDB(`ensure-project-acl-${Date.now()}-${Math.random()}`, {
      adapter: 'memory',
    });
  });

  afterEach(async () => {
    config.couchAuthProxyEnabled = originalEnabled;
    config.couchdbPublicUrl = originalPublic;
    config.couchdbInternalUrl = originalInternal;
    config.couchAuthProxyInternalUrl = originalProxyInternal;
    fetchSpy.mockRestore();
    await db.destroy();
  });

  it('throws ProxyAclDesignDocMissingError when proxy is enabled and _design/acl is missing', async () => {
    config.couchAuthProxyEnabled = true;

    await expect(
      ensureProjectDataDbAcl({projectId: 'proj-1', db})
    ).rejects.toBeInstanceOf(ProxyAclDesignDocMissingError);
    expect(fetchSpy).toHaveBeenCalledWith(
      'http://localhost:5985/data-proj-1',
      expect.anything()
    );
  });

  it('tolerates missing_proxy_ddoc when proxy is disabled (default requireProxyDdoc=false)', async () => {
    config.couchAuthProxyEnabled = false;

    const result = await ensureProjectDataDbAcl({projectId: 'proj-2', db});

    expect(result.status).toBe('missing_proxy_ddoc');
    expect(fetchSpy).not.toHaveBeenCalled();
    await expect(db.get(FAIMS_ACL_SHAPE_DDOC_ID)).resolves.toBeDefined();
  });

  it('tolerates missing_proxy_ddoc when requireProxyDdoc is explicitly false while proxy is enabled', async () => {
    config.couchAuthProxyEnabled = true;

    const result = await ensureProjectDataDbAcl({
      projectId: 'proj-3',
      dbName: 'data-custom-3',
      db,
      requireProxyDdoc: false,
      ensureShapeDoc: false,
    });

    expect(result.status).toBe('missing_proxy_ddoc');
    expect(fetchSpy).toHaveBeenCalledWith(
      'http://localhost:5985/data-custom-3',
      expect.anything()
    );
    await expect(db.get(FAIMS_ACL_SHAPE_DDOC_ID)).rejects.toBeTruthy();
  });

  it('patches dbacl directly without warming the proxy when _design/acl already exists', async () => {
    config.couchAuthProxyEnabled = true;
    fetchSpy.mockRejectedValue(new TypeError('fetch failed'));
    await db.put({
      _id: '_design/acl',
      language: 'javascript',
      version: '3.1.0',
      views: {acl: {map: 'function () {}'}},
    });

    const first = await ensureProjectDataDbAcl({projectId: 'proj-4', db});
    expect(first.status).toBe('updated');
    expect(fetchSpy).not.toHaveBeenCalled();
    const stored = await db.get<{dbacl: unknown}>('_design/acl');
    expect(stored.dbacl).toEqual(buildDbAclOverlay('proj-4'));

    const second = await ensureProjectDataDbAcl({projectId: 'proj-4', db});
    expect(second.status).toBe('unchanged');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('warms the proxy and patches dbacl when _design/acl is initially missing', async () => {
    config.couchAuthProxyEnabled = true;
    fetchSpy.mockImplementation(async () => {
      await db.put({
        _id: '_design/acl',
        language: 'javascript',
        version: '3.1.0',
        views: {acl: {map: 'function () {}'}},
      });
      return new Response(null, {status: 200});
    });

    const result = await ensureProjectDataDbAcl({projectId: 'proj-5', db});
    expect(result.status).toBe('updated');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const stored = await db.get<{dbacl: unknown}>('_design/acl');
    expect(stored.dbacl).toEqual(buildDbAclOverlay('proj-5'));
    await expect(db.get(FAIMS_ACL_SHAPE_DDOC_ID)).resolves.toBeDefined();
  });
});

describe('createProxyAclReconciler', () => {
  it('deduplicates pending DBs, retries with backoff, and resolves all once proxy recovers', async () => {
    const scheduled: Array<{
      fn: () => void;
      delayMs: number;
      cancelled: boolean;
    }> = [];
    const schedule = (fn: () => void, delayMs: number) => {
      const entry = {fn, delayMs, cancelled: false};
      scheduled.push(entry);
      return entry;
    };
    const cancelSchedule = (handle: unknown) => {
      (handle as {cancelled: boolean}).cancelled = true;
    };

    const attempts: Record<string, number> = {};
    const onResolvedAll = vi.fn();
    const onExhausted = vi.fn();

    const reconciler = createProxyAclReconciler<{projectId: string}>({
      initialDelayMs: 1000,
      maxDelayMs: 4000,
      maxRounds: 5,
      schedule,
      cancelSchedule,
      onResolvedAll,
      onExhausted,
      reconcile: async dbName => {
        attempts[dbName] = (attempts[dbName] ?? 0) + 1;
        // db-a succeeds on round 1, db-b throws on round 1 and succeeds on round 2.
        if (dbName === 'data-a') return true;
        if (attempts[dbName] === 1) throw new Error('proxy still booting');
        return true;
      },
    });

    reconciler.enqueue('data-a', {projectId: 'a'});
    reconciler.enqueue('data-a', {projectId: 'a'});
    reconciler.enqueue('data-b', {projectId: 'b'});

    expect(reconciler.pendingDbNames()).toEqual(['data-a', 'data-b']);
    expect(scheduled).toHaveLength(1);
    expect(scheduled[0]?.delayMs).toBe(1000);

    // Round 1
    scheduled[0]!.fn();
    await vi.waitFor(() => expect(scheduled).toHaveLength(2));
    expect(reconciler.pendingDbNames()).toEqual(['data-b']);
    expect(scheduled[1]?.delayMs).toBe(2000);
    expect(onResolvedAll).not.toHaveBeenCalled();

    // Round 2
    scheduled[1]!.fn();
    await vi.waitFor(() => expect(onResolvedAll).toHaveBeenCalledWith(2));
    expect(reconciler.pendingDbNames()).toEqual([]);
    expect(onExhausted).not.toHaveBeenCalled();
  });

  it('cancels the scheduled sweep when markResolved empties the queue', () => {
    const scheduled: Array<{
      fn: () => void;
      delayMs: number;
      cancelled: boolean;
    }> = [];
    const reconciler = createProxyAclReconciler<{projectId: string}>({
      schedule: (fn, delayMs) => {
        const entry = {fn, delayMs, cancelled: false};
        scheduled.push(entry);
        return entry;
      },
      cancelSchedule: handle => {
        (handle as {cancelled: boolean}).cancelled = true;
      },
      reconcile: async () => false,
    });

    reconciler.enqueue('data-a', {projectId: 'a'});
    expect(scheduled).toHaveLength(1);
    expect(scheduled[0]?.cancelled).toBe(false);

    reconciler.markResolved('data-a');
    expect(reconciler.pendingDbNames()).toEqual([]);
    expect(scheduled[0]?.cancelled).toBe(true);
  });

  it('calls onExhausted when maxRounds is reached with DBs still pending', async () => {
    const scheduled: Array<{fn: () => void; delayMs: number}> = [];
    const onExhausted = vi.fn();
    const reconciler = createProxyAclReconciler<{projectId: string}>({
      initialDelayMs: 500,
      maxDelayMs: 1000,
      maxRounds: 2,
      schedule: (fn, delayMs) => {
        const entry = {fn, delayMs};
        scheduled.push(entry);
        return entry;
      },
      cancelSchedule: () => {},
      onExhausted,
      reconcile: async () => false,
    });

    reconciler.enqueue('data-stuck', {projectId: 'stuck'});
    scheduled[0]!.fn();
    await vi.waitFor(() => expect(scheduled).toHaveLength(2));
    expect(scheduled.map(s => s.delayMs)).toEqual([500, 1000]);

    scheduled[1]!.fn();
    await vi.waitFor(() =>
      expect(onExhausted).toHaveBeenCalledWith(['data-stuck'], 2)
    );
    expect(reconciler.pendingDbNames()).toEqual([]);
  });

  it('tracks retry budgets per DB so newly enqueued DBs are not evicted when another exhausts', async () => {
    const scheduled: Array<{fn: () => void; delayMs: number}> = [];
    const onResolvedAll = vi.fn();
    const onExhausted = vi.fn();
    const attempts: Record<string, number> = {};
    let releaseFinalSweep: (() => void) | undefined;

    const reconciler = createProxyAclReconciler<{projectId: string}>({
      initialDelayMs: 500,
      maxDelayMs: 2000,
      maxRounds: 2,
      schedule: (fn, delayMs) => {
        const entry = {fn, delayMs};
        scheduled.push(entry);
        return entry;
      },
      cancelSchedule: () => {},
      onResolvedAll,
      onExhausted,
      reconcile: async dbName => {
        attempts[dbName] = (attempts[dbName] ?? 0) + 1;
        if (dbName === 'data-stuck') {
          if (attempts[dbName] === 2) {
            await new Promise<void>(resolve => {
              releaseFinalSweep = resolve;
            });
          }
          return false;
        }
        // data-fresh fails once, then succeeds on its 2nd attempt.
        return attempts[dbName] >= 2;
      },
    });

    reconciler.enqueue('data-stuck', {projectId: 'stuck'});
    // Round 1: data-stuck fails (1/2)
    scheduled[0]!.fn();
    await vi.waitFor(() => expect(scheduled).toHaveLength(2));
    expect(scheduled[1]?.delayMs).toBe(1000);

    // Round 2: data-stuck is in-flight on its final attempt when data-fresh arrives
    scheduled[1]!.fn();
    await vi.waitFor(() => expect(releaseFinalSweep).toBeDefined());
    reconciler.enqueue('data-fresh', {projectId: 'fresh'});
    releaseFinalSweep!();

    await vi.waitFor(() =>
      expect(onExhausted).toHaveBeenCalledWith(['data-stuck'], 2)
    );
    expect(reconciler.pendingDbNames()).toEqual(['data-fresh']);
    expect(attempts['data-fresh']).toBeUndefined();
    expect(scheduled).toHaveLength(3);
    // data-fresh starts at initialDelayMs since it has 0 attempts so far
    expect(scheduled[2]?.delayMs).toBe(500);
    expect(onResolvedAll).not.toHaveBeenCalled();

    // data-fresh gets its own full 2-attempt budget
    scheduled[2]!.fn();
    await vi.waitFor(() => expect(scheduled).toHaveLength(4));
    expect(attempts['data-fresh']).toBe(1);
    expect(scheduled[3]?.delayMs).toBe(1000);

    scheduled[3]!.fn();
    await vi.waitFor(() => expect(onResolvedAll).toHaveBeenCalledTimes(1));
    expect(attempts['data-fresh']).toBe(2);
    expect(reconciler.pendingDbNames()).toEqual([]);
  });

  it('skips DBs marked resolved mid-sweep without invoking reconcile on them', async () => {
    const scheduled: Array<{fn: () => void; delayMs: number}> = [];
    const onResolvedAll = vi.fn();
    const called: string[] = [];
    let releaseFirst: (() => void) | undefined;

    const reconciler = createProxyAclReconciler<{projectId: string}>({
      schedule: (fn, delayMs) => {
        const entry = {fn, delayMs};
        scheduled.push(entry);
        return entry;
      },
      cancelSchedule: () => {},
      onResolvedAll,
      reconcile: async dbName => {
        called.push(dbName);
        if (dbName === 'data-a') {
          await new Promise<void>(resolve => {
            releaseFirst = resolve;
          });
        }
        return true;
      },
    });

    reconciler.enqueue('data-a', {projectId: 'a'});
    reconciler.enqueue('data-b', {projectId: 'b'});

    scheduled[0]!.fn();
    await vi.waitFor(() => expect(releaseFirst).toBeDefined());
    reconciler.markResolved('data-b');
    releaseFirst!();

    await vi.waitFor(() => expect(onResolvedAll).toHaveBeenCalledWith(1));
    expect(called).toEqual(['data-a']);
    expect(reconciler.pendingDbNames()).toEqual([]);
  });

  it('aborts remaining snapshot items and skips callbacks when stop() is called mid-sweep', async () => {
    const scheduled: Array<{fn: () => void; delayMs: number}> = [];
    const onResolvedAll = vi.fn();
    const onExhausted = vi.fn();
    const called: string[] = [];
    let releaseFirst: (() => void) | undefined;

    const reconciler = createProxyAclReconciler<{projectId: string}>({
      schedule: (fn, delayMs) => {
        const entry = {fn, delayMs};
        scheduled.push(entry);
        return entry;
      },
      cancelSchedule: () => {},
      onResolvedAll,
      onExhausted,
      reconcile: async dbName => {
        called.push(dbName);
        if (dbName === 'data-a') {
          await new Promise<void>(resolve => {
            releaseFirst = resolve;
          });
        }
        return true;
      },
    });

    reconciler.enqueue('data-a', {projectId: 'a'});
    reconciler.enqueue('data-b', {projectId: 'b'});

    scheduled[0]!.fn();
    await vi.waitFor(() => expect(releaseFirst).toBeDefined());
    reconciler.stop();
    releaseFirst!();

    // Flush microtasks so runSweep finishes cleanly
    await Promise.resolve();
    await Promise.resolve();

    expect(called).toEqual(['data-a']);
    expect(onResolvedAll).not.toHaveBeenCalled();
    expect(onExhausted).not.toHaveBeenCalled();
    expect(reconciler.pendingDbNames()).toEqual([]);
    expect(scheduled).toHaveLength(1);
  });
});
