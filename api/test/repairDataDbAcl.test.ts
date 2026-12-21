// SPDX-License-Identifier: Apache-2.0
import {buildDbAclOverlay, DatabaseInterface} from '@faims3/data-model';
import PouchDB from 'pouchdb';
import PouchDBMemoryAdapter from 'pouchdb-adapter-memory';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

PouchDB.plugin(PouchDBMemoryAdapter);

const mocks = vi.hoisted(() => ({
  getDbById: vi.fn(),
  listCouchDatabaseNames: vi.fn(),
  verifyCouchDBConnection: vi.fn(),
  ensureProjectDataDbAcl: vi.fn(),
  getAllProjectsListing: vi.fn(),
}));

vi.mock('../src/couchdb', () => ({
  getDbById: mocks.getDbById,
  listCouchDatabaseNames: mocks.listCouchDatabaseNames,
  verifyCouchDBConnection: mocks.verifyCouchDBConnection,
}));

vi.mock('../src/couchdb/couchAuthProxyAcl', () => ({
  ensureProjectDataDbAcl: mocks.ensureProjectDataDbAcl,
}));

vi.mock('../src/couchdb/notebooks', () => ({
  getAllProjectsListing: mocks.getAllProjectsListing,
}));

import {
  discoverDataDatabases,
  parseMode,
  runRepairDataDbAcl,
} from '../src/scripts/repairDataDbAcl';

describe('repairDataDbAcl', () => {
  const openDbs: PouchDB.Database[] = [];

  const createMemDb = (name: string): DatabaseInterface => {
    const db = new PouchDB(`${name}-${Date.now()}-${Math.random()}`, {
      adapter: 'memory',
    });
    openDbs.push(db);
    return db as unknown as DatabaseInterface;
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(async () => {
    while (openDbs.length > 0) {
      await openDbs.pop()!.destroy();
    }
  });

  describe('parseMode', () => {
    it('parses --check, --write, and deprecated --dry-run', () => {
      expect(parseMode(['node', 'script', '--check'])).toBe('check');
      expect(parseMode(['node', 'script', '--write'])).toBe('write');
      expect(parseMode(['node', 'script', '--dry-run'])).toBe('check');
    });

    it('returns null when missing or conflicting flags are passed', () => {
      expect(parseMode(['node', 'script'])).toBeNull();
      expect(parseMode(['node', 'script', '--check', '--write'])).toBeNull();
      expect(parseMode(['node', 'script', '--dry-run', '--write'])).toBeNull();
    });
  });

  describe('discoverDataDatabases', () => {
    it('merges Couch DB names and projects listing, preferring projects source', async () => {
      mocks.listCouchDatabaseNames.mockResolvedValue([
        '_users',
        'people',
        'data-proj-a',
        'data-orphan',
      ]);
      mocks.getAllProjectsListing.mockResolvedValue([
        {_id: 'proj-a', dataDb: {db_name: 'data-proj-a'}},
        {_id: 'proj-b', dataDb: {db_name: 'data-custom-b'}},
      ]);

      const candidates = await discoverDataDatabases();

      expect(candidates).toEqual([
        {dbName: 'data-custom-b', projectId: 'proj-b', source: 'projects'},
        {dbName: 'data-orphan', projectId: 'orphan', source: 'couch-list'},
        {dbName: 'data-proj-a', projectId: 'proj-a', source: 'projects'},
      ]);
    });

    it('falls back to Couch DB name list when projects directory cannot be read', async () => {
      mocks.listCouchDatabaseNames.mockResolvedValue(['data-only-couch']);
      mocks.getAllProjectsListing.mockRejectedValue(new Error('db offline'));

      const candidates = await discoverDataDatabases();

      expect(candidates).toEqual([
        {
          dbName: 'data-only-couch',
          projectId: 'only-couch',
          source: 'couch-list',
        },
      ]);
    });
  });

  describe('runRepairDataDbAcl', () => {
    it('passes --check when _design/acl dbacl matches expected overlay', async () => {
      const db = createMemDb('repair-ok');
      await db.put({
        _id: '_design/acl',
        version: '2.3.0',
        dbacl: buildDbAclOverlay('proj-ok'),
      });
      mocks.getDbById.mockResolvedValue(db);

      const summary = await runRepairDataDbAcl({
        mode: 'check',
        candidates: [
          {dbName: 'data-proj-ok', projectId: 'proj-ok', source: 'projects'},
        ],
        proxyEnabled: true,
      });

      expect(summary).toEqual({ok: 1, failed: 0});
      expect(mocks.getDbById).toHaveBeenCalledWith({id: 'data-proj-ok'});
    });

    it('fails --check when dbacl mismatches expected overlay', async () => {
      const db = createMemDb('repair-mismatch');
      await db.put({
        _id: '_design/acl',
        version: '2.3.0',
        dbacl: {_r: ['r-wrong'], _w: [], _d: []},
      });
      mocks.getDbById.mockResolvedValue(db);

      const summary = await runRepairDataDbAcl({
        mode: 'check',
        candidates: [
          {
            dbName: 'data-proj-mismatch',
            projectId: 'proj-mismatch',
            source: 'projects',
          },
        ],
        proxyEnabled: true,
      });

      expect(summary).toEqual({ok: 0, failed: 1});
    });

    it('fails --check on missing _design/acl when proxyEnabled is true, but passes when false', async () => {
      const db = createMemDb('repair-missing');
      mocks.getDbById.mockResolvedValue(db);
      const candidates = [
        {
          dbName: 'data-proj-missing',
          projectId: 'proj-missing',
          source: 'projects' as const,
        },
      ];

      expect(
        await runRepairDataDbAcl({
          mode: 'check',
          candidates,
          proxyEnabled: true,
        })
      ).toEqual({ok: 0, failed: 1});

      expect(
        await runRepairDataDbAcl({
          mode: 'check',
          candidates,
          proxyEnabled: false,
        })
      ).toEqual({ok: 1, failed: 0});
    });

    it('delegates to ensureProjectDataDbAcl in --write mode and counts errors', async () => {
      const dbOk = createMemDb('repair-write-ok');
      const dbErr = createMemDb('repair-write-err');
      mocks.getDbById.mockResolvedValueOnce(dbOk).mockResolvedValueOnce(dbErr);
      mocks.ensureProjectDataDbAcl
        .mockResolvedValueOnce({status: 'updated'})
        .mockRejectedValueOnce(new Error('warm failed'));

      const summary = await runRepairDataDbAcl({
        mode: 'write',
        candidates: [
          {dbName: 'data-p1', projectId: 'p1', source: 'projects'},
          {dbName: 'data-p2', projectId: 'p2', source: 'couch-list'},
        ],
        proxyEnabled: true,
      });

      expect(summary).toEqual({ok: 1, failed: 1});
      expect(mocks.ensureProjectDataDbAcl).toHaveBeenCalledWith({
        projectId: 'p1',
        dbName: 'data-p1',
        db: dbOk,
      });
      expect(mocks.ensureProjectDataDbAcl).toHaveBeenCalledWith({
        projectId: 'p2',
        dbName: 'data-p2',
        db: dbErr,
      });
    });
  });
});
