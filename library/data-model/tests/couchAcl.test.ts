// SPDX-License-Identifier: Apache-2.0
import PouchDB from 'pouchdb';
import PouchDBMemoryAdapter from 'pouchdb-adapter-memory';
import {
  Action,
  COUCH_ADMIN_ROLE_NAME,
  Role,
  encodeClaim,
  necessaryActionToCouchRoleList,
} from '../src';
import {
  ACL_CREATOR_FIELD,
  ACL_INHERIT_FIELD,
  buildDbAclOverlay,
  DbAclOverlay,
  ensureDataDbAclOverlay,
  projectIdFromDataDbName,
  toProxyRoleGrant,
} from '../src/data_storage/dataDB/acl';
import {
  FAIMS_ACL_SHAPE_DDOC_ID,
  FAIMS_ACL_SHAPE_DDOC_VERSION,
  faimsAclShapeDocument,
} from '../src/data_storage/dataDB/faimsAclShape';
import {initDataDB} from '../src/data_storage';

PouchDB.plugin(PouchDBMemoryAdapter);

/** Minimal stand-in for a proxy-installed `_design/acl` (map/validate_doc_update omitted). */
async function seedProxyAclStub(
  db: PouchDB.Database,
  dbacl?: DbAclOverlay
): Promise<void> {
  await db.put({
    _id: '_design/acl',
    language: 'javascript',
    type: 'ddoc',
    version: '2.3.0',
    acl: [],
    ...(dbacl ? {dbacl} : {}),
    views: {acl: {map: 'function (doc) { emit(doc._id, {}); }'}},
    validate_doc_update: 'function () {}',
  });
}

type VduFn = (
  newDoc: Record<string, unknown>,
  oldDoc: Record<string, unknown> | null,
  userCtx: {name?: string | null; roles?: string[]},
  secObj?: Record<string, unknown>
) => void;

/** Compile the stringified CouchDB `validate_doc_update` function for direct unit testing. */
function compileFaimsAclShapeVdu(): VduFn {
  const src = faimsAclShapeDocument().validate_doc_update;
  // eslint-disable-next-line no-new-func
  return new Function(`return (${src});`)() as VduFn;
}

