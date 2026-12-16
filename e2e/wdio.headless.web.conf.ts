import {dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {config as baseConfig} from './wdio.conf.ts';
import {headlessChromeCapabilities} from './chrome-headless-capabilities.ts';
import {getWebUrl, loadE2eEnv} from './test/helpers/env.ts';
import {beginSuite, junitOutputDir} from './test/helpers/artifacts.ts';
import {
  buildSpecGroups,
  getHeadlessMaxInstances,
} from './test/helpers/spec-groups.ts';

loadE2eEnv();
beginSuite('web');

const rootDir = dirname(fileURLToPath(import.meta.url));
const maxInstances = getHeadlessMaxInstances(4);

/**
 * Web dashboard e2e (web + journeys + conductor) with headless Chrome.
 * Suite label: `web`.
 *
 * Set WEB_URL env var to override the dashboard URL.
 * Set VIEWPORT=desktop|wide (default: desktop) to control the screenshot size.
 * Set E2E_MAX_INSTANCES=1 to force serial execution for debugging.
 */
export const config = {
  ...baseConfig,
  specs: buildSpecGroups({
    rootDir,
    specDirs: ['test/specs/web', 'test/specs/journeys', 'test/specs/conductor'],
    workerCount: maxInstances,
    // Keep specs that mutate the same shared seeded entity in one sequential
    // worker so parallel workers never race on CouchDB docs or credentials.
    exclusiveGroups: [
      [
        'test/specs/conductor/password-reset.e2e.ts',
        'test/specs/conductor/register-invite.e2e.ts',
        'test/specs/web/users-admin.e2e.ts',
      ],
      [
        'test/specs/web/project-edit-details-name-limit.e2e.ts',
        'test/specs/web/project-status-archive.e2e.ts',
      ],
    ],
    weights: {
      'test/specs/web/exports.e2e.ts': 11.9,
      'test/specs/web/project-edit-details-name-limit.e2e.ts': 9.8,
      'test/specs/web/permissions-matrix.e2e.ts': 9.8,
      'test/specs/web/map-layers.e2e.ts': 8.5,
      'test/specs/web/project-status-archive.e2e.ts': 8.0,
      'test/specs/web/users-admin.e2e.ts': 6.6,
      'test/specs/web/projects.e2e.ts': 6.1,
      'test/specs/web/template-visibility-archive.e2e.ts': 5.9,
      'test/specs/journeys/template-to-record.e2e.ts': 5.4,
      'test/specs/web/offline-map-region.e2e.ts': 5.1,
      'test/specs/conductor/register-invite.e2e.ts': 4.5,
      'test/specs/web/team-invites.e2e.ts': 4.2,
      'test/specs/web/profile-tokens.e2e.ts': 4.2,
      'test/specs/web/profile.e2e.ts': 3.7,
      'test/specs/conductor/password-reset.e2e.ts': 3.5,
      'test/specs/web/project-invites.e2e.ts': 3.5,
      'test/specs/web/teams.e2e.ts': 3.4,
      'test/specs/web/templates-create.e2e.ts': 2.9,
      'test/specs/web/designer-basic.e2e.ts': 2.7,
      'test/specs/web/session-reauth-email.e2e.ts': 2.5,
      'test/specs/web/projects-create.e2e.ts': 2.3,
      'test/specs/web/project-delete-tombstone.e2e.ts': 2.2,
      'test/specs/conductor/login-email-prefill.e2e.ts': 2.0,
    },
  }),
  baseUrl: getWebUrl(),
  maxInstances,
  autoXvfb: false,
  capabilities: [...headlessChromeCapabilities],
  reporters: [
    'spec',
    [
      'junit',
      {
        outputDir: junitOutputDir(),
        outputFileFormat(options: {cid: string}) {
          return `results-${options.cid}.xml`;
        },
      },
    ],
  ],
};
