// SPDX-License-Identifier: Apache-2.0

/*
 * Filename: App.tsx
 * Description:
 *   Main application entry point. Configures routing, theming, state management,
 *   and core providers for the FAIMS3 application.
 *   This file uses React Router v6's Data Router API (createBrowserRouter) which
 *   enables advanced features like:
 *   - useBlocker for navigation blocking (used to flush pending form saves)
 *   - Loader/action patterns for data fetching
 *   - Built-in error boundaries per route
 *   - Pending navigation states via useNavigation
 */

// import '@capacitor-community/safe-area';
// import {SafeArea} from '@capacitor-community/safe-area';
import {StyledEngineProvider, ThemeProvider} from '@mui/material/styles';
import {QueryClientProvider} from '@tanstack/react-query';
import {
  createBrowserRouter,
  Outlet,
  RouteObject,
  RouterProvider,
} from 'react-router-dom';
import './App.css';
import {config} from './buildconfig';
import {TolerantPrivateRoute} from './constants/privateRouter';
import * as ROUTES from './constants/routes';
import {NotebookRouteProvider} from './context/notebookRoute';
import {NotebookViewTabProvider} from './context/notebookViewTab';
import {NotebookBackgroundTaskShell} from './gui/components/notebook/NotebookBackgroundTaskShell';
import {NotificationProvider} from './context/popup';
import {InitialiseGate, StateProvider} from './context/store';
import {AuthReturn} from './gui/components/authentication/auth_return';
import {DownloadOfflineMap} from './gui/components/maps/DownloadOfflineMap';
import {ContextualLayerPrompt} from './gui/components/maps/ContextualLayerPrompt';
import {NotebookOfflineMapPrompt} from './gui/components/maps/OfflineMapPrompt';
import MainLayout from './gui/layout';
import NotFound404 from './gui/pages/404';
import AboutBuild from './gui/pages/about-build';
import {EditRecordPage} from './gui/pages/editRecord';
import Notebook from './gui/pages/notebook';
import {PouchExplorer} from './gui/pages/pouchExplorer';
import {SignIn} from './gui/pages/signin';
import {ViewRecordPage} from './gui/pages/viewRecord';
import Workspace from './gui/pages/workspace';
import {theme} from './gui/themes';
import {AppUrlListener} from './native_hooks';
import {VersionWarning} from './gui/components/VersionWarning';
import {registerAppRouter} from './appRouter';
import {queryClient} from './queryClient';
import {useProjectRouteGuard} from './utils/useProjectRouteGuard';
import {ContextualLayerManager} from './gui/components/maps/ContextualLayerManager';
import {ContextualLayerPreview} from './gui/components/maps/ContextualLayerPreview';
import {OfflineMapManager} from './gui/components/maps/OfflineMapManager';
import {OfflineMapsHome} from './gui/components/maps/OfflineMapsHome';
import {EditOfflineMap} from './gui/components/maps/EditOfflineMap';

// =============================================================================
// REACT QUERY CONFIGURATION
// =============================================================================

/**
 * Global React Query client configuration.
 *
 * Provides sensible defaults for caching, retries, and refetching behaviour
 * across the application. The `queryClient` instance and per-option inline
 * comments live in `./queryClient.ts` (also imported by non-React cleanup paths).
 */

// =============================================================================
// ROUTE LAYOUT COMPONENTS
// =============================================================================

/**
 * Root layout component that wraps all routes.
 *
 * Provides:
 * - Deep link handling via AppUrlListener
 * - {@link useProjectRouteGuard} for stale notebook URLs after upstream removal
 * - Main application layout (header, navigation, etc.)
 * - Outlet for nested route content
 *
 * This component must be inside the router context to allow AppUrlListener
 * to use navigation hooks.
 */
const RootLayout = () => {
  // Redirect stale notebook URLs when upstream removal drops the project from Redux.
  useProjectRouteGuard();

  return (
    <>
      {/* Handle deep links and app URL schemes */}
      <AppUrlListener />

      {/** Display app version warning if mismatched */}
      <VersionWarning />

      {/* Main application layout (header, sidebar, etc.) */}
      <MainLayout>
        <NotebookOfflineMapPrompt />
        <ContextualLayerPrompt />
        {/* Nested route content renders here */}
        <Outlet />
      </MainLayout>
    </>
  );
};

// =============================================================================
// ROUTE DEFINITIONS
// =============================================================================

/**
 * Application route configuration.
 *
 * Routes are organized into logical groups:
 * 1. Public routes (sign in, auth callback)
 * 2. Protected routes (workspace, notebooks, records)
 * 3. Utility routes (about, debug tools)
 * 4. Catch-all 404
 *
 * Protection is handled by wrapper components:
 * - TolerantPrivateRoute: Allows offline access with cached credentials
 * - ActivePrivateRoute: Requires active authentication
 * - OnlineOnlyRoute: Requires network connectivity
 */
