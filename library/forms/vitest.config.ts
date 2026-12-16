// SPDX-License-Identifier: Apache-2.0

import path from 'node:path';
import {defineConfig} from 'vitest/config';
import {
  autoUnmockPlugin,
  muiSubpathPlugin,
  vitestMaxWorkers,
} from '../../scripts/vitest-helpers.mjs';

const rootDir = import.meta.dirname;

export default defineConfig({
  plugins: [muiSubpathPlugin(rootDir), autoUnmockPlugin()],
  resolve: {
    alias: {
      events: 'rollup-plugin-node-polyfills/polyfills/events',
      '@faims3/data-model': path.resolve(
        rootDir,
        '../data-model/build/src/index.js'
      ),
    },
    preserveSymlinks: false,
  },
  define: {
    global: 'globalThis',
    'process.env': {},
  },
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: path.resolve(rootDir, 'lib/setupTests.ts'),
    css: false,
    testTimeout: 15_000,
    pool: 'forks',
    maxWorkers: vitestMaxWorkers({turboDivisor: 2}),
    isolate: false,
    fileParallelism: true,
    silent: 'passed-only',
    server: {
      deps: {
        external: [/\/library\/data-model\/build\/src\//],
      },
    },
    // Only TS or TSX files
    include: ['**/*.{test,spec}.ts?(x)'],
    exclude: ['dist/*', 'node_modules', 'build', '.turbo'],
    coverage: {
      reporter: ['text', 'json', 'html'],
      include: ['lib/**/*'],
      exclude: [],
    },
  },
});
