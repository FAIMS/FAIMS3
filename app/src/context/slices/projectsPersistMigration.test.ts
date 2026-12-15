// SPDX-License-Identifier: Apache-2.0
import fs from 'fs';
import path from 'path';
import {describe, expect, it, vi} from 'vitest';

vi.mock('../store', () => ({
  store: {
    getState: vi.fn(),
    dispatch: vi.fn(),
    subscribe: vi.fn(() => vi.fn()),
  },
}));
import {
  CURRENT_NOTEBOOK_UI_SCHEMA_VERSION,
  ProjectStatus,
  Role,
} from '@faims3/data-model';
import {
  migrateProjectsActivationSplitV3,
  migrateProjectsDropJwtTokenV5,
  migrateProjectsPersistedState,
  migrateProjectsQuickShareQrV4,
  migrateProjectsSyncModeV2,
} from './projectsPersistMigration';

const buildCompiledSpecId = ({
  projectId,
  serverId,
}: {
  projectId: string;
  serverId: string;
}) => `${serverId}-${projectId}`;

const legacyNotebookPath = path.join(
  __dirname,
  '../../../../api/notebooks/sample_notebook.legacy.json'
);

describe('migrateProjectsPersistedState', () => {
  it('migrates legacy persisted metadata + rawUiSpecification to uiDefinition', () => {
    const legacy = JSON.parse(fs.readFileSync(legacyNotebookPath, 'utf-8'));
    const projectId = 'proj-legacy';
    const serverId = 'server-a';
    const state = {
      isInitialised: true,
      servers: {
        [serverId]: {
          serverId,
          serverUrl: 'https://example.test',
          serverTitle: 'Test',
          shortCodePrefix: 'T',
          description: '',
          projects: {
            [projectId]: {
              projectId,
              serverId,
              name: 'Legacy survey',
              isActivated: false,
              status: ProjectStatus.OPEN,
              uiSpecificationId: buildCompiledSpecId({projectId, serverId}),
              metadata: legacy.metadata,
              rawUiSpecification: {
                fields: legacy['ui-specification'].fields,
                views: legacy['ui-specification'].fviews,
                viewsets: legacy['ui-specification'].viewsets,
                visible_types: legacy['ui-specification'].visible_types,
              },
            },
          },
        },
      },
    };

    const migrated = migrateProjectsPersistedState(state);
    const project = migrated.servers[serverId]?.projects[projectId];
    expect(project).toBeDefined();
    expect(project!.uiDefinition.uiSpec.schemaVersion).toBe(
      CURRENT_NOTEBOOK_UI_SCHEMA_VERSION
    );
    expect(
      project!.uiDefinition.metadata.information.purposeMarkdown
    ).toContain('Nellies Glen');
    expect(project).not.toHaveProperty('metadata');
    expect(project).not.toHaveProperty('rawUiSpecification');
    expect(migrated.isInitialised).toBe(false);
  });

  it('re-normalizes projects that already have uiDefinition', () => {
    const projectId = 'p1';
    const serverId = 's1';
    const uiDefinition = migrateProjectsPersistedState({
      servers: {
        [serverId]: {
          serverId,
          serverUrl: 'https://x.test',
          serverTitle: 'X',
          shortCodePrefix: 'X',
          description: '',
          projects: {
            [projectId]: {
              projectId,
              serverId,
              name: 'N',
              description: 'D',
              isActivated: false,
              status: ProjectStatus.OPEN,
              uiSpecificationId: buildCompiledSpecId({projectId, serverId}),
              metadata: {pre_description: 'old'},
              rawUiSpecification: {
                fields: {},
                views: {},
                viewsets: {},
                visible_types: [],
              },
            },
          },
        },
      },
    }).servers[serverId]!.projects[projectId]!.uiDefinition;

    const state = {
      isInitialised: true,
      servers: {
        [serverId]: {
          serverId,
          serverUrl: 'https://x.test',
          serverTitle: 'X',
          shortCodePrefix: 'X',
          description: '',
          projects: {
            [projectId]: {
              projectId,
              serverId,
              name: 'N',
              description: 'D',
              isActivated: false,
              status: ProjectStatus.OPEN,
              uiSpecificationId: buildCompiledSpecId({projectId, serverId}),
              uiDefinition,
            },
          },
        },
      },
    };

    const again = migrateProjectsPersistedState(state);
    expect(
      again.servers[serverId]!.projects[projectId]!.uiDefinition.uiSpec
        .schemaVersion
    ).toBe(CURRENT_NOTEBOOK_UI_SCHEMA_VERSION);
    expect(
      again.servers[serverId]!.projects[projectId]!.schemaCompatibility?.tier
    ).toBe('compatible');
  });

  it('keeps (does not drop) a project whose design this build cannot read', () => {
    const serverId = 's1';
    const server = {
      serverId,
      serverUrl: 'https://x.test',
      serverTitle: 'X',
      shortCodePrefix: 'X',
      description: '',
    };
    const [major] = CURRENT_NOTEBOOK_UI_SCHEMA_VERSION.split('.').map(Number);
    const state = {
      isInitialised: true,
      servers: {
        [serverId]: {
          ...server,
          projects: {
            // uiDefinition at a newer major than this build understands
            newer: {
              projectId: 'newer',
              serverId,
              name: 'Newer',
              isActivated: true,
              status: ProjectStatus.OPEN,
              uiSpecificationId: buildCompiledSpecId({
                projectId: 'newer',
                serverId,
              }),
              uiDefinition: {
                uiSpec: {
                  fields: {},
                  views: {},
                  viewsets: {},
                  visible_types: [],
                  settings: {showQrCodeButton: false},
                  schemaVersion: `${major + 1}.0.0`,
                },
                metadata: {information: {}},
              },
            },
            // legacy fields that fail the collapse migration
            broken: {
              projectId: 'broken',
              serverId,
              name: 'Broken',
              isActivated: true,
              status: ProjectStatus.OPEN,
              uiSpecificationId: buildCompiledSpecId({
                projectId: 'broken',
                serverId,
              }),
              metadata: {schema_version: '3.0'},
              rawUiSpecification: {
                fields: {bad: 'nope'},
                views: {},
                viewsets: {},
                visible_types: [],
              },
            },
          },
        },
      },
    };

    const migrated = migrateProjectsPersistedState(state);
    const projects = migrated.servers[serverId]!.projects;
    expect(Object.keys(projects).sort()).toEqual(['broken', 'newer']);
    expect(projects.newer!.schemaCompatibility?.tier).toBe('incompatible');
    expect(projects.newer!.schemaCompatibility?.relation).toBe('newer-major');
    expect(projects.newer!.isActivated).toBe(true);
    expect(projects.broken!.schemaCompatibility?.tier).toBe('incompatible');
    expect(projects.broken!.uiDefinition.uiSpec.fields).toEqual({});
  });
});

