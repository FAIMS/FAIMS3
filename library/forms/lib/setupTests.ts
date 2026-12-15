// SPDX-License-Identifier: Apache-2.0

import {cleanup} from '@testing-library/react';
import {afterAll, afterEach, vi} from 'vitest';

const originalCanvasGetContext =
  typeof HTMLCanvasElement !== 'undefined'
    ? HTMLCanvasElement.prototype.getContext
    : undefined;

afterEach(() => {
  cleanup();
});

afterAll(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
  if (typeof HTMLCanvasElement !== 'undefined' && originalCanvasGetContext) {
    HTMLCanvasElement.prototype.getContext = originalCanvasGetContext;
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
});
