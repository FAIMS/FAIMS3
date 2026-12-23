// SPDX-License-Identifier: Apache-2.0
import type {UiSpecModel} from '@faims3/data-model';
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {act, fireEvent, render, screen} from '@testing-library/react';
import {describe, expect, it, vi} from 'vitest';
import {
  BackgroundTaskProvider,
  BackgroundTaskStore,
} from '../../backgroundTasks';
import {EditableFormManager} from './EditableFormManager';

// jsdom has no ResizeObserver, which the tabbed layout measures with
vi.stubGlobal(
  'ResizeObserver',
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
);

const textField = (name: string) => ({
  'component-namespace': 'faims-custom',
  'component-name': 'FAIMSTextField',
  'type-returned': 'faims-core::String',
  exportName: name,
  'component-parameters': {label: name, name, required: false, helperText: ''},
  validationSchema: [['yup.string']],
  initialValue: '',
  meta: {
    annotation: {include: false, label: 'annotation'},
    uncertainty: {include: false, label: 'uncertainty'},
  },
  condition: null,
  persistent: true,
});

const uiSpec = {
  fields: {
    first: textField('first'),
    second: textField('second'),
    children: {
      ...textField('children'),
      'component-name': 'RelatedRecordSelector',
      'component-parameters': {
        label: 'children',
        name: 'children',
        related_type: 'FORM',
        relation_type: 'faims-core::Child',
        multiple: true,
      },
    },
  },
  views: {
    'FORM-1': {label: 'Section one', fields: ['first']},
    'FORM-2': {label: 'Section two', fields: ['second']},
  },
  viewsets: {
    FORM: {label: 'Form', views: ['FORM-1', 'FORM-2'], hridField: 'first'},
  },
  visible_types: ['FORM'],
} as unknown as UiSpecModel;

/** Renders a real form for rec-1, sharing its task store with the test. */
function renderForm(navigationContext: object = {mode: 'root'}) {
  const hydrated = {
    hrid: 'REC-1',
    record: {_id: 'rec-1', formId: 'FORM', type: 'FORM'},
    revision: {
      _id: 'rev-1',
      deleted: false,
      parents: ['rev-0'],
      relationship: {parent: []},
    },
  };
  const updateRevision = vi.fn(async (_args: {update: any}) => undefined);
  const leaveForm = vi.fn();
  const createRelatedRecord = vi.fn(async () => ({
    record: {_id: 'child-2'},
    linked: [],
  }));
  const dataEngine = {
    uiSpec,
    form: {
      createRevision: vi.fn(async () => ({_id: 'rev-2'})),
      updateRevision,
      createRelatedRecord,
      getExistingFormData: vi.fn(async () => ({
        revisionId: 'parent-rev-2',
        data: {children: {data: []}},
        context: {
          record: {_id: 'parent-1'},
          revision: {parents: ['parent-rev-1']},
        },
      })),
      stampUpdatedAtIfNewer: vi.fn(async () => undefined),
    },
    hydrated: {getHydratedRecord: vi.fn(async () => hydrated)},
  };
  const store = new BackgroundTaskStore({projectId: 'project-1', mode: 'full'});

  render(
    <QueryClientProvider client={new QueryClient()}>
      <BackgroundTaskProvider projectId="project-1" mode="full" store={store}>
        <EditableFormManager
          recordId="rec-1"
          activeUser="user-1"
          revisionId="rev-1"
          formId="FORM"
          mode="parent"
          existingRecord={hydrated as never}
          initialData={{first: {data: ''}, second: {data: ''}}}
          navigationContext={navigationContext as never}
          config={
            {
              mode: 'full',
              layout: 'tabs',
              platform: 'web',
              mapConfig: () => ({}),
              recordId: 'rec-1',
              projectId: 'project-1',
              decodedToken: {globalRoles: [], resourceRoles: []},
              dataEngine: () => dataEngine,
              attachmentEngine: () => ({
                storeAttachmentFromBlob: async () => ({
                  identifier: {id: 'att-1'},
                  metadata: {filename: 'a.m4a', contentType: 'audio/mp4'},
                }),
              }),
              recordMode: 'parent',
              navigation: {
                toRecord: leaveForm,
                getToRecordLink: () => '/record',
                navigateToLink: leaveForm,
                navigateToRecordList: {label: 'Back', navigate: leaveForm},
                navigateToViewRecord: leaveForm,
              },
              appName: 'test-app',
              user: 'user-1',
            } as never
          }
        />
      </BackgroundTaskProvider>
    </QueryClientProvider>
  );
  return {store, updateRevision, leaveForm, createRelatedRecord};
}

