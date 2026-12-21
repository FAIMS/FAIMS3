// SPDX-License-Identifier: Apache-2.0
import {loadEnvDistIfUnset} from '@faims3/build-config/node';
import path from 'node:path';
import {defineConfig, type ViteUserConfig} from 'vitest/config';
import {
  autoUnmockPlugin,
  muiSubpathPlugin,
  vitestMaxWorkers,
} from '../scripts/vitest-helpers.mjs';

const distEnv = loadEnvDistIfUnset(process.cwd());
const rootDir = import.meta.dirname;
const browserEnabled = process.argv.some(arg => arg.includes('--browser'));

export default defineConfig(async () => {
  const browserConfig: NonNullable<ViteUserConfig['test']>['browser'] =
    browserEnabled
      ? {
          enabled: true,
          headless: true,
          // Lazy-loaded so jsdom runs don't pay webdriverio's startup cost; cast
          // avoids pnpm peer-set nominal mismatch between vitest/config and webdriverio.
          provider: (
            await import('@vitest/browser-webdriverio')
          ).webdriverio() as unknown as NonNullable<
            NonNullable<ViteUserConfig['test']>['browser']
          >['provider'],
          instances: [{browser: 'chrome' as const}],
        }
      : undefined;

  return {
    plugins: [muiSubpathPlugin(rootDir), autoUnmockPlugin()],
    define: {
      global: 'globalThis',
      // Replace __APP_VERSION__ with package.json version at build time
      __APP_VERSION__: JSON.stringify(
        process.env.npm_package_version ?? 'unknown'
      ),
    },
    resolve: {
      alias: {
        '@': path.resolve(rootDir, './src'),
        '@faims3/data-model': path.resolve(
          rootDir,
          '../library/data-model/build/src/index.js'
        ),
      },
      dedupe: ['@mui/material', '@emotion/react', '@emotion/styled'],
    },
    test: {
      env: distEnv,
      environment: 'jsdom',
      globals: true,
      setupFiles: path.resolve(rootDir, './src/setupTests.ts'),
      css: false,
      testTimeout: 15_000,
      pool: 'forks' as const,
      maxWorkers: vitestMaxWorkers(),
      isolate: false,
      fileParallelism: true,
      silent: 'passed-only' as const,
      server: {
        deps: {
          external: [
            /\/library\/data-model\/build\/src\//,
            /\/library\/forms\/dist\//,
          ],
        },
      },
      // jsdom by default. Chrome via WebdriverIO is opt-in:
      // `pnpm exec vitest --browser.enabled`
      ...(browserConfig ? {browser: browserConfig} : {}),
    },
  };
});
