// SPDX-License-Identifier: Apache-2.0

import {cleanup} from '@testing-library/react';
import {afterAll, afterEach, vi} from 'vitest';

/**
 * Flush Emotion's singleton default cache between files when `isolate: false`
 * reuses the same jsdom document across test files. Without this, every MUI
 * test file leaves hundreds of `<style data-emotion>` tags in `document.head`
 * (1,200+ across a worker), making jsdom's `getComputedStyle` inside
 * `getByRole` / `userEvent` progressively slower on later files.
 */
async function flushDefaultEmotionCache(): Promise<void> {
  if (
    typeof document === 'undefined' ||
    !document.head?.querySelector('style[data-emotion]')
  ) {
    return;
  }
  const {CacheProvider} = await import('@emotion/react');
  const cache = (
    CacheProvider as unknown as {
      _context?: {
        _currentValue?: {
          sheet?: {flush?: () => void};
          inserted?: Record<string, string | true>;
          registered?: Record<string, string>;
        };
      };
    }
  )._context?._currentValue;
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

interface SavedDescriptor {
  target: object;
  key: PropertyKey;
  descriptor: PropertyDescriptor | undefined;
}

const INITIAL_GLOBALS_KEY = Symbol.for('faims3.vitest.initialBrowserGlobals');

function captureDescriptor(target: object, key: PropertyKey): SavedDescriptor {
  return {
    target,
    key,
    descriptor: Object.getOwnPropertyDescriptor(target, key),
  };
}

function restoreDescriptor({target, key, descriptor}: SavedDescriptor): void {
  const current = Object.getOwnPropertyDescriptor(target, key);
  if (current && !current.configurable) {
    return;
  }
  if (descriptor) {
    Object.defineProperty(target, key, descriptor);
  } else {
    Reflect.deleteProperty(target, key);
  }
}

function getInitialDescriptors(): SavedDescriptor[] {
  const holder = globalThis as Record<symbol, SavedDescriptor[] | undefined>;
  if (!holder[INITIAL_GLOBALS_KEY]) {
    const saved: SavedDescriptor[] = [
      captureDescriptor(globalThis, 'queueMicrotask'),
    ];
    if (typeof HTMLCanvasElement !== 'undefined') {
      saved.push(captureDescriptor(HTMLCanvasElement.prototype, 'getContext'));
    }
    if (typeof URL !== 'undefined') {
      saved.push(
        captureDescriptor(URL, 'createObjectURL'),
        captureDescriptor(URL, 'revokeObjectURL')
      );
    }
    if (typeof navigator !== 'undefined') {
      saved.push(
        captureDescriptor(navigator, 'onLine'),
        captureDescriptor(navigator, 'permissions')
      );
    }
    if (typeof window !== 'undefined') {
      saved.push(
        captureDescriptor(window, 'matchMedia'),
        captureDescriptor(window, 'DeviceOrientationEvent'),
        captureDescriptor(window, 'orientation')
      );
      if (window.screen) {
        saved.push(captureDescriptor(window.screen, 'orientation'));
      }
    }
    holder[INITIAL_GLOBALS_KEY] = saved;
  }
  return holder[INITIAL_GLOBALS_KEY];
}

const initialDescriptors = getInitialDescriptors();

afterEach(() => {
  cleanup();
});

afterAll(async () => {
  cleanup();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.useRealTimers();
  for (const saved of initialDescriptors) {
    restoreDescriptor(saved);
  }
  if (typeof window !== 'undefined') {
    try {
      window.localStorage?.clear();
      window.sessionStorage?.clear();
    } catch {
      // ignore opaque origins
    }
    try {
      window.history?.replaceState?.({}, '', '/');
    } catch {
      // ignore
    }
    document.body.innerHTML = '';
    document.body.style.overflow = '';
    document.documentElement.style.overflow = '';
  }
  await flushDefaultEmotionCache();
});
