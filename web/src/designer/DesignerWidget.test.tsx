// SPDX-License-Identifier: Apache-2.0
/**
 * @file {@link DesignerWidget} wiring of the editing context across refetches,
 * plus local-draft restore.
 */

import 'fake-indexeddb/auto';
import {migrateNotebook} from '@faims3/data-model';
import {fireEvent, render, screen, waitFor} from '@testing-library/react';
import {ReactNode} from 'react';
import {useStore} from 'react-redux';
import {afterEach, describe, expect, it, vi} from 'vitest';
import {DesignerWidget} from './DesignerWidget';
import {downloadFile} from '@/lib/utils';
import {
  discardDraft,
  getDraft,
  setDraft,
  type DesignerDraftKey,
} from './integration/draftStorage';
import {createDesignerTheme} from './theme';
import {THEME} from '../lib/theme';
import type {
  AppState,
  Notebook,
  NotebookUISpec,
  NotebookWithHistory,
} from './state/initial';
import {sampleNotebook} from './test-notebook';

const seen = vi.hoisted(() => ({
  contextIds: [] as Set<string>[],
  storeIds: [] as string[][],
  labels: [] as string[][],
}));

const realGetDraft = vi.hoisted(() => ({
  current: null as
    | ((
        key: import('./integration/draftStorage').DesignerDraftKey
      ) => Promise<
        import('./integration/draftStorage').DesignerDraftRecord | undefined
      >)
    | null,
}));

vi.mock('@/lib/utils', async importOriginal => {
  const actual = await importOriginal<typeof import('@/lib/utils')>();
  return {
    ...actual,
    downloadFile: vi.fn().mockResolvedValue(undefined),
  };
});

vi.mock('./integration/draftStorage', async () => {
  const actual = await vi.importActual<
    typeof import('./integration/draftStorage')
  >('./integration/draftStorage');
  realGetDraft.current = actual.getDraft;
  return {
    ...actual,
    getDraft: vi.fn(
      (key: import('./integration/draftStorage').DesignerDraftKey) =>
        actual.getDraft(key)
    ),
  };
});

vi.mock('./state/editing-context', () => ({
  DesignerEditingProvider: ({
    value,
    children,
  }: {
    value: {originalFieldIdentifiers: Set<string>};
    children: ReactNode;
  }) => {
    seen.contextIds.push(value.originalFieldIdentifiers);
    return <>{children}</>;
  },
}));

vi.mock('./components/notebook-editor', () => ({
  NotebookEditor: () => {
    const state = useStore<AppState>().getState();
    seen.storeIds.push(
      Object.values(state.notebook.uiSpec.present.fields).map(
        field => field.designerIdentifier as string
      )
    );
    seen.labels.push(
      Object.values(state.notebook.uiSpec.present.fields).map(field =>
        String(field['component-parameters']?.label ?? '')
      )
    );
    return null;
  },
}));

vi.mock('./components/info-panel', () => ({InfoPanel: () => null}));
vi.mock('./components/design-panel', () => ({DesignPanel: () => null}));

/** Fresh copy without designer identifiers, as a refetch delivers it. */
const fetchNotebook = (): NotebookWithHistory => {
  const {migrated} = migrateNotebook(structuredClone(sampleNotebook));
  return {
    metadata: migrated.metadata,
    uiSpec: {
      present: migrated.uiSpec as NotebookUISpec,
      past: [],
      future: [],
    },
    planTemplates: [],
    plans: [],
  } as NotebookWithHistory;
};

const identity: DesignerDraftKey = {
  userId: 'user-1',
  resourceKind: 'projects',
  resourceId: 'proj-1',
};

const publishedHash = 'a'.repeat(64);

