// SPDX-License-Identifier: Apache-2.0

import {cleanup} from '@testing-library/react';
import {afterAll, afterEach, vi} from 'vitest';

class ResizeObserverMock {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

globalThis.ResizeObserver =
  ResizeObserverMock as unknown as typeof ResizeObserver;

afterEach(() => {
  cleanup();
});

afterAll(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
  globalThis.ResizeObserver =
    ResizeObserverMock as unknown as typeof ResizeObserver;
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
});
