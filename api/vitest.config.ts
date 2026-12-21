// SPDX-License-Identifier: Apache-2.0
import {loadEnvDistIfUnset} from '@faims3/build-config/node';
import fs from 'node:fs';
import path from 'node:path';
import {defineConfig} from 'vitest/config';
import {
  autoUnmockPlugin,
  vitestMaxWorkers,
} from '../scripts/vitest-helpers.mjs';

const rootDir = __dirname;

// Load `.env` directly (matching `env-cmd -f .env`) without spawning extra
// wrapper processes (`env-cmd` + `cross-env`), then fill any unset keys from
// `.env.dist`.
function loadDotEnvFile(filePath: string): Record<string, string> {
  if (!fs.existsSync(filePath)) return {};
  const result: Record<string, string> = {};
  for (const rawLine of fs.readFileSync(filePath, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    result[key] = val;
  }
  return result;
}

const dotEnv = loadDotEnvFile(path.join(rootDir, '.env'));
const distEnv = loadEnvDistIfUnset(rootDir);

export default defineConfig({
  plugins: [autoUnmockPlugin()],
  resolve: {
    alias: {
      '@faims3/data-model': path.resolve(
        rootDir,
        '../library/data-model/build/src/index.js'
      ),
    },
  },
  test: {
    env: {
      ...distEnv,
      ...dotEnv,
      NODE_ENV: 'test',
      // Disable per-request Morgan HTTP logging and AWS SDK v2 banner during tests
      // to eliminate noisy stdout IPC overhead across parallel workers.
      REQUEST_LOGGING_ENABLED: 'false',
      AWS_SDK_JS_SUPPRESS_MAINTENANCE_MODE_MESSAGE: '1',
    },
    environment: 'node',
    globals: false,
    setupFiles: ['test/setup.ts'],
    include: ['test/**/*.test.ts'],
    exclude:
      process.env.RUN_COUCH_AUTH_PROXY_TESTS === 'true'
        ? []
        : ['test/couchAuthProxy.integration.test.ts'],
    testTimeout: 15_000,
    hookTimeout: 30_000,
    pool: 'forks',
    maxWorkers: vitestMaxWorkers({turboDivisor: 2}),
    isolate: false,
    fileParallelism: true,
    silent: 'passed-only',
    server: {
      deps: {
        // Keep Express on Node's require cache so patchExpressAsync and
        // expressSetup share the same Layer prototype (async error forwarding),
        // and load @faims3/data-model's CJS build natively without Vite transform.
        external: ['express', /\/library\/data-model\/build\/src\//],
      },
    },
  },
});