describe('DesignerWidget', () => {
  afterEach(async () => {
    seen.contextIds.length = 0;
    seen.storeIds.length = 0;
    seen.labels.length = 0;
    localStorage.clear();
    sessionStorage.clear();
    vi.mocked(downloadFile).mockClear();
    vi.mocked(getDraft).mockReset();
    vi.mocked(getDraft).mockImplementation(key => realGetDraft.current!(key));
    await discardDraft(identity);
  });

  it('keeps originalFieldIdentifiers in step with the store after a same-notebook refetch', async () => {
    const {rerender} = render(
      <DesignerWidget
        notebook={fetchNotebook()}
        existingRecordCount={3}
        onClose={() => {}}
        loadingDuration={0}
      />
    );
    await waitFor(() => expect(seen.storeIds.length).toBeGreaterThan(0));

    rerender(
      <DesignerWidget
        notebook={fetchNotebook()}
        existingRecordCount={3}
        onClose={() => {}}
        loadingDuration={0}
      />
    );

    const storeIds = seen.storeIds.at(-1)!;
    expect(storeIds.length).toBeGreaterThan(0);
    expect(new Set(storeIds).size).toBe(storeIds.length);
    expect(seen.contextIds.at(-1)).toEqual(new Set(storeIds));
  });

  it('shows a Feedback control on the designer app bar when given a token', async () => {
    render(
      <DesignerWidget
        notebook={fetchNotebook()}
        onClose={() => {}}
        loadingDuration={0}
        feedbackToken="test-token"
      />
    );
    const button = await screen.findByTestId('web-designer-feedback-button');
    expect(button.textContent).toContain('Feedback');
    expect(button.querySelector('svg')).toBeTruthy();
  });

  it('restores a local draft instead of the server notebook', async () => {
    const draft = structuredClone(sampleNotebook) as Notebook;
    draft.uiSpec.fields['New-Text-Field']['component-parameters'].label =
      'DRAFT-ONLY-LABEL';
    await setDraft(identity, {
      draft,
      published: structuredClone(sampleNotebook) as Notebook,
      publishedHash,
    });

    render(
      <DesignerWidget
        notebook={fetchNotebook()}
        existingRecordCount={0}
        onClose={() => {}}
        loadingDuration={0}
        userId={identity.userId}
        resourceKind={identity.resourceKind}
        resourceId={identity.resourceId}
      />
    );

    await waitFor(() => expect(seen.labels.length).toBeGreaterThan(0));
    expect(seen.labels.at(-1)).toContain('DRAFT-ONLY-LABEL');
  });

  it('does not restore a draft for a different resource id', async () => {
    const draft = structuredClone(sampleNotebook) as Notebook;
    draft.uiSpec.fields['New-Text-Field']['component-parameters'].label =
      'DRAFT-ONLY-LABEL';
    await setDraft(identity, {
      draft,
      published: structuredClone(sampleNotebook) as Notebook,
      publishedHash,
    });

    render(
      <DesignerWidget
        notebook={fetchNotebook()}
        existingRecordCount={0}
        onClose={() => {}}
        loadingDuration={0}
        userId={identity.userId}
        resourceKind={identity.resourceKind}
        resourceId="proj-other"
      />
    );

    await waitFor(() => expect(seen.labels.length).toBeGreaterThan(0));
    expect(seen.labels.at(-1)).not.toContain('DRAFT-ONLY-LABEL');
    expect(seen.labels.at(-1)).toContain('Location Description');
  });

  it('does not restore a draft for a different signed-in user', async () => {
    const draft = structuredClone(sampleNotebook) as Notebook;
    draft.uiSpec.fields['New-Text-Field']['component-parameters'].label =
      'DRAFT-ONLY-LABEL';
    await setDraft(identity, {
      draft,
      published: structuredClone(sampleNotebook) as Notebook,
      publishedHash,
    });

    render(
      <DesignerWidget
        notebook={fetchNotebook()}
        existingRecordCount={0}
        onClose={() => {}}
        loadingDuration={0}
        userId="user-2"
        resourceKind={identity.resourceKind}
        resourceId={identity.resourceId}
      />
    );

    await waitFor(() => expect(seen.labels.length).toBeGreaterThan(0));
    expect(seen.labels.at(-1)).not.toContain('DRAFT-ONLY-LABEL');
    expect(seen.labels.at(-1)).toContain('Location Description');
  });

  it('centers the lookup spinner in the designer theme primary color', () => {
    vi.mocked(getDraft).mockReturnValue(new Promise(() => {}));
    render(
      <DesignerWidget
        onClose={() => {}}
        userId={identity.userId}
        resourceKind={identity.resourceKind}
        resourceId={identity.resourceId}
      />
    );

    const spinner = screen.getByRole('progressbar', {
      name: 'Loading local draft',
    });
    const theme = createDesignerTheme(THEME);
    expect(window.getComputedStyle(spinner).color).toBe(
      hexToRgb(theme.palette.primary.main)
    );
    const shell = window.getComputedStyle(spinner.parentElement!);
    expect(shell.display).toBe('flex');
    expect(shell.alignItems).toBe('center');
    expect(shell.justifyContent).toBe('center');
    expect(shell.height).toBe('100%');
    expect(shell.width).toBe('100%');
  });

  it('offers a one-time download when the draft read fails, then keeps the editor open', async () => {
    const edited = structuredClone(sampleNotebook);
    edited.uiSpec.fields['New-Text-Field']['component-parameters'].label =
      'Kept draft';
    await setDraft(identity, {
      draft: edited,
      published: structuredClone(sampleNotebook),
      publishedHash,
    });
    vi.mocked(getDraft).mockRejectedValue(new Error('idb down'));
    const onClose = vi.fn();
    const props = {
      notebook: fetchNotebook(),
      onClose,
      loadingDuration: 0,
      animationDuration: 0,
      userId: identity.userId,
      resourceKind: identity.resourceKind,
      resourceId: identity.resourceId,
    };
    const {unmount} = render(<DesignerWidget {...props} />);

    expect(
      await screen.findByRole('heading', {
        name: 'Could not read the local draft',
      })
    ).toBeTruthy();
    expect(screen.queryByText(/Close and reopen the designer/i)).toBeNull();
    fireEvent.click(
      screen.getByTestId('web-designer-draft-unreadable-download')
    );
    expect(downloadFile).toHaveBeenCalledTimes(1);
    const filename = vi.mocked(downloadFile).mock.calls[0][1];
    expect(filename).toMatch(/draft-backup\.json$/);

    fireEvent.click(
      screen.getByTestId('web-designer-draft-unreadable-continue')
    );
    await waitFor(() =>
      expect(
        screen.queryByRole('heading', {name: 'Could not read the local draft'})
      ).toBeNull()
    );
    expect(onClose).not.toHaveBeenCalled();

    unmount();
    render(<DesignerWidget {...props} />);
    await screen.findByTestId('web-designer-shell');
    expect(
      screen.queryByRole('heading', {name: 'Could not read the local draft'})
    ).toBeNull();
  });
});

function hexToRgb(hex: string): string {
  const value = hex.replace('#', '');
  const r = parseInt(value.slice(0, 2), 16);
  const g = parseInt(value.slice(2, 4), 16);
  const b = parseInt(value.slice(4, 6), 16);
  return `rgb(${r}, ${g}, ${b})`;
}
