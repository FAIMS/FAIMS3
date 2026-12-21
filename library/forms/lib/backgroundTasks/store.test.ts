// SPDX-License-Identifier: Apache-2.0
import {describe, expect, it, vi} from 'vitest';
import {BackgroundTaskStore} from './store';
import type {
  BackgroundTaskConfig,
  BackgroundTaskServices,
  FormSessionHandle,
} from './types';

function createDeferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return {promise, resolve, reject};
}

function createMockServices(
  initialData: Record<string, Record<string, any>> = {}
) {
  const revisions: Record<string, Record<string, any>> = {
    'rev-1': {...(initialData['rec-1'] ?? {})},
  };
  let revCounter = 1;
  let attCounter = 0;

  const createRevision = vi.fn(
    async ({recordId, revisionId}: {recordId: string; revisionId: string}) => {
      revCounter += 1;
      const newId = `rev-${revCounter}`;
      revisions[newId] = structuredClone(revisions[revisionId] ?? {});
      return {_id: newId, record_id: recordId};
    }
  );

  const getExistingFormData = vi.fn(
    async ({recordId, revisionId}: {recordId: string; revisionId?: string}) => {
      const id = revisionId ?? 'rev-1';
      return {
        data: structuredClone(revisions[id] ?? initialData[recordId] ?? {}),
        context: {
          record: {
            _id: recordId,
            heads: [id],
            type: 'Survey',
          },
          revision: {_id: id},
        },
      };
    }
  );

  const updateRevision = vi.fn(
    async ({
      revisionId,
      update,
    }: {
      revisionId: string;
      recordId: string;
      update: Record<string, any>;
      mode: string;
      updatedBy: string;
      bumpRevisionUpdatedAt?: boolean;
      bumpRecordUpdatedAt?: boolean;
    }) => {
      revisions[revisionId] = structuredClone(update);
    }
  );

  const storeAttachmentFromBlob = vi.fn(async () => {
    attCounter += 1;
    const id = `att-${attCounter}`;
    return {
      identifier: {id},
      metadata: {
        filename: `${id}.m4a`,
        contentType: 'audio/mp4',
      },
    };
  });

  const services: BackgroundTaskServices = {
    dataEngine: () =>
      ({
        form: {
          createRevision,
          getCurrentRevisionId: vi.fn(async () => 'rev-1'),
          getExistingFormData,
          updateRevision,
        },
      }) as never,
    attachmentEngine: () =>
      ({
        storeAttachmentFromBlob,
        storeAttachmentFromBase64: vi.fn(),
      }) as never,
    platform: 'web',
    user: 'tester',
  };

  return {
    services,
    revisions,
    mocks: {
      createRevision,
      getExistingFormData,
      updateRevision,
      storeAttachmentFromBlob,
    },
  };
}

function createMockSession(
  recordId: string,
  initial: Record<string, {data?: unknown; attachments?: any[]}> = {}
) {
  const entries: Record<string, {data?: unknown; attachments?: any[]}> =
    structuredClone(initial);
  const flushSave = vi.fn(async () => undefined);
  const handleAddAttachment = vi.fn(async () => 'att-attached-1');

  const session: FormSessionHandle = {
    projectId: 'proj-1',
    recordId,
    formId: 'Survey',
    mode: 'parent',
    activeUser: 'tester',
    getWorkingRevisionId: () => 'rev-1',
    hasCreatedWorkingRevision: () => false,
    ensureWorkingRevision: async () => 'rev-1',
    getFieldEntry: fieldId => entries[fieldId],
    updateFieldData: (fieldId, updater) => {
      const prev = entries[fieldId] ?? {};
      entries[fieldId] = {
        ...prev,
        data: updater(prev.data),
      };
    },
    addAttachment: async params => {
      const id = await handleAddAttachment(params);
      const prev = entries[params.fieldId] ?? {};
      entries[params.fieldId] = {
        ...prev,
        attachments: [
          {
            attachmentId: id,
            filename: `${id}.${params.fileFormat}`,
            fileType: params.contentType,
          },
          ...(prev.attachments ?? []),
        ],
      };
      return id;
    },
    flushSave,
  };

  return {session, entries, flushSave, handleAddAttachment};
}

const getTask = (store: BackgroundTaskStore, id: string) =>
  store.getTaskSnapshot(id);

