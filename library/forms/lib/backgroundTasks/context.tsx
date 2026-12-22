// SPDX-License-Identifier: Apache-2.0
import React, {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
} from 'react';
import {BackgroundTaskStore} from './store';
import {
  BackgroundTaskServices,
  isActiveTaskStatus,
  NavigateToFieldTarget,
} from './types';

const BackgroundTaskStoreContext = createContext<BackgroundTaskStore | null>(
  null
);

/**
 * Shared fallback preview store used when a field renders outside a
 * `BackgroundTaskProvider` (for example in isolated unit tests).
 */
const FALLBACK_PREVIEW_STORE = new BackgroundTaskStore({
  projectId: 'preview',
  mode: 'preview',
});

export interface BackgroundTaskProviderProps {
  projectId: string;
  mode: 'full' | 'preview';
  services?: BackgroundTaskServices;
  onNavigateToField?: (target: NavigateToFieldTarget) => void;
  /** Optional external store instance (useful for tests or host control) */
  store?: BackgroundTaskStore;
  children: React.ReactNode;
}

/**
 * Hosts a `BackgroundTaskStore` scoped to a notebook (or preview session).
 *
 * Mount this above `EditRecordPage` (at `NOTEBOOK_ROUTE_PATH`) so tasks with
 * `lineage` or `notebook` scope survive child-record navigation and section
 * swaps without unmounting.
 */
export const BackgroundTaskProvider: React.FC<BackgroundTaskProviderProps> = ({
  projectId,
  mode,
  services,
  onNavigateToField,
  store: externalStore,
  children,
}) => {
  const createdStore = useMemo(() => {
    if (externalStore) return externalStore;
    return new BackgroundTaskStore({
      projectId,
      mode,
      services,
      onNavigateToField,
    });
    // Recreate store only when notebook identity or mode changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [externalStore, projectId, mode]);

  const store = externalStore ?? createdStore;
  const ownsStore = !externalStore;

  useEffect(() => {
    store.updateOptions({services, onNavigateToField});
  }, [store, services, onNavigateToField]);

  // Browser visibility & beforeunload lifecycle bridge
  useEffect(() => {
    if (mode !== 'full' || typeof document === 'undefined') return;

    const handleVisibilityChange = () => {
      void store.emitAppEvent(
        document.visibilityState === 'hidden'
          ? 'app:background'
          : 'app:foreground'
      );
    };

    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      const hasActive = store
        .getSnapshots()
        .some(t => isActiveTaskStatus(t.status) || t.hasUnsavedData);
      if (hasActive) {
        event.preventDefault();
        event.returnValue = '';
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('beforeunload', handleBeforeUnload);
    };
  }, [store, mode]);

  // Dispose internally owned store on unmount / project switch
  const storeRef = useRef(store);
  storeRef.current = store;
  useEffect(() => {
    if (!ownsStore) return;
    const current = store;
    return () => {
      void current.disposeAll();
    };
  }, [ownsStore, store]);

  return (
    <BackgroundTaskStoreContext.Provider value={store}>
      {children}
    </BackgroundTaskStoreContext.Provider>
  );
};

/**
 * Returns the nearest `BackgroundTaskStore`, falling back to a safe preview
 * store when rendered outside a provider (e.g. isolated unit tests).
 */
export function useBackgroundTaskStore(): BackgroundTaskStore {
  return useContext(BackgroundTaskStoreContext) ?? FALLBACK_PREVIEW_STORE;
}

/**
 * Returns true if a real `BackgroundTaskProvider` is mounted above this
 * component.
 */
export function useHasBackgroundTaskProvider(): boolean {
  return useContext(BackgroundTaskStoreContext) !== null;
}