describe('migrateProjectsSyncModeV2', () => {
  it('maps legacy isSyncing boolean to syncMode', () => {
    const migrated = migrateProjectsSyncModeV2({
      isInitialised: true,
      servers: {
        'server-a': {
          serverId: 'server-a',
          serverUrl: 'https://example.test',
          serverTitle: 'Test',
          shortCodePrefix: 'T',
          description: '',
          projects: {
            off: {
              projectId: 'off',
              serverId: 'server-a',
              name: 'Off',
              isActivated: true,
              status: ProjectStatus.OPEN,
              uiSpecificationId: 'x',
              uiDefinition: {
                uiSpec: {
                  fields: {},
                  views: {},
                  viewsets: {},
                  visible_types: [],
                },
                metadata: {
                  information: {purposeMarkdown: ''},
                  branding: {},
                },
              },
              database: {
                localDbId: 'local',
                isSyncing: false,
                isSyncingAttachments: false,
                remote: {
                  remoteDbId: 'remote',
                  syncId: undefined,
                  connectionConfiguration: {
                    jwtToken: 't',
                    couchUrl: 'https://couch',
                    databaseName: 'data-x',
                  },
                },
              },
            },
            on: {
              projectId: 'on',
              serverId: 'server-a',
              name: 'On',
              isActivated: true,
              status: ProjectStatus.OPEN,
              uiSpecificationId: 'y',
              uiDefinition: {
                uiSpec: {
                  fields: {},
                  views: {},
                  viewsets: {},
                  visible_types: [],
                },
                metadata: {
                  information: {purposeMarkdown: ''},
                  branding: {},
                },
              },
              database: {
                localDbId: 'local2',
                isSyncing: true,
                isSyncingAttachments: true,
                remote: {
                  remoteDbId: 'remote2',
                  syncId: 'sync',
                  connectionConfiguration: {
                    jwtToken: 't',
                    couchUrl: 'https://couch',
                    databaseName: 'data-y',
                  },
                },
              },
            },
          },
        },
      },
    });

    expect(migrated.servers['server-a']!.projects.off!.database!.syncMode).toBe(
      'none'
    );
    expect(migrated.servers['server-a']!.projects.on!.database!.syncMode).toBe(
      'both'
    );
  });
});

