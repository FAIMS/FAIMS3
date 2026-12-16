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
beginSuite('smoke');

const rootDir = dirname(fileURLToPath(import.meta.url));
const maxInstances = getHeadlessMaxInstances(3);

/**
 * Tier 0 smoke suite headless (CI gate).
 */
export const config = {
  ...baseConfig,
  specs: buildSpecGroups({
    rootDir,
    specDirs: ['test/specs/smoke'],
    workerCount: maxInstances,
    weights: {
      'test/specs/smoke/web-projects-list.e2e.ts': 3.3,
      'test/specs/smoke/app-login.e2e.ts': 2.5,
      'test/specs/smoke/conductor-login.e2e.ts': 1.4,
      'test/specs/smoke/web-login-shell.e2e.ts': 1.2,
      'test/specs/smoke/web-map-layers-list.e2e.ts': 1.2,
    },
  }),
  baseUrl: getAppUrl(),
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