describe('background task writes to a field in another section', () => {
  it.each(['data', 'attachment'])(
    'saves the %s even when nothing else in the form was edited',
    async kind => {
      const {store, updateRevision} = renderForm();
      expect(screen.queryByRole('textbox', {name: /second/})).toBeNull();
      expect(updateRevision).not.toHaveBeenCalled();

      let id = '';
      await act(async () => {
        id = store.registerTask<object, unknown>({
          recordId: 'rec-1',
          formId: 'FORM',
          fieldId: 'second',
          label: 'Task',
          kind: 'finite',
          scope: 'lineage',
          onLeaveScope: 'confirm',
          initialMeta: {},
          run: async ctx => {
            if (kind === 'data') {
              await ctx.field.updateData(() => 'captured', {
                commit: 'immediate',
              });
            } else {
              await ctx.field.storeAttachment({
                blob: new Blob(['audio'], {type: 'audio/mp4'}),
                contentType: 'audio/mp4',
                type: 'file',
                fileFormat: 'm4a',
              });
            }
          },
        });
        await vi.waitFor(() =>
          expect(store.getTaskSnapshot(id)?.status).toBe('completed')
        );
      });

      const saved = updateRevision.mock.lastCall?.[0].update.second;
      if (kind === 'data') {
        expect(saved?.data).toBe('captured');
      } else {
        expect(saved?.attachments[0].attachmentId).toBe('att-1');
      }
    }
  );
});

describe('names of records in background tasks', () => {
  it('follow the HRID field as it is saved, and fall back to the ID', async () => {
    const {store, updateRevision} = renderForm();
    let id = '';
    act(() => {
      id = store.registerTask({
        recordId: 'rec-1',
        formId: 'FORM',
        fieldId: 'second',
        label: 'Task',
        recordLabel: 'rec-1',
        kind: 'continuous',
        scope: 'notebook',
        onLeaveScope: 'confirm',
        initialMeta: {},
        run: () => new Promise<void>(() => undefined),
      });
    });
    const name = () => store.getTaskSnapshot(id)?.recordLabel;
    const type = async (value: string) => {
      const saves = updateRevision.mock.calls.length;
      fireEvent.change(screen.getByRole('textbox'), {
        target: {value},
      });
      await vi.waitFor(
        () => expect(updateRevision.mock.calls.length).toBeGreaterThan(saves),
        {timeout: 3000}
      );
    };

    await act(() => type('Site 42'));
    expect(name()).toBe('Site 42');
    await act(() => type(''));
    expect(name()).toBe('rec-1');
  });
});

describe('finishing a form with a recording in progress', () => {
  const startRecording = (
    store: BackgroundTaskStore,
    save: () => Promise<void>
  ) => {
    let id = '';
    act(() => {
      id = store.registerTask({
        recordId: 'rec-1',
        formId: 'FORM',
        fieldId: 'second',
        label: 'Interview',
        kind: 'continuous',
        scope: 'lineage',
        onLeaveScope: 'confirm',
        initialMeta: {},
        run: ctx =>
          new Promise<void>((resolve, reject) => {
            ctx.onAction(action => {
              if (action === 'stop') save().then(resolve, reject);
            });
          }),
      });
    });
    return id;
  };
  const clickFinish = () =>
    act(async () => {
      fireEvent.click(screen.getAllByRole('button', {name: /finish/i})[0]);
    });

  it('asks first, and leaves only once the recording is saved', async () => {
    const {store, leaveForm} = renderForm();
    const save = vi.fn(async () => undefined);
    const id = startRecording(store, save);

    await clickFinish();
    expect(leaveForm).not.toHaveBeenCalled();
    expect(store.getTaskSnapshot(id)?.status).toBe('running');

    fireEvent.click(screen.getByRole('button', {name: /Stop & save/}));
    await vi.waitFor(() => expect(leaveForm).toHaveBeenCalledTimes(1));
    expect(save).toHaveBeenCalledTimes(1);
    expect(store.getTaskSnapshot(id)?.status).toBe('completed');
  });

  it('stays on the form when the recording cannot be saved', async () => {
    const {store, leaveForm} = renderForm();
    const id = startRecording(store, async () => {
      throw new Error('disk full');
    });

    await clickFinish();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', {name: /Stop & save/}));
    });
    expect(store.getTaskSnapshot(id)?.status).toBe('failed');
    expect(leaveForm).not.toHaveBeenCalled();
  });

  it('does not create another child until the recording is dealt with', async () => {
    const {store, leaveForm, createRelatedRecord, updateRevision} = renderForm({
      mode: 'child',
      lineage: [
        {
          recordId: 'parent-1',
          fieldId: 'children',
          // Out of date: the parent has been revised since
          parentMode: 'new',
          relationType: 'parent',
          explorationType: 'created-new-child',
        },
      ],
    });
    const id = startRecording(store, async () => undefined);
    const clickCreate = async () => {
      const [button] = await screen.findAllByRole('button', {
        name: /create another/i,
      });
      await act(async () => {
        fireEvent.click(button);
      });
    };

    await clickCreate();
    fireEvent.click(screen.getByRole('button', {name: /Stay/}));
    expect(createRelatedRecord).not.toHaveBeenCalled();
    expect(store.getTaskSnapshot(id)?.status).toBe('running');
    await vi.waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    await clickCreate();
    fireEvent.click(screen.getByRole('button', {name: /Stop & save/}));
    await vi.waitFor(() => expect(leaveForm).toHaveBeenCalledTimes(1));
    expect(createRelatedRecord).toHaveBeenCalledTimes(1);
    expect(updateRevision).toHaveBeenCalledWith(
      expect.objectContaining({revisionId: 'parent-rev-2', mode: 'parent'})
    );
  });
});
