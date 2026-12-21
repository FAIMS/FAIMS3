// SPDX-License-Identifier: Apache-2.0

/**
 * Shared Vitest configuration helpers for FAIMS3 packages:
 * 1. `vitestMaxWorkers`: caps per-package worker concurrency under Turborepo
 *    so parallel workspace test runs do not oversubscribe CPU cores.
 * 2. `muiSubpathPlugin`: rewrites `@mui/icons-material` barrel imports into
 *    direct subpath imports during test transforms so workers do not parse
 *    2,200+ unused icon modules.
 * 3. `autoUnmockPlugin`: makes `isolate: false` safe by unmocking every
 *    `vi.mock`/`vi.doMock` specifier and calling `vi.resetModules()` around
 *    test files that declare module mocks.
 */

import fs from 'node:fs';
import {createRequire} from 'node:module';
import os from 'node:os';
import path from 'node:path';

/**
 * Compute an appropriate Vitest worker count. When running inside Turborepo
 * (`TURBO_HASH` is set), multiple workspace packages execute concurrently on
 * the same machine, so capping per-package workers avoids spawning 4x as many
 * processes as CPU cores (which multiplies cold-import work and causes heavy
 * context-switch thrashing). Solo package runs keep full parallelism.
 */
export function vitestMaxWorkers({turboDivisor = 2} = {}) {
  const cpus =
    typeof os.availableParallelism === 'function'
      ? os.availableParallelism()
      : os.cpus().length;
  if (process.env.TURBO_HASH) {
    return Math.max(1, Math.floor(cpus / turboDivisor));
  }
  return undefined;
}

function buildMuiIconsMap(resolveFromDir) {
  const req = createRequire(path.join(resolveFromDir, 'package.json'));
  const map = new Map();
  try {
    const iconsPkgPath = req.resolve('@mui/icons-material/package.json');
    const iconsDir = path.dirname(iconsPkgPath);
    const iconsIndex = fs.readFileSync(
      path.join(iconsDir, 'index.mjs'),
      'utf8'
    );
    const re =
      /export\s*\{\s*default\s+as\s+(\w+)\s*\}\s*from\s*["']\.\/([^"']+)\.mjs["']/g;
    let m;
    while ((m = re.exec(iconsIndex)) !== null) {
      map.set(m[1], `@mui/icons-material/${m[2]}`);
    }
  } catch {
    // Package may not depend on @mui/icons-material
  }
  return map;
}

/**
 * Vite plugin that rewrites named barrel imports from `@mui/icons-material`
 * into direct subpath imports so test workers only load the icons actually
 * used rather than the 2,200+ icon barrel.
 */