describe('migrateProjectsActivationSplitV3', () => {
  const listedDefinition = {
    uiSpec: {
      fields: {title: {label: 'Title'}},
      views: {},
      viewsets: {},
      visible_types: [],
      settings: {showQrCodeButton: false},
      schemaVersion: CURRENT_NOTEBOOK_UI_SCHEMA_VERSION,
    },
    metadata: {
      information: {
        notebookVersion: '1.0',
        purposeMarkdown: 'Listed purpose',
        projectLeadLabel: '',
        leadInstitution: '',
      },
    },
  };
  const activatedDefinition = {
    uiSpec: {
      fields: {title: {label: 'Active'}},
      views: {},
      viewsets: {},
      visible_types: [],
      settings: {showQrCodeButton: false},
      schemaVersion: CURRENT_NOTEBOOK_UI_SCHEMA_VERSION,
    },
    metadata: {
      information: {
        notebookVersion: '1.0',
        purposeMarkdown: 'Activated purpose',
        projectLeadLabel: '',
        leadInstitution: '',
      },
    },
  };

  it('splits maps, keeps activated graphs, and immediately strips listed specs', async () => {
    const migrated = await migrateProjectsActivationSplitV3({
      isInitialised: true,
      servers: {
        'server-a': {
          serverId: 'server-a',
          serverUrl: 'https://example.test',
          serverTitle: 'Test',
          shortCodePrefix: 'T',
          description: '',
          projects: {
            listed: {
              projectId: 'listed',
              serverId: 'server-a',
              name: 'Listed',
              isActivated: false,
              status: ProjectStatus.OPEN,
              uiSpecificationId: 'listed-spec',
              uiDefinition: listedDefinition,
              quickShare: {
                inviteId: 'FAIMS-listed-share',
                role: Role.PROJECT_GUEST,
                expiry: 1_700_000_000_000,
                qrCode: 'data:image/png;base64,listed',
                createdBy: 'ada',
              },
            },
            active: {
              projectId: 'active',
              serverId: 'server-a',
              name: 'Active',
              isActivated: true,
              status: ProjectStatus.OPEN,
              uiSpecificationId: 'active-spec',
              uiDefinition: activatedDefinition,
              database: {
                localDbId: 'local',
                syncMode: 'both',
                isSyncingAttachments: false,
                remote: {
                  remoteDbId: 'remote',
                  syncId: 'sync',
                  connectionConfiguration: {
                    jwtToken: 't',
                    couchUrl: 'https://couch',
                    databaseName: 'data-active',
                  },
                },
              },
            },
          },
        },
      },
    });

    const server = migrated.servers['server-a']!;
    expect(server).not.toHaveProperty('projects');
    expect(migrated.isInitialised).toBe(true);

    const listed = server.listed.listed;
    expect(listed).toBeDefined();
    expect(listed.isActivated).toBe(false);
    expect(listed).not.toHaveProperty('uiDefinition');
    expect(listed).not.toHaveProperty('uiSpecificationId');
    expect(listed.quickShare).toEqual({
      inviteId: 'FAIMS-listed-share',
      role: Role.PROJECT_GUEST,
      expiry: 1_700_000_000_000,
      qrCode: 'data:image/png;base64,listed',
      createdBy: 'ada',
    });
    expect(listed.uiSpecProperties.schemaVersion).toBe(
      CURRENT_NOTEBOOK_UI_SCHEMA_VERSION
    );
    expect(listed.uiSpecProperties.hash).toHaveLength(64);

    const active = server.activated.active;
    expect(active).toBeDefined();
    expect(active.isActivated).toBe(true);
    expect(active.uiDefinition).toEqual(activatedDefinition);
    expect(active.uiSpecificationId).toBe('active-spec');
    expect(active.uiSpecProperties.hash).toHaveLength(64);
    expect(active.uiSpecProperties.hash).not.toBe(listed.uiSpecProperties.hash);
  });
});

