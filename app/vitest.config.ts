// SPDX-License-Identifier: Apache-2.0

/*
 * Filename: vitest.config.ts
 * Description:
 *   Configuration for Vitest testing
 */

import {loadEnvDistIfUnset} from '@faims3/build-config/node';
import path from 'node:path';
import {defineConfig} from 'vitest/config';
import {
  autoUnmockPlugin,
  muiSubpathPlugin,
  vitestMaxWorkers,
} from '../scripts/vitest-helpers.mjs';

const distEnv = loadEnvDistIfUnset(process.cwd());
const rootDir = import.meta.dirname;

export default defineConfig({
  plugins: [muiSubpathPlugin(rootDir), autoUnmockPlugin()],
  resolve: {
    alias: {
      events: 'rollup-plugin-node-polyfills/polyfills/events',
      '@faims3/data-model': path.resolve(
        rootDir,
        '../library/data-model/build/src/index.js'
      ),
    },
    preserveSymlinks: false,
  },
  define: {
    global: 'globalThis',
    'process.env': {},
    __APP_VERSION__: JSON.stringify(
      process.env.npm_package_version ?? 'unknown'
    ),
  },
  test: {
    env: distEnv,
    globals: true,
    environment: 'jsdom',
    setupFiles: path.resolve(rootDir, 'src/setupTests.ts'),
    css: false,
    testTimeout: 15_000,
    pool: 'threads',
    maxWorkers: vitestMaxWorkers({turboDivisor: 2}),
    isolate: false,
    fileParallelism: true,
    silent: 'passed-only',
    server: {
      deps: {
        external: [
          /\/library\/data-model\/build\/src\//,
          /\/library\/forms\/dist\//,
        ],
      },
    },
    include: ['src/**/*.{test,spec}.{js,mjs,cjs,ts,mts,cts,jsx,tsx}'],
    coverage: {
      reporter: ['text', 'json', 'html'],
      include: ['src/**/*'],
      exclude: [],
    },
  },
});