export function muiSubpathPlugin(resolveFromDir) {
  const iconsMap = buildMuiIconsMap(resolveFromDir);
  const importRe =
    /^([ \t]*)import\s*\{([\s\S]*?)\}\s*from\s*['"]@mui\/icons-material['"]\s*;?/gm;

  return {
    name: 'faims3-vitest-mui-icons-subpath',
    enforce: 'pre',
    transform(code, id) {
      if (iconsMap.size === 0 || !code.includes('@mui/icons-material')) {
        return null;
      }
      if (!/\.[cm]?[jt]sx?(?:\?.*)?$/.test(id)) return null;
      if (id.includes('/node_modules/@mui/')) return null;

      let changed = false;
      const out = code.replace(importRe, (full, indent, specBlock) => {
        const cleaned = specBlock
          .replace(/\/\*[\s\S]*?\*\//g, '')
          .replace(/\/\/[^\n]*/g, '');

        const lines = [];
        const fallback = [];
        for (const rawItem of cleaned.split(',')) {
          const item = rawItem.trim();
          if (!item) continue;
          if (item.startsWith('type ')) {
            fallback.push(item);
            continue;
          }
          const m = item.match(/^(\w+)(?:\s+as\s+(\w+))?$/);
          if (!m) {
            fallback.push(item);
            continue;
          }
          const [, imported, local = imported] = m;
          const target = iconsMap.get(imported);
          if (target) {
            lines.push(`${indent}import ${local} from '${target}';`);
          } else {
            fallback.push(item);
          }
        }

        if (lines.length === 0) return full;
        changed = true;
        if (fallback.length > 0) {
          lines.push(
            `${indent}import {${fallback.join(', ')}} from '@mui/icons-material';`
          );
        }
        return lines.join('\n');
      });

      return changed ? {code: out, map: null} : null;
    },
  };
}

/**
 * Vite plugin for `isolate: false` Vitest runs: scans each test file for
 * `vi.mock('specifier', ...)` / `vi.doMock('specifier', ...)` calls, resets
 * the module graph before imports via `vi.hoisted(() => vi.resetModules())`,
 * and appends an `afterAll` hook that calls `vi.doUnmock('specifier')` for
 * each mocked module followed by `vi.resetModules()`.
 *
 * Uses only public Vitest APIs so workers stay warm across files without
 * depending on Vitest internals or leaking per-file mocks.
 */
export function autoUnmockPlugin() {
  const mockSpecRe = /\bvi\.(?:mock|doMock)\s*\(\s*(['"`])([^'"`]+)\1/g;

  return {
    name: 'faims3-vitest-auto-unmock',
    enforce: 'pre',
    transform(code, id) {
      if (!/(?:\.(?:test|spec)|\/testUtils)\.[cm]?[jt]sx?(?:\?.*)?$/.test(id)) {
        return null;
      }
      if (!code.includes('vi.mock') && !code.includes('vi.doMock')) return null;

      const specs = new Set();
      let m;
      mockSpecRe.lastIndex = 0;
      while ((m = mockSpecRe.exec(code)) !== null) {
        specs.add(m[2]);
      }
      if (specs.size === 0) return null;

      const unmocks = [...specs]
        .map(s => `  vi.doUnmock(${JSON.stringify(s)});`)
        .join('\n');

      // Use the literal `vi` identifier so Vitest's own transform resolves
      // relative specifiers to exact module IDs.
      const hasViImport =
        /\bimport\b[^;]*\bvi\b[^;]*from\s+['"]vitest['"]/.test(code);
      const importLine = hasViImport
        ? `import { afterAll as __faims3_afterAll } from 'vitest';`
        : `import { afterAll as __faims3_afterAll, vi } from 'vitest';`;

      const header = hasViImport
        ? `vi.hoisted(() => { vi.resetModules(); });\n`
        : `import { vi as __faims3_vi_pre } from 'vitest';\n__faims3_vi_pre.hoisted(() => { __faims3_vi_pre.resetModules(); });\n`;

      const footer = `
${importLine}
__faims3_afterAll(() => {
${unmocks}
  vi.resetModules();
});
`;
      return {code: header + code + footer, map: null};
    },
  };
}

/**
 * Flush Emotion's singleton default cache between files when `isolate: false`
 * reuses the same jsdom document across test files. Without this, every MUI
 * test file leaves hundreds of `<style data-emotion>` tags in `document.head`,
 * making jsdom's `getComputedStyle` inside `getByRole` / `userEvent`
 * progressively slower on later files.
 *
 * Callers pass `() => import('@emotion/react')` so each workspace package
 * flushes its own resolved `@emotion/react` singleton instance.
 */
export async function flushDefaultEmotionCache(loadEmotion) {
  if (
    typeof document === 'undefined' ||
    !document.head?.querySelector('style[data-emotion]')
  ) {
    return;
  }
  const {CacheProvider} = await loadEmotion();
  const cache = CacheProvider?._context?._currentValue;
  if (!cache) {
    return;
  }
  cache.sheet?.flush?.();
  if (cache.inserted) {
    for (const key of Object.keys(cache.inserted)) {
      delete cache.inserted[key];
    }
  }
  if (cache.registered) {
    for (const key of Object.keys(cache.registered)) {
      delete cache.registered[key];
    }
  }
}