describe('migrateProjectsQuickShareQrV4', () => {
  it('strips persisted QR images and keeps invite metadata', () => {
    const migrated = migrateProjectsQuickShareQrV4({
      isInitialised: true,
      servers: {
        'server-a': {
          serverId: 'server-a',
          serverUrl: 'https://example.test',
          serverTitle: 'Test',
          shortCodePrefix: 'T',
          description: '',
          listed: {
            listed: {
              projectId: 'listed',
              serverId: 'server-a',
              name: 'Listed',
              isActivated: false,
              status: ProjectStatus.OPEN,
              uiSpecProperties: {
                schemaVersion: CURRENT_NOTEBOOK_UI_SCHEMA_VERSION,
                hash: 'a'.repeat(64),
              },
              quickShare: {
                inviteId: 'FAIMS-listed-share',
                role: Role.PROJECT_GUEST,
                expiry: 1_700_000_000_000,
                qrCode: 'data:image/png;base64,listed',
                createdBy: 'ada',
              },
            },
          },
          activated: {
            active: {
              projectId: 'active',
              serverId: 'server-a',
              name: 'Active',
              isActivated: true,
              status: ProjectStatus.OPEN,
              uiSpecificationId: 'active-spec',
              uiDefinition: {
                uiSpec: {
                  fields: {},
                  views: {},
                  viewsets: {},
                  visible_types: [],
                  settings: {showQrCodeButton: false},
                  schemaVersion: CURRENT_NOTEBOOK_UI_SCHEMA_VERSION,
                },
                metadata: {
                  information: {
                    notebookVersion: '1.0',
                    purposeMarkdown: 'Active purpose',
                    projectLeadLabel: '',
                    leadInstitution: '',
                  },
                },
              },
              uiSpecProperties: {
                schemaVersion: CURRENT_NOTEBOOK_UI_SCHEMA_VERSION,
                hash: 'b'.repeat(64),
              },
              quickShare: {
                inviteId: 'FAIMS-active-share',
                role: Role.PROJECT_CONTRIBUTOR,
                expiry: 1_800_000_000_000,
                createdBy: 'ada',
              },
              database: {
                localDbId: 'local',
                syncMode: 'both',
                isSyncingAttachments: false,
                remote: {
                  remoteDbId: 'remote',
                  syncId: 'sync',
                  connectionConfiguration: {
                    jwtToken: 't',
                    couchUrl: 'https://couch',
                    databaseName: 'data-active',
                  },
                },
              },
            },
          },
        },
      },
    });

    expect(migrated.isInitialised).toBe(true);
    expect(migrated.servers['server-a']!.listed.listed.quickShare).toEqual({
      inviteId: 'FAIMS-listed-share',
      role: Role.PROJECT_GUEST,
      expiry: 1_700_000_000_000,
      createdBy: 'ada',
    });
    expect(
      migrated.servers['server-a']!.listed.listed.quickShare
    ).not.toHaveProperty('qrCode');
    expect(migrated.servers['server-a']!.activated.active.quickShare).toEqual({
      inviteId: 'FAIMS-active-share',
      role: Role.PROJECT_CONTRIBUTOR,
      expiry: 1_800_000_000_000,
      createdBy: 'ada',
    });
  });

  it('returns empty state when persisted data is not an object', () => {
    expect(migrateProjectsQuickShareQrV4(null)).toEqual({
      servers: {},
      isInitialised: false,
    });
  });
});

describe('migrateProjectsDropJwtTokenV5', () => {
  it('strips persisted jwtToken and backfills serverId and projectId on remote connection configs', () => {
    const migrated = migrateProjectsDropJwtTokenV5({
      isInitialised: true,
      servers: {
        'server-a': {
          serverId: 'server-a',
          serverUrl: 'https://a.example',
          serverTitle: 'Server A',
          listed: {},
          activated: {
            active: {
              projectId: 'active',
              serverId: 'server-a',
              isActivated: true,
              name: 'Active',
              description: '',
              status: ProjectStatus.OPEN,
              metadata: {},
              uiSpecificationId: 'spec-1',
              uiSpecProperties: {
                schemaVersion: CURRENT_NOTEBOOK_UI_SCHEMA_VERSION,
                hash: 'b'.repeat(64),
              },
              database: {
                localDbId: 'local',
                syncMode: 'both',
                isSyncingAttachments: false,
                remote: {
                  remoteDbId: 'remote',
                  syncId: 'sync',
                  connectionConfiguration: {
                    jwtToken: 'legacy-persisted-jwt',
                    couchUrl: 'https://couch',
                    databaseName: 'data-active',
                  },
                },
              },
            },
          },
        },
      },
    });

    const conn =
      migrated.servers['server-a']!.activated.active.database.remote
        ?.connectionConfiguration;
    expect(conn).toEqual({
      couchUrl: 'https://couch',
      databaseName: 'data-active',
      serverId: 'server-a',
      projectId: 'active',
    });
    expect(conn).not.toHaveProperty('jwtToken');
  });
});