describe('couch-auth-proxy ACL helpers', () => {
  const projectId = 'proj-acl-test';

  test('configured ACL field IDs match FAIMS record-graph fields', () => {
    expect(ACL_CREATOR_FIELD).toBe('created_by');
    expect(ACL_INHERIT_FIELD).toBe('record_id');
  });

  test('toProxyRoleGrant always prefixes raw CouchDB roles with r-', () => {
    expect(toProxyRoleGrant('writers')).toBe('r-writers');
    expect(toProxyRoleGrant('r-site||PROJECT_CONTRIBUTOR')).toBe(
      'r-r-site||PROJECT_CONTRIBUTOR'
    );
    expect(toProxyRoleGrant('u-survey||PROJECT_CONTRIBUTOR')).toBe(
      'r-u-survey||PROJECT_CONTRIBUTOR'
    );
    expect(toProxyRoleGrant(COUCH_ADMIN_ROLE_NAME)).toBe(
      `r-${COUCH_ADMIN_ROLE_NAME}`
    );
  });

  test('buildDbAclOverlay excludes guest my-only tokens and includes contributor+', () => {
    const overlay = buildDbAclOverlay(projectId);
    const guestToken = toProxyRoleGrant(
      encodeClaim({resourceId: projectId, claim: Role.PROJECT_GUEST})
    );
    const contributorToken = toProxyRoleGrant(
      encodeClaim({resourceId: projectId, claim: Role.PROJECT_CONTRIBUTOR})
    );
    const adminToken = toProxyRoleGrant(COUCH_ADMIN_ROLE_NAME);

    for (const list of [overlay._r, overlay._w, overlay._d]) {
      expect(list).not.toContain(guestToken);
      expect(list).toContain(contributorToken);
      expect(list).toContain(adminToken);
    }

    expect(overlay._r).toEqual(
      necessaryActionToCouchRoleList({
        action: Action.READ_ALL_PROJECT_RECORDS,
        resourceId: projectId,
      }).map(toProxyRoleGrant)
    );
  });

  test('initDataDB includes faims_acl_shape but not proxy _design/acl', () => {
    const init = initDataDB({projectId});
    expect(
      init.designDocuments.find(d => d._id === '_design/acl')
    ).toBeUndefined();
    const shapeDoc = init.designDocuments.find(
      d => d._id === FAIMS_ACL_SHAPE_DDOC_ID
    ) as {version?: string; validate_doc_update?: string} | undefined;
    expect(shapeDoc).toBeDefined();
    expect(shapeDoc?.version).toBe(FAIMS_ACL_SHAPE_DDOC_VERSION);
    expect(shapeDoc?.validate_doc_update).toContain('created_by');
    expect(shapeDoc?.validate_doc_update).toContain('record_id');
    expect(
      init.designDocuments.find(d => d._id === '_design/permissions')
    ).toBeDefined();
  });

  test('projectIdFromDataDbName parses data- prefix and remote URLs', () => {
    expect(projectIdFromDataDbName('data-abc')).toBe('abc');
    expect(projectIdFromDataDbName('people')).toBeUndefined();
    expect(projectIdFromDataDbName('data-')).toBeUndefined();
    expect(projectIdFromDataDbName('http://localhost:5984/data-abc')).toBe(
      'abc'
    );
    expect(projectIdFromDataDbName('http://couchdb:5984/data-abc/')).toBe(
      'abc'
    );
    expect(
      projectIdFromDataDbName('http://localhost:5984/people')
    ).toBeUndefined();
  });

  test('ensureDataDbAclOverlay is idempotent when dbacl unchanged', async () => {
    const db = new PouchDB(`acl-ensure-${Date.now()}`, {adapter: 'memory'});
    await seedProxyAclStub(db, buildDbAclOverlay(projectId));
    const firstResult = await ensureDataDbAclOverlay({
      db,
      projectId,
    });
    expect(firstResult.status).toBe('unchanged');
    const first = await db.get<{dbacl: {_r: string[]}; _rev: string}>(
      '_design/acl'
    );
    const shapeFirst = await db.get<{_rev: string}>(FAIMS_ACL_SHAPE_DDOC_ID);
    const secondResult = await ensureDataDbAclOverlay({
      db,
      projectId,
    });
    expect(secondResult.status).toBe('unchanged');
    const second = await db.get<{_rev: string}>('_design/acl');
    expect(second._rev).toBe(first._rev);
    const shapeSecond = await db.get<{_rev: string}>(FAIMS_ACL_SHAPE_DDOC_ID);
    expect(shapeSecond._rev).toBe(shapeFirst._rev);
    await db.destroy();
  });

  test('ensureDataDbAclOverlay patches mismatched dbacl without rewriting map', async () => {
    const db = new PouchDB(`acl-repair-${Date.now()}`, {adapter: 'memory'});
    await seedProxyAclStub(db, {
      _r: ['r-stale'],
      _w: ['r-stale'],
      _d: ['r-stale'],
    });
    const before = await db.get<{
      dbacl: DbAclOverlay;
      _rev: string;
      views: {acl: {map: string}};
      validate_doc_update: string;
      version: string;
    }>('_design/acl');
    const result = await ensureDataDbAclOverlay({db, projectId});
    expect(result.status).toBe('updated');
    const repaired = await db.get<{
      dbacl: DbAclOverlay;
      _rev: string;
      views: {acl: {map: string}};
      validate_doc_update: string;
      version: string;
    }>('_design/acl');
    expect(repaired.dbacl).toEqual(buildDbAclOverlay(projectId));
    expect(repaired._rev).not.toBe(before._rev);
    expect(repaired.views.acl.map).toBe(before.views.acl.map);
    expect(repaired.validate_doc_update).toBe(before.validate_doc_update);
    expect(repaired.version).toBe(before.version);
    await db.destroy();
  });

  test('ensureDataDbAclOverlay reports missing_proxy_ddoc without inventing map', async () => {
    const db = new PouchDB(`acl-missing-${Date.now()}`, {adapter: 'memory'});
    const result = await ensureDataDbAclOverlay({db, projectId});
    expect(result.status).toBe('missing_proxy_ddoc');
    await expect(db.get('_design/acl')).rejects.toBeTruthy();
    await db.get(FAIMS_ACL_SHAPE_DDOC_ID);
    await db.destroy();
  });

  test('ensureDataDbAclOverlay skips faims_acl_shape when ensureShapeDoc is false', async () => {
    const db = new PouchDB(`acl-no-shape-${Date.now()}`, {adapter: 'memory'});
    await seedProxyAclStub(db, buildDbAclOverlay(projectId));
    const result = await ensureDataDbAclOverlay({
      db,
      projectId,
      ensureShapeDoc: false,
    });
    expect(result.status).toBe('unchanged');
    await expect(db.get(FAIMS_ACL_SHAPE_DDOC_ID)).rejects.toBeTruthy();
    await db.destroy();
  });
});

