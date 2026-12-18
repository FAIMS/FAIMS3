// SPDX-License-Identifier: Apache-2.0

import {cleanup} from '@testing-library/react';
import {afterAll, afterEach, vi} from 'vitest';
import {flushDefaultEmotionCache} from '../../../scripts/vitest-helpers.mjs';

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
  await flushDefaultEmotionCache(() => import('@emotion/react'));
});
