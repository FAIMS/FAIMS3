import {dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {config as baseConfig} from './wdio.conf.ts';
import {headlessChromeCapabilities} from './chrome-headless-capabilities.ts';
import {getAppUrl, loadE2eEnv} from './test/helpers/env.ts';
import {beginSuite, junitOutputDir} from './test/helpers/artifacts.ts';
import {
  buildSpecGroups,
  getHeadlessMaxInstances,
} from './test/helpers/spec-groups.ts';

loadE2eEnv();
beginSuite('app');

const rootDir = dirname(fileURLToPath(import.meta.url));
const maxInstances = getHeadlessMaxInstances(4);

/**
 * Fieldmark app e2e (test/specs/app/**) with headless Chrome.
 * baseUrl = WEB_APP_PUBLIC_URL (default http://localhost:3000).
 * Suite label: `app`.
 * Set E2E_MAX_INSTANCES=1 to force serial execution for debugging.
 */
export const config = {
  ...baseConfig,
  specs: buildSpecGroups({
    rootDir,
    specDirs: ['test/specs/app'],
    workerCount: maxInstances,
    // Keep survey-remote-cleanup isolated from specs that click the first
    // not-active notebook row for projectContributor.
    exclusiveGroups: [
      [
        'test/specs/app/survey-remote-cleanup.e2e.ts',
        'test/specs/app/map-layers.e2e.ts',
        'test/specs/app/notebook-activate.e2e.ts',
      ],
    ],
    weights: {
      'test/specs/app/notebook-schema-compatibility.e2e.ts': 13.7,
      'test/specs/app/survey-remote-cleanup.e2e.ts': 9.5,
      'test/specs/app/login.e2e.ts': 8.4,
      'test/specs/app/notebook-tab-context.e2e.ts': 7.9,
      'test/specs/app/notebook-map.e2e.ts': 7.7,
      'test/specs/app/impersonation.e2e.ts': 4.7,
      'test/specs/app/record-crud.e2e.ts': 4.7,
      'test/specs/app/invite-redeem.e2e.ts': 3.9,
      'test/specs/app/sync-settings.e2e.ts': 3.1,
      'test/specs/app/notebook-activate.e2e.ts': 3.0,
      'test/specs/app/map-layers.e2e.ts': 2.9,
    },
  }),
  baseUrl: getAppUrl(),
  maxInstances,
  // Headless Chrome does not need Xvfb; wrapping it distorts screenshot aspect.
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