describe('_design/faims_acl_shape validate_doc_update', () => {
  const vdu = compileFaimsAclShapeVdu();
  const guestCtx = {name: 'guestA', roles: ['proj||PROJECT_GUEST']};
  const contribCtx = {name: 'contrib', roles: ['proj||PROJECT_CONTRIBUTOR']};
  const adminCtx = {name: 'admin', roles: ['_admin']};

  const validRecord = {
    _id: 'rec-1',
    record_format_version: 1,
    created_by: 'guestA',
    created: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    revisions: ['frev-1'],
    heads: ['frev-1'],
    type: 'FormA',
  };

  const validRevision = {
    _id: 'frev-1',
    revision_format_version: 1,
    record_id: 'rec-1',
    created_by: 'guestA',
    parents: [],
    avps: {},
    type: 'FormA',
    created: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };

  const validAvp = {
    _id: 'avp-1',
    avp_format_version: 1,
    record_id: 'rec-1',
    revision_id: 'frev-1',
    created_by: 'guestA',
    type: 'faims-core::String',
    data: 'hello',
    created: '2026-01-01T00:00:00.000Z',
  };

  const validAttachment = {
    _id: 'att-1',
    attach_format_version: 1,
    record_id: 'rec-1',
    revision_id: 'frev-1',
    created_by: 'guestA',
    filename: 'photo.jpg',
    created: '2026-01-01T00:00:00.000Z',
  };

  test('allows valid creates for records, revisions, AVPs, and attachments', () => {
    expect(() => vdu(validRecord, null, guestCtx)).not.toThrow();
    expect(() => vdu(validRevision, null, guestCtx)).not.toThrow();
    expect(() => vdu(validAvp, null, guestCtx)).not.toThrow();
    expect(() => vdu(validAttachment, null, guestCtx)).not.toThrow();
  });

  test('allows valid updates by another user preserving created_by and record_id', () => {
    expect(() =>
      vdu(
        {...validRecord, revisions: ['frev-1', 'frev-2'], heads: ['frev-2']},
        validRecord,
        contribCtx
      )
    ).not.toThrow();
    expect(() =>
      vdu({...validAvp, data: 'edited'}, validAvp, contribCtx)
    ).not.toThrow();
  });

  test('allows contributor creating a new child doc on guest record', () => {
    expect(() =>
      vdu(
        {...validRevision, _id: 'frev-2', created_by: 'contrib'},
        null,
        contribCtx
      )
    ).not.toThrow();
  });

  test('exempts _admin and _design/* documents', () => {
    expect(() => vdu({_id: 'rec-bad'}, null, adminCtx)).not.toThrow();
    expect(() =>
      vdu({_id: '_design/custom', views: {}}, null, guestCtx)
    ).not.toThrow();
  });

  test('allows standard CouchDB tombstones without body fields', () => {
    expect(() =>
      vdu({_id: 'rec-1', _rev: '2-b', _deleted: true}, validRecord, guestCtx)
    ).not.toThrow();
    expect(() =>
      vdu({_id: 'frev-1', _rev: '2-b', _deleted: true}, validRevision, guestCtx)
    ).not.toThrow();
  });

  test('allows recreating a document over a deleted oldDoc', () => {
    const tombstone = {_id: 'frev-1', _rev: '2-b', _deleted: true};
    expect(() => vdu(validRevision, tombstone, guestCtx)).not.toThrow();
  });

  test('rejects tombstones that mutate created_by or record_id', () => {
    expect(() =>
      vdu(
        {_id: 'rec-1', _rev: '2-b', _deleted: true, created_by: 'other'},
        validRecord,
        guestCtx
      )
    ).toThrow(
      expect.objectContaining({
        forbidden: expect.stringContaining('created_by'),
      })
    );
    expect(() =>
      vdu(
        {_id: 'frev-1', _rev: '2-b', _deleted: true, record_id: 'rec-other'},
        validRevision,
        guestCtx
      )
    ).toThrow(
      expect.objectContaining({
        forbidden: expect.stringContaining('record_id'),
      })
    );
    expect(() =>
      vdu(
        {_id: 'rec-1', _rev: '2-b', _deleted: true, record_id: 'rec-other'},
        validRecord,
        guestCtx
      )
    ).toThrow(
      expect.objectContaining({
        forbidden: expect.stringContaining('record_id'),
      })
    );
  });

  test('rejects explicit acl:rwd, acl:rw, and acl:r grant arrays', () => {
    for (const field of ['acl:rwd', 'acl:rw', 'acl:r']) {
      expect(() =>
        vdu({...validRecord, [field]: ['r-everyone']}, null, guestCtx)
      ).toThrow(
        expect.objectContaining({
          forbidden: expect.stringContaining('Explicit acl:rwd'),
        })
      );
    }
  });

  test('rejects missing, empty, whitespace, or non-string created_by', () => {
    for (const bad of [undefined, '', '   ', null, 123, ['guestA']]) {
      const doc: Record<string, unknown> = {...validRecord};
      if (bad === undefined) {
        delete doc.created_by;
      } else {
        doc.created_by = bad;
      }
      expect(() => vdu(doc, null, guestCtx)).toThrow(
        expect.objectContaining({
          forbidden: expect.stringContaining('created_by'),
        })
      );
    }
  });

  test('rejects changing or stripping created_by on update', () => {
    expect(() =>
      vdu({...validRecord, created_by: 'guestB'}, validRecord, contribCtx)
    ).toThrow(
      expect.objectContaining({
        forbidden: expect.stringContaining('created_by cannot be changed'),
      })
    );

    const stripped: Record<string, unknown> = {...validRecord};
    delete stripped.created_by;
    expect(() => vdu(stripped, validRecord, contribCtx)).toThrow(
      expect.objectContaining({
        forbidden: expect.stringContaining('non-empty created_by'),
      })
    );
  });

  test('rejects ambiguous documents claiming both record and child markers', () => {
    expect(() =>
      vdu({...validRecord, revision_format_version: 1}, null, guestCtx)
    ).toThrow(
      expect.objectContaining({
        forbidden: expect.stringContaining(
          'cannot be both a record and a child'
        ),
      })
    );
    expect(() => vdu({...validAvp, _id: 'rec-spoof'}, null, guestCtx)).toThrow(
      expect.objectContaining({
        forbidden: expect.stringContaining(
          'cannot be both a record and a child'
        ),
      })
    );
  });

  test('rejects record documents that set record_id (create or update)', () => {
    expect(() =>
      vdu({...validRecord, record_id: 'rec-other'}, null, guestCtx)
    ).toThrow(
      expect.objectContaining({
        forbidden: expect.stringContaining(
          'Record document must not set record_id'
        ),
      })
    );
    expect(() =>
      vdu({...validRecord, record_id: 'rec-other'}, validRecord, contribCtx)
    ).toThrow(
      expect.objectContaining({
        forbidden: expect.stringContaining(
          'Record document must not set record_id'
        ),
      })
    );
    // Also caught by _id prefix even if record_format_version omitted
    expect(() =>
      vdu(
        {_id: 'rec-prefix-only', created_by: 'guestA', record_id: 'rec-other'},
        null,
        guestCtx
      )
    ).toThrow(
      expect.objectContaining({
        forbidden: expect.stringContaining(
          'Record document must not set record_id'
        ),
      })
    );
  });

  test('rejects child documents missing or blank record_id', () => {
    for (const child of [validRevision, validAvp, validAttachment]) {
      const missing: Record<string, unknown> = {...child};
      delete missing.record_id;
      expect(() => vdu(missing, null, guestCtx)).toThrow(
        expect.objectContaining({
          forbidden: expect.stringContaining('non-empty record_id'),
        })
      );
      expect(() => vdu({...child, record_id: '  '}, null, guestCtx)).toThrow(
        expect.objectContaining({
          forbidden: expect.stringContaining('non-empty record_id'),
        })
      );
    }
    // Also caught by prefix even if *_format_version omitted
    expect(() =>
      vdu({_id: 'avp-prefix-only', created_by: 'guestA'}, null, guestCtx)
    ).toThrow(
      expect.objectContaining({
        forbidden: expect.stringContaining('non-empty record_id'),
      })
    );
  });

  test('rejects self-referential and _design/* record_id values', () => {
    expect(() =>
      vdu({...validRevision, record_id: validRevision._id}, null, guestCtx)
    ).toThrow(
      expect.objectContaining({
        forbidden: expect.stringContaining('must not reference itself'),
      })
    );
    expect(() =>
      vdu({...validRevision, record_id: '_design/acl'}, null, guestCtx)
    ).toThrow(
      expect.objectContaining({
        forbidden: expect.stringContaining('must not reference a design doc'),
      })
    );
  });

  test('rejects reparenting, stripping, or retroactively adding record_id on update', () => {
    expect(() =>
      vdu({...validRevision, record_id: 'rec-other'}, validRevision, contribCtx)
    ).toThrow(
      expect.objectContaining({
        forbidden: expect.stringContaining('record_id cannot be changed'),
      })
    );

    const stripped: Record<string, unknown> = {...validAvp};
    delete stripped.record_id;
    expect(() => vdu(stripped, validAvp, contribCtx)).toThrow(
      expect.objectContaining({
        forbidden: expect.stringContaining('non-empty record_id'),
      })
    );

    // Untyped doc cannot retroactively add or strip record_id
    const oldUntyped = {_id: 'misc-1', created_by: 'guestA'};
    expect(() =>
      vdu({...oldUntyped, record_id: 'rec-1'}, oldUntyped, contribCtx)
    ).toThrow(
      expect.objectContaining({
        forbidden: expect.stringContaining('record_id cannot be changed'),
      })
    );
    const oldUntypedChild = {
      _id: 'misc-2',
      created_by: 'guestA',
      record_id: 'rec-1',
    };
    expect(() =>
      vdu({_id: 'misc-2', created_by: 'guestA'}, oldUntypedChild, contribCtx)
    ).toThrow(
      expect.objectContaining({
        forbidden: expect.stringContaining('record_id cannot be changed'),
      })
    );
  });
});
