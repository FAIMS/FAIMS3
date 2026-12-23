// SPDX-License-Identifier: Apache-2.0
import React, {createContext, useContext, useEffect, useMemo} from 'react';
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
 * Used where there is no `BackgroundTaskProvider`, such as the Designer's form
 * preview. Has no services, so tasks can only save through an open form.
 */
const FALLBACK_STORE = new BackgroundTaskStore();

/** Props for `BackgroundTaskProvider`; `services` are needed to save with no form open. */
export interface BackgroundTaskProviderProps {
  /** A new notebook gets a new store */
  projectId: string;
  services?: BackgroundTaskServices;
  onNavigateToField?: (target: NavigateToFieldTarget) => void;
  /** Optional external store instance (useful for tests or host control) */
  store?: BackgroundTaskStore;
  children: React.ReactNode;
}

/**
 * Hosts a `BackgroundTaskStore` for one notebook.
 *
 * Mount this above `EditRecordPage` (at `NOTEBOOK_ROUTE_PATH`) so that tasks
 * survive child-record navigation and section swaps.
 */
export const BackgroundTaskProvider: React.FC<BackgroundTaskProviderProps> = ({
  projectId,
  services,
  onNavigateToField,
  store: externalStore,
  children,
}) => {
  const createdStore = useMemo(() => {
    if (externalStore) return externalStore;
    return new BackgroundTaskStore({services, onNavigateToField});
    // The options are kept up to date below
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [externalStore, projectId]);

  const store = externalStore ?? createdStore;
  const ownsStore = !externalStore;

  useEffect(() => {
    store.updateOptions({services, onNavigateToField});
  }, [store, services, onNavigateToField]);

  // Browser visibility & beforeunload lifecycle bridge
  useEffect(() => {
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
  }, [store]);

  // Dispose internally owned store on unmount / project switch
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
 * Returns the nearest `BackgroundTaskStore`, or a shared one with no services
 * when rendered outside a provider.
 */
export function useBackgroundTaskStore(): BackgroundTaskStore {
  return useContext(BackgroundTaskStoreContext) ?? FALLBACK_STORE;
}