describe('BackgroundTaskStore', () => {
  it('routes attached writes through FormSessionHandle and detached writes through a single leased revision', async () => {
    const {services, revisions, mocks} = createMockServices({
      'rec-1': {
        siblingField: {data: 'keep-me'},
        track: {data: ['seed']},
      },
    });
    const store = new BackgroundTaskStore({
      projectId: 'proj-1',
      mode: 'full',
      services,
    });

    const {session, entries, flushSave} = createMockSession('rec-1', {
      siblingField: {data: 'keep-me'},
      track: {data: ['seed']},
    });
    const unregister = store.registerFormSession(session);

    const attachedDone = createDeferred();
    const detachedStep = createDeferred();
    const finishTask = createDeferred();

    store.registerTask<Record<string, never>, string[]>({
      recordId: 'rec-1',
      formId: 'Survey',
      fieldId: 'track',
      label: 'GPS Track',
      kind: 'continuous',
      scope: 'lineage',
      onLeaveScope: 'confirm',
      initialMeta: {},
      run: async ctx => {
        // Tick 1: attached
        await ctx.field.updateData(prev => [...(prev ?? []), 'pt-1'], {
          commit: 'immediate',
        });
        attachedDone.resolve();

        await detachedStep.promise;

        // Tick 2 & 3: detached (should create ONE working revision and reuse it!)
        await ctx.field.updateData(prev => [...(prev ?? []), 'pt-2'], {
          commit: 'immediate',
        });
        await ctx.field.updateData(prev => [...(prev ?? []), 'pt-3'], {
          commit: 'immediate',
        });
        await finishTask.promise;
      },
    });

    await attachedDone.promise;
    expect(entries.track.data).toEqual(['seed', 'pt-1']);
    expect(flushSave).toHaveBeenCalledTimes(1);
    expect(mocks.updateRevision).not.toHaveBeenCalled();

    // Unmount parent form (user navigated to child form)
    unregister();
    detachedStep.resolve();

    await vi.waitFor(() => {
      expect(mocks.updateRevision).toHaveBeenCalledTimes(2);
    });

    // Only ONE new revision created across two detached interval writes
    expect(mocks.createRevision).toHaveBeenCalledTimes(1);
    expect(mocks.updateRevision).toHaveBeenLastCalledWith(
      expect.objectContaining({
        revisionId: 'rev-2',
        recordId: 'rec-1',
        bumpRevisionUpdatedAt: true,
        bumpRecordUpdatedAt: true,
      })
    );
    // Sibling field preserved and track updated cleanly
    expect(revisions['rev-2'].siblingField.data).toBe('keep-me');
    expect(revisions['rev-2'].track.data).toEqual(['seed', 'pt-2', 'pt-3']);

    // Re-attach hands off the leased working revision so EditableFormManager adopts it
    const lease = await store.prepareForAttach('rec-1');
    expect(lease?.revisionId).toBe('rev-2');
    expect(lease?.hasCreatedWorkingRevision).toBe(true);

    finishTask.resolve();
    store.disposeAll();
  });

  it('persists detached attachments onto the leased revision and merges field data', async () => {
    const {services, revisions, mocks} = createMockServices({
      'rec-1': {
        notes: {data: 'Interview with elder'},
        audio: {data: ['att-existing'], attachments: []},
      },
    });
    const store = new BackgroundTaskStore({
      projectId: 'proj-1',
      mode: 'full',
      services,
    });

    const {session} = createMockSession('rec-1');
    const unregister = store.registerFormSession(session);
    unregister();

    const taskDone = createDeferred();
    store.registerTask<Record<string, never>, string[]>({
      recordId: 'rec-1',
      formId: 'Survey',
      fieldId: 'audio',
      label: 'Interview Audio',
      kind: 'continuous',
      scope: 'lineage',
      onLeaveScope: 'confirm',
      initialMeta: {},
      run: async ctx => {
        const id = await ctx.field.storeAttachment({
          blob: new Blob(['audio-bytes'], {type: 'audio/mp4'}),
          contentType: 'audio/mp4',
          type: 'file',
          fileFormat: 'm4a',
          updateData: (prev, newId) => [...(prev ?? []), newId],
        });
        expect(id).toBe('att-1');
        taskDone.resolve();
      },
    });

    await taskDone.promise;
    expect(mocks.storeAttachmentFromBlob).toHaveBeenCalledTimes(1);
    expect(mocks.createRevision).toHaveBeenCalledTimes(1);
    expect(revisions['rev-2'].notes.data).toBe('Interview with elder');
    expect(revisions['rev-2'].audio.data).toEqual(['att-existing', 'att-1']);
    expect(revisions['rev-2'].audio.attachments).toHaveLength(1);
    expect(revisions['rev-2'].audio.attachments[0].attachmentId).toBe('att-1');
  });

  it('enforces exclusiveKey with reject and replace conflict policies', async () => {
    const store = new BackgroundTaskStore({
      projectId: 'proj-1',
      mode: 'preview',
    });
    const firstDone = createDeferred();

    const makeConfig = (
      fieldId: string,
      conflictPolicy: 'reject' | 'replace',
      gate: ReturnType<typeof createDeferred>
    ): BackgroundTaskConfig<Record<string, never>> => ({
      recordId: 'rec-1',
      formId: 'Survey',
      fieldId,
      label: `Audio ${fieldId}`,
      kind: 'continuous',
      scope: 'lineage',
      onLeaveScope: 'confirm',
      exclusiveKey: 'microphone',
      conflictPolicy,
      initialMeta: {},
      run: async ctx => {
        await Promise.race([
          gate.promise,
          new Promise<void>(r =>
            ctx.signal.addEventListener('abort', () => r(), {once: true})
          ),
        ]);
      },
    });

    const id1 = store.registerTask(makeConfig('audio-1', 'reject', firstDone));
    expect(store.getExclusiveLockOwner('microphone')?.id).toBe(id1);

    expect(() =>
      store.registerTask(makeConfig('audio-2', 'reject', createDeferred()))
    ).toThrow(/Audio audio-1/);

    const secondDone = createDeferred();
    const id2 = store.registerTask(
      makeConfig('audio-2', 'replace', secondDone)
    );
    expect(getTask(store, id1)?.status).toBe('cancelled');
    expect(store.getExclusiveLockOwner('microphone')?.id).toBe(id2);

    secondDone.resolve();
    await vi.waitFor(() => {
      expect(getTask(store, id2)?.status).toBe('completed');
    });
    expect(store.getExclusiveLockOwner('microphone')).toBeUndefined();
  });

  it('evaluates scope boundaries accurately for field, record, lineage, and notebook scopes', () => {
    const store = new BackgroundTaskStore({
      projectId: 'proj-1',
      mode: 'preview',
    });
    const never = () => new Promise<void>(() => undefined);

    const lineageId = store.registerTask({
      recordId: 'parent-1',
      formId: 'Site',
      fieldId: 'audio',
      label: 'Interview Audio',
      kind: 'continuous',
      scope: 'lineage',
      onLeaveScope: 'confirm',
      allowPromoteToNotebook: true,
      initialMeta: {},
      run: never,
    });

    const recordTaskId = store.registerTask({
      recordId: 'parent-1',
      formId: 'Site',
      fieldId: 'upload',
      label: 'Photo Upload',
      kind: 'finite',
      scope: 'record',
      onLeaveScope: 'flush',
      initialMeta: {},
      run: never,
    });

    // Navigating to a child form keeps lineage task alive, flushes record-scoped task
    const toChild = store.evaluateScopeBoundary({
      leavingRecordId: 'parent-1',
      nextRecordId: 'child-1',
      nextLineageRecordIds: ['parent-1', 'child-1'],
    });
    expect(toChild.confirmTasks).toHaveLength(0);
    expect(toChild.flushTasks.map(t => t.id)).toEqual([recordTaskId]);

    // Navigating back to parent also keeps lineage task alive
    const toParent = store.evaluateScopeBoundary({
      leavingRecordId: 'child-1',
      nextRecordId: 'parent-1',
      nextLineageRecordIds: ['parent-1'],
    });
    expect(toParent.confirmTasks).toHaveLength(0);

    // Leaving record tree completely prompts for the lineage task
    const leave = store.evaluateScopeBoundary({
      leavingRecordId: 'parent-1',
      nextRecordId: undefined,
      nextLineageRecordIds: [],
    });
    expect(leave.confirmTasks.map(t => t.id)).toEqual([lineageId]);
    expect(leave.flushTasks.map(t => t.id)).toEqual([recordTaskId]);

    // Promoting to notebook allows leaving the record without prompting
    store.promoteTaskScope(lineageId, 'notebook');
    const leaveAfterPromote = store.evaluateScopeBoundary({
      leavingRecordId: 'parent-1',
      nextRecordId: undefined,
      nextLineageRecordIds: [],
    });
    expect(leaveAfterPromote.confirmTasks).toHaveLength(0);

    // Leaving the notebook still prompts for notebook-scoped tasks
    const leaveNotebook = store.evaluateScopeBoundary({
      leavingRecordId: 'parent-1',
      leavingNotebook: true,
    });
    expect(leaveNotebook.confirmTasks.map(t => t.id)).toEqual([lineageId]);

    store.disposeAll();
  });

  it('delivers app:background events and supports graceful stopTask + retryTask', async () => {
    const store = new BackgroundTaskStore({
      projectId: 'proj-1',
      mode: 'preview',
    });
    const bgHandler = vi.fn();
    let attempts = 0;

    const id = store.registerTask({
      recordId: 'rec-1',
      formId: 'Survey',
      fieldId: 'gps',
      label: 'GPS Track',
      kind: 'continuous',
      scope: 'lineage',
      onLeaveScope: 'confirm',
      initialMeta: {},
      run: async ctx => {
        attempts += 1;
        if (attempts === 1) {
          throw new Error('Transient GPS error');
        }
        ctx.onAppEvent('app:background', bgHandler);
        await new Promise<void>(resolve => {
          ctx.onAction(action => {
            if (action === 'stop') resolve();
          });
        });
      },
    });

    await vi.waitFor(() => {
      expect(getTask(store, id)?.status).toBe('failed');
    });
    expect(getTask(store, id)?.error).toBe('Transient GPS error');

    await store.retryTask(id);
    expect(getTask(store, id)?.status).toBe('running');

    store.emitAppEvent('app:background');
    expect(bgHandler).toHaveBeenCalledTimes(1);

    await store.stopTask(id);
    expect(getTask(store, id)?.status).toBe('completed');
  });
});
