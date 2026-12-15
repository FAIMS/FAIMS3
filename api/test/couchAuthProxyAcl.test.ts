// SPDX-License-Identifier: Apache-2.0
/**
 * Unit tests for couch-auth-proxy warm / ensure gating.
 * Does not require a live Couch or proxy.
 */
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {config} from '../src/buildconfig';
import {warmCouchAuthProxyAclDesignDoc} from '../src/couchdb/couchAuthProxyAcl';

describe('couchAuthProxyAcl warm gating', () => {
  let fetchSpy: ReturnType<typeof vi.spyOn>;
  let originalEnabled: boolean;
  let originalPublic: string;
  let originalInternal: string;

  beforeEach(() => {
    originalEnabled = config.couchAuthProxyEnabled;
    originalPublic = config.couchdbPublicUrl;
    originalInternal = config.couchdbInternalUrl;
    fetchSpy = vi.spyOn(globalThis, 'fetch');
  });

  afterEach(() => {
    (config as {couchAuthProxyEnabled: boolean}).couchAuthProxyEnabled =
      originalEnabled;
    (config as {couchdbPublicUrl: string}).couchdbPublicUrl = originalPublic;
    (config as {couchdbInternalUrl: string}).couchdbInternalUrl =
      originalInternal;
    fetchSpy.mockRestore();
  });

  it('does not call fetch when COUCH_AUTH_PROXY_ENABLED is false', async () => {
    (config as {couchAuthProxyEnabled: boolean}).couchAuthProxyEnabled = false;
    (config as {couchdbPublicUrl: string}).couchdbPublicUrl =
      'http://localhost:5985';
    (config as {couchdbInternalUrl: string}).couchdbInternalUrl =
      'http://localhost:5984';

    await warmCouchAuthProxyAclDesignDoc('data-test-project');

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('does not call fetch when public URL equals internal URL', async () => {
    (config as {couchAuthProxyEnabled: boolean}).couchAuthProxyEnabled = true;
    (config as {couchdbPublicUrl: string}).couchdbPublicUrl =
      'http://localhost:5984';
    (config as {couchdbInternalUrl: string}).couchdbInternalUrl =
      'http://localhost:5984';

    await warmCouchAuthProxyAclDesignDoc('data-test-project');

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('GETs the public URL when proxy is enabled and URLs differ', async () => {
    (config as {couchAuthProxyEnabled: boolean}).couchAuthProxyEnabled = true;
    (config as {couchdbPublicUrl: string}).couchdbPublicUrl =
      'http://localhost:5985';
    (config as {couchdbInternalUrl: string}).couchdbInternalUrl =
      'http://localhost:5984';

    fetchSpy.mockResolvedValue({ok: true, status: 200} as Response);

    await warmCouchAuthProxyAclDesignDoc('data-test-project');

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy.mock.calls[0]?.[0]).toBe(
      'http://localhost:5985/data-test-project'
    );
  });
});
