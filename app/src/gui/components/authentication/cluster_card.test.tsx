// SPDX-License-Identifier: Apache-2.0

import '@testing-library/jest-dom/vitest';
import {TestWrapper} from '../../testUtils';
import {render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {afterEach, describe, expect, it, vi} from 'vitest';
import {useAppSelector} from '../../../context/store';
import ClusterCard from './cluster_card';

describe('ClusterCard', () => {
  const originalUseAppSelector = vi
    .mocked(useAppSelector)
    .getMockImplementation();

  afterEach(() => {
    if (originalUseAppSelector) {
      vi.mocked(useAppSelector).mockImplementation(originalUseAppSelector);
    }
  });

  it('keeps the action menu and expired-session alert for a browser connection without an in-memory token', async () => {
    const state = {
      auth: {
        activeUser: undefined,
        isAuthenticated: false,
        refreshError: undefined,
        servers: {
          srv: {
            users: {
              ada: {
                parsedToken: {
                  username: 'ada',
                  name: 'Ada',
                  server: 'http://api.test',
                  exp: 1_700_000_000,
                  globalRoles: [],
                  resourceRoles: [],
                  hasLocalProfile: true,
                },
                expiresAt: 1_700_000_000,
                signInRequired: true,
              },
            },
          },
        },
      },
      projects: {servers: {}},
    };
    vi.mocked(useAppSelector).mockImplementation(
      (selector: (s: unknown) => unknown) => selector(state)
    );

    render(
      <TestWrapper>
        <ClusterCard
          serverId="srv"
          listing_name="Test Server"
          listing_description="Desc"
          conductor_url="http://api.test"
        />
      </TestWrapper>
    );

    expect(screen.getByText(/Your session has expired/i)).toBeInTheDocument();
    const actionsButton = screen.getByLabelText('user actions');
    await userEvent.click(actionsButton);
    expect(screen.getByText('Log Out')).toBeInTheDocument();
    expect(screen.getByText('Activate User')).toBeInTheDocument();
  });
});
