// SPDX-License-Identifier: Apache-2.0

/*
 * Filename: setupTests.ts
 * Description:
 *   TODO
 */

// jest-dom adds custom jest matchers for asserting on DOM nodes.
// allows you to do things like:
// expect(element).toHaveTextContent(/react/i)
// learn more: https://github.com/testing-library/jest-dom
//import '@testing-library/jest-dom';
//jest.setTimeout(15000); // in milliseconds

import PouchDB from 'pouchdb-browser';
import PouchDBAdaptorMemory from 'pouchdb-adapter-memory';
import {ProjectID} from '@faims3/data-model';
import {cleanup} from '@testing-library/react';
import {afterAll, afterEach, vi} from 'vitest';
PouchDB.plugin(PouchDBAdaptorMemory);

afterEach(() => {
  cleanup();
});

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
    const saved: SavedDescriptor[] = [];
    if (typeof navigator !== 'undefined') {
      saved.push(captureDescriptor(navigator, 'onLine'));
    }
    if (typeof window !== 'undefined') {
      saved.push(captureDescriptor(window, 'matchMedia'));
    }
    holder[INITIAL_GLOBALS_KEY] = saved;
  }
  return holder[INITIAL_GLOBALS_KEY];
}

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

const initialDescriptors = getInitialDescriptors();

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

const projdbs: any = {};

async function mockProjectDB(project_id: ProjectID) {
  if (projdbs[project_id] === undefined) {
    const db = new PouchDB(project_id, {adapter: 'memory'});
    projdbs[project_id] = db;
  }
  return projdbs[project_id];
}

vi.mock('./sync/index', () => ({
  getProjectDB: mockProjectDB,
}));

async function mockGetTokenForCluster(listing_id: string) {
  return 'token-' + listing_id;
}

vi.mock('./users', async importOriginal => {
  const actual = await importOriginal<typeof import('./users')>();
  return {
    ...actual,
    getTokenForCluster: mockGetTokenForCluster,
    shouldDisplayRecord: () => true,
  };
});
