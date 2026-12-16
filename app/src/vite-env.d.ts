// SPDX-License-Identifier: Apache-2.0

/*
 * Filename: vite-env.d.ts
 * Description:
 *   Vite types
 */

/// <reference types="vite/client" />
declare const __APP_VERSION__: string;

interface ImportMetaEnv {
  /** When true, manual notebook deactivation destroys local Pouch/IndexedDB; optional, default false */
  readonly VITE_DELETE_ON_DEACTIVATION?: string;
}

declare module 'redux-persist-indexeddb-storage' {
  export interface IndexedDBStorage {
    db: unknown;
    getItem: (key: string) => Promise<unknown>;
    setItem: (key: string, value: unknown) => Promise<unknown>;
    removeItem: (key: string) => Promise<unknown>;
  }

  export type IndexedDBStorageFactory = (dbName: string) => IndexedDBStorage;

  const createStorage: IndexedDBStorageFactory;
  export default createStorage;
}