const routes: RouteObject[] = [
  {
    // Root layout wraps all routes
    element: <RootLayout />,
    children: [
      // =========================================================================
      // PUBLIC ROUTES
      // =========================================================================
      {
        path: ROUTES.SIGN_IN,
        element: <SignIn />,
      },
      {
        path: ROUTES.AUTH_RETURN,
        element: <AuthReturn />,
      },

      // =========================================================================
      // PROTECTED ROUTES - WORKSPACE & NOTEBOOKS
      // =========================================================================
      {
        path: ROUTES.INDEX,
        element: (
          <TolerantPrivateRoute>
            <Workspace />
          </TolerantPrivateRoute>
        ),
      },
      {
        path: ROUTES.NOTEBOOK_ROUTE_PATH,
        element: (
          <TolerantPrivateRoute>
            <NotebookRouteProvider>
              <NotebookViewTabProvider>
                <NotebookBackgroundTaskShell>
                  <Outlet />
                </NotebookBackgroundTaskShell>
              </NotebookViewTabProvider>
            </NotebookRouteProvider>
          </TolerantPrivateRoute>
        ),
        children: [
          {index: true, element: <Notebook />},

          // =====================================================================
          // PROTECTED ROUTES - RECORD MANAGEMENT
          // =====================================================================
          {
            // Edit an existing record
            path: ROUTES.EDIT_RECORD_ROUTE_PATH,
            element: <EditRecordPage />,
          },
          {
            // View a record (read-only)
            path: ROUTES.VIEW_RECORD_ROUTE_PATH,
            element: <ViewRecordPage />,
          },
        ],
      },

      // =========================================================================
      // UTILITY ROUTES
      // =========================================================================
      {
        path: ROUTES.ABOUT_BUILD,
        element: <AboutBuild />,
      },
      // Offline maps route (conditionally included based on build config)
      ...(config.offlineMaps
        ? [
            {
              path: ROUTES.OFFLINE_MAPS,
              element: <OfflineMapsHome />,
            },
            {
              path: ROUTES.OFFLINE_MAP_REGIONS,
              element: <OfflineMapManager />,
            },
            {
              path: ROUTES.OFFLINE_MAP_LAYERS,
              element: <ContextualLayerManager />,
            },
            {
              path: `${ROUTES.OFFLINE_MAP_LAYERS}/:assetId`,
              element: <ContextualLayerPreview />,
            },
            {
              path: ROUTES.OFFLINE_MAP_NEW,
              element: <DownloadOfflineMap />,
            },
            {
              path: ROUTES.getOfflineMapEditRoute({
                offlineMapId: ':offlineMapId',
              }),
              element: <EditOfflineMap />,
            },
          ]
        : []),
      {
        // Debug tool for inspecting PouchDB state
        path: ROUTES.POUCH_EXPLORER,
        element: <PouchExplorer />,
      },

      // =========================================================================
      // CATCH-ALL 404
      // =========================================================================
      {
        path: '*',
        element: <NotFound404 />,
      },
    ],
  },
];

/**
 * Create the data router instance.
 *
 * Using createBrowserRouter (Data Router API) instead of <BrowserRouter>
 * enables advanced features:
 *
 * - useBlocker: Block navigation and show confirmation or flush pending saves
 * - useNavigation: Access pending navigation state for loading indicators
 * - loader/action: Colocate data fetching with routes (future enhancement)
 * - errorElement: Per-route error boundaries (future enhancement)
 *
 * @see https://reactrouter.com/en/main/routers/create-browser-router
 */
const router = createBrowserRouter(routes);
// Expose router to thunks that need to leave a removed notebook route.
registerAppRouter(router);

// =============================================================================
// APPLICATION ROOT
// =============================================================================

/**
 * Main application component.
 *
 * Sets up the provider hierarchy:
 * 1. StateProvider - Global application state (auth, projects, etc.)
 * 2. InitialiseGate - Ensures app Redux store is initialised before rendering
 * 3. NotificationProvider - Toast/snackbar notifications
 * 4. QueryClientProvider - React Query for server state
 * 5. StyledEngineProvider - MUI style injection order
 * 6. ThemeProvider - MUI theme configuration
 * 7. RouterProvider - React Router with data router
 *
 * Note: Providers are ordered so that:
 * - State and initialisation happen first
 * - Notifications are available everywhere
 * - React Query is available in all routes
 * - Theming wraps all UI
 * - Router is innermost so routes can use all providers
 */
export default function App() {
  return (
    <StateProvider>
      <InitialiseGate>
        <NotificationProvider>
          <QueryClientProvider client={queryClient}>
            <StyledEngineProvider injectFirst>
              <ThemeProvider theme={theme}>
                <RouterProvider router={router} />
              </ThemeProvider>
            </StyledEngineProvider>
          </QueryClientProvider>
        </NotificationProvider>
      </InitialiseGate>
    </StateProvider>
  );
}
