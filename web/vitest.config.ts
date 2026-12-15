// SPDX-License-Identifier: Apache-2.0
import {loadEnvDistIfUnset} from '@faims3/build-config/node';
import {defineConfig} from 'vitest/config';
import {webdriverio} from '@vitest/browser-webdriverio';
import path from 'path';

const distEnv = loadEnvDistIfUnset(process.cwd());

export default defineConfig({
  define: {
    global: 'globalThis',
    // Replace __APP_VERSION__ with package.json version at build time
    __APP_VERSION__: JSON.stringify(process.env.npm_package_version),
  },
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, './src'),
    },
    dedupe: ['@mui/material', '@emotion/react', '@emotion/styled'],
  },
  test: {
    env: distEnv,
    environment: 'jsdom',
    globals: true,
    setupFiles: './src/setupTests.ts',
    // jsdom by default. Chrome via WebdriverIO is opt-in:
    // `pnpm exec vitest --browser.enabled`
    browser: {
      enabled: false,
      headless: true,
      provider: webdriverio(),
      instances: [
        {
          browser: 'chrome',
        },
      ],
    },
  },
});
