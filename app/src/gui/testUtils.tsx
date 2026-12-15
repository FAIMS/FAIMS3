// SPDX-License-Identifier: Apache-2.0

/*
 * Filename: utils.tsx
 * Description:
 *   TODO
 */

import {vi} from 'vitest';
import {Role} from '@faims3/data-model';

const testUser: ActiveUser = {
  username: 'testUser',
  serverId: 'test-server',
  token: 'foo',
  parsedToken: {
    username: 'testUser',
    server: 'test-server',
    exp: 0,
  },
  profile: {
    id: 'testUser',
    name: 'Ada Lovelace',
    email: 'ada@example.com',
    isVerified: true,
    globalRoles: [],
    capabilities: {
      canCreateProjectInAnyTeam: false,
      canCreateTemplateInAnyTeam: false,
      canUploadMapLayerInAnyTeam: false,
      canUpdateSomeProject: false,
    },
  },
  expiresAt: 0,
};

const testProject = {
  created: 'Unknown',
  description: 'No description',
  isActivated: true,
  last_updated: 'Unknown',
  listing_id: 'default',
  name: 'Test Name',
  project_id: 'test-project',
  projectId: 'test-project',
  serverId: 'test-server',
  status: 'published',
  metadata: {name: 'Test Name'},
  effectiveRoles: [Role.PROJECT_GUEST],
  uiSpecificationId: 'spec',
  uiSpecProperties: {
    schemaVersion: '1.0.0',
    hash: 'a'.repeat(64),
  },
};

const mockState = {
  projects: {
    servers: {
      'test-server': {
        serverId: 'test-server',
        serverUrl: 'http://test-server.example',
        serverTitle: 'Test Server',
        listed: {},
        activated: {
          'test-project': testProject,
        },
      },
    },
  },
  auth: {
    activeUser: testUser,
    servers: {
      'test-server': {
        users: {
          testUser,
        },
      },
    },
  },
};

// Mock just the store with getState method
vi.mock('../context/store', () => ({
  store: {
    getState: vi.fn(() => mockState),
    dispatch: vi.fn(),
    subscribe: vi.fn(() => vi.fn()), // subscribe returns unsubscribe function
  },
  useAppDispatch: () => vi.fn(),
  useAppSelector: vi.fn(fn => fn(mockState)),
}));

// Mock React DOM createRoot to prevent DOM mounting during tests
vi.mock('react-dom/client', () => ({
  default: {
    createRoot: vi.fn(() => ({
      render: vi.fn(),
      unmount: vi.fn(),
    })),
  },
}));

// Mock the authSlice
vi.mock('../../context/slices/authSlice', () => ({
  // Mock the selector
  selectActiveUser: vi.fn(() => ({
    serverId: 'test-server',
    username: 'testuser',
    token: 'test-token',
    parsedToken: {
      username: 'testuser',
      server: 'test-server',
      exp: Date.now() / 1000 + 3600, // expires in 1 hour
    },
    profile: {
      id: 'testuser',
      name: 'Test User',
      email: 'testuser@example.com',
      isVerified: true,
      globalRoles: [],
      capabilities: {
        canCreateProjectInAnyTeam: false,
        canCreateTemplateInAnyTeam: false,
        canUploadMapLayerInAnyTeam: false,
        canUpdateSomeProject: false,
      },
    },
    expiresAt: Date.now() / 1000 + 3600,
  })),

  // Mock other selectors that might be used
  selectIsAuthenticated: vi.fn(() => true),
  selectActiveToken: vi.fn(() => ({
    token: 'test-token',
    refreshToken: 'test-refresh-token',
    parsedToken: {
      username: 'testuser',
      exp: Date.now() / 1000 + 3600,
    },
    expiresAt: Date.now() / 1000 + 3600,
  })),

  // Mock action creators
  setActiveUser: vi.fn(),
  removeServerConnection: vi.fn(),
  clearActiveConnection: vi.fn(),
  refreshIsAuthenticated: vi.fn(),
  assignServerConnection: vi.fn(),
  setServerConnection: vi.fn(),
  refreshToken: vi.fn(),
  refreshActiveUser: vi.fn(),
  refreshAllUsers: vi.fn(),

  // Mock other exports as needed
  isTokenValid: vi.fn(() => true),
}));

import React from 'react';
import {configureStore} from '@reduxjs/toolkit';
import {Provider} from 'react-redux';
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {ThemeProvider} from '@mui/material/styles';
import testTheme from './themes/fieldmark';
import {ActiveUser} from '../context/slices/authSlice';
import {NotificationContext} from '../context/popup';
import {Router} from 'react-router-dom';
import {NotebookRouteProvider} from '../context/notebookRoute';
import {NotebookViewTabProvider} from '../context/notebookViewTab';
import {FLUSH, REHYDRATE, PAUSE, PERSIST, PURGE, REGISTER} from 'redux-persist';

// Mock notification context
const mockNotificationContext = {
  showError: vi.fn(),
  showSuccess: vi.fn(),
  showWarning: vi.fn(),
  showInfo: vi.fn(),
};

// Test wrapper component
export const TestWrapper: React.FC<{children: React.ReactNode}> = ({
  children,
}) => {
  const testStore = configureStore({
    reducer: {
      auth: () => null,
      projects: () => null,
      alerts: () => null,
    },
    middleware: getDefaultMiddleware =>
      getDefaultMiddleware({
        serializableCheck: {
          ignoredActions: [FLUSH, REHYDRATE, PAUSE, PERSIST, PURGE, REGISTER],
        },
      }),
  });

  const queryClient = new QueryClient();

  return (
    <Router
      location={{
        pathname: '/',
        search: '',
        hash: '',
        state: null,
        key: 'default',
      }}
      navigator={{
        createHref: vi.fn(to =>
          typeof to === 'string'
            ? to
            : `${to.pathname ?? ''}${to.search ?? ''}${to.hash ?? ''}`
        ),
        push: vi.fn(),
        replace: vi.fn(),
        go: vi.fn(),
      }}
    >
      <NotificationContext.Provider value={mockNotificationContext}>
        <QueryClientProvider client={queryClient}>
          <Provider store={testStore}>
            <ThemeProvider theme={testTheme}>
              <NotebookRouteProvider>
                <NotebookViewTabProvider>{children}</NotebookViewTabProvider>
              </NotebookRouteProvider>
            </ThemeProvider>
          </Provider>
        </QueryClientProvider>
      </NotificationContext.Provider>
    </Router>
  );
};
