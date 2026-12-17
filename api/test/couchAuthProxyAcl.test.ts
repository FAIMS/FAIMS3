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

  it('throws a clear error on 404 from the proxy', async () => {
    config.couchAuthProxyEnabled = true;
    config.couchdbPublicUrl = 'http://localhost:5985';
    config.couchdbInternalUrl = 'http://localhost:5984';
    fetchSpy.mockResolvedValue(new Response(null, {status: 404}));

    await expect(
      warmCouchAuthProxyAclDesignDoc('data-missing')
    ).rejects.toThrow(/not found via proxy \(404\)/);
  });

  it('retries once on 503 and succeeds when the retry returns 200', async () => {
    config.couchAuthProxyEnabled = true;
    config.couchdbPublicUrl = 'http://localhost:5985';
    config.couchdbInternalUrl = 'http://localhost:5984';
    fetchSpy
      .mockResolvedValueOnce(new Response(null, {status: 503}))
      .mockResolvedValueOnce(new Response(null, {status: 200}));

    await warmCouchAuthProxyAclDesignDoc('data-warming');

    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('throws when the 503 retry still fails', async () => {
    config.couchAuthProxyEnabled = true;
    config.couchdbPublicUrl = 'http://localhost:5985';
    config.couchdbInternalUrl = 'http://localhost:5984';
    fetchSpy
      .mockResolvedValueOnce(new Response(null, {status: 503}))
      .mockResolvedValueOnce(new Response(null, {status: 503}));

    await expect(warmCouchAuthProxyAclDesignDoc('data-stuck')).rejects.toThrow(
      /still not ready \(503\)/
    );
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('throws on other non-OK status codes such as 500', async () => {
    config.couchAuthProxyEnabled = true;
    config.couchdbPublicUrl = 'http://localhost:5985';
    config.couchdbInternalUrl = 'http://localhost:5984';
    fetchSpy.mockResolvedValue(new Response(null, {status: 500}));

    await expect(warmCouchAuthProxyAclDesignDoc('data-error')).rejects.toThrow(
      /failed \(500\)/
    );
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

  it('patches dbacl onto an existing _design/acl and reports updated then unchanged', async () => {
    config.couchAuthProxyEnabled = true;
    await db.put({
      _id: '_design/acl',
      language: 'javascript',
      version: '2.3.0',
      views: {acl: {map: 'function () {}'}},
    });

    const first = await ensureProjectDataDbAcl({projectId: 'proj-4', db});
    expect(first.status).toBe('updated');
    const stored = await db.get<{dbacl: unknown}>('_design/acl');
    expect(stored.dbacl).toEqual(buildDbAclOverlay('proj-4'));

    const second = await ensureProjectDataDbAcl({projectId: 'proj-4', db});
    expect(second.status).toBe('unchanged');
  });
});
