// SPDX-License-Identifier: Apache-2.0

/*
 * Filename: notebook.test.tsx
 * Description:
 *   TODO
 */

import {TestWrapper} from '../testUtils';
import {cleanup, render, screen, waitFor} from '@testing-library/react';
import Notebook from './notebook';
import {expect, vi, afterEach, beforeEach, it, describe} from 'vitest';
import * as ROUTES from '../../constants/routes';
import type {ReactNode} from 'react';

const {navigate, routeParams, testState} = vi.hoisted(() => ({
  navigate: vi.fn(),
  routeParams: {
    current: {projectId: 'test-project', serverId: 'test-server'},
  },
  testState: {
    currentProject: {
      created: 'Unknown',
      description: 'No description',
      isActivated: true,
      last_updated: 'Unknown',
      listing_id: 'default',
      name: 'Test Name',
      project_id: 'test-project',
      status: 'published',
      metadata: {name: 'Test Name'},
    },
    activationBlocked: false,
  },
}));

vi.mock('../../context/slices/projectSlice', async () => ({
  ...(await vi.importActual<object>('../../context/slices/projectSlice')),
  selectProjectByIdentity: vi.fn(() => testState.currentProject),
}));

vi.mock('../../context/slices/helpers/notebookDefinition', () => ({
  isNotebookActivationBlocked: vi.fn(() => testState.activationBlocked),
}));

vi.mock('../components/notebook/refreshDetails', () => ({
  default: () => <div data-testid="refresh-details" />,
}));

vi.mock('../components/notebook/settings/quickShare', () => ({
  default: () => <div data-testid="quick-share" />,
}));

vi.mock('../components/notebook/notebookView', () => ({
  NotebookView: ({project}: {project: {name: string}}) => (
    <div data-testid="notebook-view">{project.name}</div>
  ),
}));

vi.mock('../components/ui/BackButton', () => ({
  default: ({link}: {link: string}) => <a href={link}>Back</a>,
}));

vi.mock('../components/maps/NotebookContextualLayers', () => ({
  NotebookContextualLayers: ({children}: {children: ReactNode}) => (
    <>{children}</>
  ),
}));

beforeEach(() => {
  navigate.mockReset();
  routeParams.current = {projectId: 'test-project', serverId: 'test-server'};
  testState.currentProject = {
    created: 'Unknown',
    description: 'No description',
    isActivated: true,
    last_updated: 'Unknown',
    listing_id: 'default',
    name: 'Test Name',
    project_id: 'test-project',
    status: 'published',
    metadata: {name: 'Test Name'},
  };
  testState.activationBlocked = false;

  if (!window.matchMedia) {
    window.matchMedia = (query: string) =>
      ({
        matches: false,
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      }) as MediaQueryList;
  }
});

afterEach(() => {
  cleanup();
});

vi.mock('react-router-dom', async () => {
  const actual = (await vi.importActual('react-router-dom')) satisfies object;
  return {
    ...actual,
    useParams: () => routeParams.current,
    useNavigate: () => navigate,
  };
});

describe('Notebook page', () => {
  it('shows the notebook title and content for an activated notebook', () => {
    render(
      <TestWrapper>
        <Notebook />
      </TestWrapper>
    );

    expect(screen.getAllByText('Test Name')).toHaveLength(2);
    expect(screen.getByTestId('notebook-view').textContent).toBe('Test Name');
    expect(navigate).not.toHaveBeenCalled();
  });

  it('redirects to notebook list when notebook is not activated', async () => {
    testState.currentProject = {
      ...testState.currentProject,
      isActivated: false,
    };

    render(
      <TestWrapper>
        <Notebook />
      </TestWrapper>
    );

    await waitFor(() => {
      expect(navigate).toHaveBeenCalledWith(ROUTES.NOTEBOOK_LIST_ROUTE, {
        replace: true,
      });
    });
  });
});
