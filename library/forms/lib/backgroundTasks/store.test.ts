// SPDX-License-Identifier: Apache-2.0
import {describe, expect, it, vi} from 'vitest';
import {BackgroundTaskStore, FINISHED_TASK_LINGER_MS} from './store';
import type {
  BackgroundTaskConfig,
  BackgroundTaskServices,
  FormSessionHandle,
  TaskRunContext,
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
  let heads = ['rev-1'];
  let attCounter = 0;
  const hrids: Record<string, string> = {};

  const createRevision = vi.fn(
    async ({recordId, revisionId}: {recordId: string; revisionId: string}) => {
      revCounter += 1;
      const newId = `rev-${revCounter}`;
      revisions[newId] = structuredClone(revisions[revisionId] ?? {});
      heads = [...heads.filter(id => id !== revisionId), newId];
      return {_id: newId, record_id: recordId};
    }
  );

  const getExistingFormData = vi.fn(
    async ({recordId, revisionId}: {recordId: string; revisionId?: string}) => {
      const id = revisionId ?? 'rev-1';
      return {
        data: structuredClone(revisions[id] ?? initialData[recordId] ?? {}),
        context: {
          hrid: hrids[recordId] ?? recordId,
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
          getCurrentRevisionId: vi.fn(async () => heads[0]),
          getExistingFormData,
          updateRevision,
        },
        hydrated: {getHeads: async () => heads},
      }) as never,
    attachmentEngine: () =>
      ({
        storeAttachmentFromBlob,
        storeAttachmentFromBase64: vi.fn(),
      }) as never,
    user: 'tester',
  };

  return {
    services,
    revisions,
    hrids,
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
  const handleAddAttachment = vi.fn<FormSessionHandle['addAttachment']>(
    async () => 'att-attached-1'
  );

  const session: FormSessionHandle = {
    recordId,
    mode: 'parent',
    activeUser: 'tester',
    getWorkingRevisionId: () => 'rev-1',
    hasCreatedWorkingRevision: () => false,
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
      scope: 'lineage',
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

  it('moves detached writes onto the new head when the record is revised elsewhere', async () => {
    const {services, revisions, mocks} = createMockServices({
      'rec-1': {track: {data: []}},
    });
    const store = new BackgroundTaskStore({
      services,
    });
    store.registerFormSession(createMockSession('rec-1').session)();

    const firstSaved = createDeferred();
    const revisedElsewhere = createDeferred();
    const secondSaved = createDeferred();
    const finish = createDeferred();
    store.registerTask<Record<string, never>, string[]>({
      recordId: 'rec-1',
      formId: 'Survey',
      fieldId: 'track',
      label: 'GPS Track',
      scope: 'notebook',
      initialMeta: {},
      run: async ctx => {
        await ctx.field.updateData(() => ['pt-1']);
        firstSaved.resolve();
        await revisedElsewhere.promise;
        await ctx.field.updateData(prev => [...(prev ?? []), 'pt-2']);
        secondSaved.resolve();
        await finish.promise;
      },
    });
    await firstSaved.promise;

    // The notebook view links a child to this record, as a new head
    const linked = await mocks.createRevision({
      recordId: 'rec-1',
      revisionId: 'rev-2',
    });
    revisions[linked._id].children = {data: ['child-1']};
    revisedElsewhere.resolve();
    await secondSaved.promise;

    const lease = await store.prepareForAttach('rec-1');
    expect(lease?.revisionId).toBe('rev-4');
    expect(revisions['rev-4'].track.data).toEqual(['pt-1', 'pt-2']);
    expect(revisions['rev-4'].children.data).toEqual(['child-1']);

    // A form opened after another such revision must not adopt the old one
    await mocks.createRevision({recordId: 'rec-1', revisionId: 'rev-4'});
    expect(await store.prepareForAttach('rec-1')).toBeUndefined();

    finish.resolve();
    await store.disposeAll();
  });

  it('persists detached attachments onto the leased revision and merges field data', async () => {
    const {services, revisions, mocks} = createMockServices({
      'rec-1': {
        notes: {data: 'Interview with elder'},
        audio: {data: ['att-existing'], attachments: []},
      },
    });
    const store = new BackgroundTaskStore({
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
      scope: 'lineage',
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

  it('lets only one active task hold an exclusiveKey', async () => {
    const store = new BackgroundTaskStore();
    const register = (fieldId: string, run: () => Promise<void>) =>
      store.registerTask({
        recordId: 'rec-1',
        formId: 'Survey',
        fieldId,
        label: `Audio ${fieldId}`,
        scope: 'lineage',
        exclusiveKey: 'microphone',
        initialMeta: {},
        run,
      });
    const firstDone = createDeferred();
    const first = register('audio-1', () => firstDone.promise);
    expect(() => register('audio-2', async () => {})).toThrow(/Audio audio-1/);

    firstDone.resolve();
    await vi.waitFor(() =>
      expect(getTask(store, first)?.status).toBe('completed')
    );
    const second = register('audio-2', () => new Promise(() => {}));
    await store.cancelTask(second);
    expect(() => register('audio-1', async () => {})).not.toThrow();
  });

  it('finds the tasks that cannot follow the user, for each scope', async () => {
    const store = new BackgroundTaskStore();
    const register = (scope: 'lineage' | 'notebook') =>
      store.registerTask({
        recordId: 'parent-1',
        formId: 'Site',
        fieldId: scope,
        label: scope,
        scope,
        initialMeta: {},
        run: () => new Promise<void>(() => undefined),
      });
    const lineage = register('lineage');
    const notebook = register('notebook');
    const crossed = (
      ...args: Parameters<BackgroundTaskStore['findCrossedTasks']>
    ) => store.findCrossedTasks(...args).map(t => t.id);

    // Into a child form, and back
    expect(
      crossed({nextRecordId: 'child-1', nextLineageRecordIds: ['parent-1']})
    ).toEqual([]);
    expect(crossed({nextRecordId: 'parent-1'})).toEqual([]);

    // To an unrelated record, or the record list
    expect(crossed({nextRecordId: 'other-1'})).toEqual([lineage]);
    expect(crossed({nextRecordId: null})).toEqual([lineage]);

    store.keepRunningInNotebook(lineage);
    expect(crossed({nextRecordId: null})).toEqual([]);
    expect(crossed({leavingNotebook: true})).toEqual([lineage, notebook]);

    await store.disposeAll();
  });

  it('rejects stopAndCommitTaskIds when a final save fails', async () => {
    const store = new BackgroundTaskStore();
    const id = store.registerTask({
      recordId: 'rec-1',
      formId: 'Survey',
      fieldId: 'gps',
      label: 'GPS Track',
      scope: 'lineage',
      initialMeta: {},
      run: ctx =>
        new Promise<void>((_resolve, reject) => {
          ctx.onAction(() => reject(new Error('disk full')));
        }),
    });

    await expect(store.stopAndCommitTaskIds([id])).rejects.toThrow('disk full');
    expect(getTask(store, id)?.status).toBe('failed');
    // Already finished, so there is nothing left to stop
    await expect(store.stopAndCommitTaskIds([id])).resolves.toBeUndefined();
  });

  it('prompts for failed tasks with unsaved data only when leaving the notebook', async () => {
    const store = new BackgroundTaskStore();
    let attempts = 0;
    const id = store.registerTask({
      recordId: 'rec-1',
      formId: 'Survey',
      fieldId: 'audio',
      label: 'Audio',
      scope: 'lineage',
      initialMeta: {},
      run: async ctx => {
        attempts += 1;
        ctx.setHasUnsavedData(true);
        if (attempts < 3) throw new Error('disk full');
      },
    });
    await vi.waitFor(() => expect(getTask(store, id)?.status).toBe('failed'));

    const crossing = (leavingNotebook: boolean) =>
      store.findCrossedTasks({leavingNotebook}).map(t => t.id);
    expect(crossing(false)).toEqual([]);
    expect(crossing(true)).toEqual([id]);

    // Second attempt fails too, so the prompt stays
    await expect(store.stopAndCommitTaskIds([id])).rejects.toThrow('disk full');
    expect(crossing(true)).toEqual([id]);

    await store.stopAndCommitTaskIds([id]);
    expect(getTask(store, id)?.status).toBe('completed');
    expect(crossing(true)).toEqual([]);
  });

  it('delivers app:background events and supports graceful stopTask + retryTask', async () => {
    const store = new BackgroundTaskStore();
    const bgHandler = vi.fn();
    let attempts = 0;

    const id = store.registerTask({
      recordId: 'rec-1',
      formId: 'Survey',
      fieldId: 'gps',
      label: 'GPS Track',
      scope: 'lineage',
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

    store.retryTask(id);
    expect(getTask(store, id)?.status).toBe('running');

    store.emitAppEvent('app:background');
    expect(bgHandler).toHaveBeenCalledTimes(1);

    await store.stopTask(id);
    expect(getTask(store, id)?.status).toBe('completed');
  });

  it('retries a failed save on the revision the record was created with', async () => {
    const {services, mocks} = createMockServices({'rec-1': {}});
    const store = new BackgroundTaskStore({
      services,
    });
    const {session} = createMockSession('rec-1');
    const unregister = store.registerFormSession({
      ...session,
      mode: 'new',
      hasCreatedWorkingRevision: () => true,
    });
    const start = createDeferred();
    const taskId = store.registerTask<unknown, string>({
      recordId: 'rec-1',
      formId: 'Survey',
      fieldId: 'track',
      label: 'Track',
      scope: 'lineage',
      initialMeta: {},
      run: async ctx => {
        await start.promise;
        ctx.setHasUnsavedData(true);
        await ctx.field.updateData(() => 'points', {commit: 'immediate'});
      },
    });
    unregister();

    mocks.updateRevision.mockRejectedValueOnce(new Error('disk full'));
    start.resolve();
    await vi.waitFor(() =>
      expect(getTask(store, taskId)?.status).toBe('failed')
    );
    store.retryTask(taskId);
    await vi.waitFor(() =>
      expect(getTask(store, taskId)?.status).toBe('completed')
    );

    expect(mocks.createRevision).not.toHaveBeenCalled();
    expect(mocks.updateRevision).toHaveBeenLastCalledWith(
      expect.objectContaining({revisionId: 'rev-1', mode: 'new'})
    );
    // Nothing is left that could write to it
    expect(await store.getCurrentLease('rec-1')).toBeUndefined();
  });

  it('makes new saves wait for a loading form, even while an earlier save is still running', async () => {
    const {services, revisions, mocks} = createMockServices({
      'rec-1': {track: {data: []}},
    });
    const store = new BackgroundTaskStore({
      services,
    });
    const earlierSave = createDeferred();
    const writeRevision = mocks.updateRevision.getMockImplementation()!;
    mocks.updateRevision.mockImplementationOnce(async (...args) => {
      await earlierSave.promise;
      return writeRevision(...args);
    });

    let addPoint!: (point: string) => Promise<void>;
    store.registerTask<object, string[]>({
      recordId: 'rec-1',
      formId: 'Survey',
      fieldId: 'track',
      label: 'GPS Track',
      scope: 'lineage',
      initialMeta: {},
      run: ctx => {
        addPoint = point =>
          ctx.field.updateData(prev => [...(prev ?? []), point], {
            commit: 'immediate',
          });
        return new Promise(() => undefined);
      },
    });
    await vi.waitFor(() => expect(addPoint).toBeDefined());

    const first = addPoint('before');
    await vi.waitFor(() =>
      expect(mocks.updateRevision).toHaveBeenCalledTimes(1)
    );
    const attaching = store.prepareForAttach('rec-1');
    const second = addPoint('during');
    earlierSave.resolve();
    await first;

    // The form loads the revision that the background save created
    const lease = await attaching;
    expect(lease?.hasCreatedWorkingRevision).toBe(true);
    const loaded = structuredClone(revisions[lease!.revisionId]);
    expect(loaded.track.data).toEqual(['before']);

    // The later save goes through the form, not underneath it
    const {session, entries} = createMockSession('rec-1', loaded);
    store.registerFormSession(session);
    await second;
    expect(entries.track.data).toEqual(['before', 'during']);
    expect(mocks.updateRevision).toHaveBeenCalledTimes(1);
    expect(mocks.createRevision).toHaveBeenCalledTimes(1);
  });

  /** A task that adds a point to its track each time it is asked. */
  function startTrack(store: BackgroundTaskStore) {
    let addPoint!: (point: string) => Promise<void>;
    store.registerTask<object, string[]>({
      recordId: 'rec-1',
      formId: 'Survey',
      fieldId: 'track',
      label: 'GPS Track',
      scope: 'lineage',
      initialMeta: {},
      run: ctx => {
        addPoint = point =>
          ctx.field.updateData(prev => [...(prev ?? []), point], {
            commit: 'immediate',
          });
        return new Promise(() => undefined);
      },
    });
    return {addPoint};
  }

  it('holds back a save that was already queued when a form began to load', async () => {
    const {services, mocks} = createMockServices({
      'rec-1': {track: {data: []}},
    });
    const store = new BackgroundTaskStore({services});
    const {addPoint} = startTrack(store);

    const otherWriter = createDeferred();
    const blocking = store.runExclusiveForRecord(
      'rec-1',
      () => otherWriter.promise
    );
    // Past the first check for a loading form, and waiting for its turn
    const queued = addPoint('queued');
    await Promise.resolve();
    const attaching = store.prepareForAttach('rec-1');
    otherWriter.resolve();
    await Promise.all([blocking, attaching]);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(mocks.updateRevision).not.toHaveBeenCalled();

    const {session, entries} = createMockSession('rec-1');
    store.registerFormSession(session);
    await queued;
    expect(entries.track.data).toEqual(['queued']);
    expect(mocks.updateRevision).not.toHaveBeenCalled();
    await store.disposeAll();
  });

  it('holds back saves however long a form takes, until it opens or is given up on', async () => {
    vi.useFakeTimers();
    try {
      const {services, mocks} = createMockServices({
        'rec-1': {track: {data: []}},
      });
      const store = new BackgroundTaskStore({services});
      const {addPoint} = startTrack(store);
      await store.prepareForAttach('rec-1');
      const saving = addPoint('late');
      await vi.advanceTimersByTimeAsync(60_000);
      expect(mocks.updateRevision).not.toHaveBeenCalled();

      store.cancelPrepareForAttach('rec-1');
      await saving;
      expect(mocks.updateRevision).toHaveBeenCalledTimes(1);
      await store.disposeAll();
    } finally {
      vi.useRealTimers();
    }
  });

  it('fails a save that has nowhere to go, rather than dropping it', async () => {
    const store = new BackgroundTaskStore();
    const {addPoint} = startTrack(store);
    await expect(addPoint('lost')).rejects.toThrow('not open');

    // It can still save through an open form
    const {session, entries} = createMockSession('rec-1');
    store.registerFormSession(session);
    await addPoint('kept');
    expect(entries.track.data).toEqual(['kept']);
    await store.disposeAll();
  });

  it('cancels a task even if its run ends by itself while that is handled', async () => {
    const store = new BackgroundTaskStore();
    const releaseRecorder = createDeferred();
    const id = store.registerTask({
      recordId: 'rec-1',
      formId: 'Survey',
      fieldId: 'audio',
      label: 'Interview',
      scope: 'lineage',
      initialMeta: {},
      run: ctx =>
        new Promise<void>(resolve => {
          ctx.signal.addEventListener('abort', () => resolve());
          ctx.onAction(() => releaseRecorder.promise);
        }),
    });
    const cancelling = store.cancelTask(id);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(getTask(store, id)?.status).toBe('running');
    releaseRecorder.resolve();
    await cancelling;
    expect(getTask(store, id)?.status).toBe('cancelled');
  });

  it('ignores a pause that finishes after the task has stopped', async () => {
    const store = new BackgroundTaskStore();
    const nativePause = createDeferred();
    const id = store.registerTask({
      recordId: 'rec-1',
      formId: 'Survey',
      fieldId: 'audio',
      label: 'Interview',
      scope: 'lineage',
      exclusiveKey: 'microphone',
      initialMeta: {},
      run: ctx =>
        new Promise<void>(resolve => {
          ctx.onAction(async action => {
            if (action === 'stop') resolve();
            if (action !== 'pause') return;
            await nativePause.promise;
            ctx.setStatus('paused');
          });
        }),
    });

    const pausing = store.dispatchAction(id, 'pause');
    await store.stopTask(id);
    nativePause.resolve();
    await pausing;

    expect(getTask(store, id)?.status).toBe('completed');
  });

  it('says what to stop when a retry needs a lock that is in use', async () => {
    const store = new BackgroundTaskStore();
    const register = (label: string, run: () => Promise<void>) =>
      store.registerTask({
        recordId: 'rec-1',
        formId: 'Survey',
        fieldId: label,
        label,
        scope: 'lineage',
        exclusiveKey: 'microphone',
        initialMeta: {},
        run,
      });
    const failed = register('Intro', async () => {
      throw new Error('disk full');
    });
    await vi.waitFor(() =>
      expect(getTask(store, failed)?.status).toBe('failed')
    );
    register('Interview', () => new Promise(() => undefined));

    await store.dispatchAction(failed, 'retry');
    expect(getTask(store, failed)?.status).toBe('failed');
    expect(getTask(store, failed)?.error).toBe(
      'Stop "Interview" first, then retry.'
    );
  });

  /** Runs a task until it is stopped, and gives back its context. */
  function startAlertingTask(onAction = vi.fn()) {
    const store = new BackgroundTaskStore();
    let ctx!: TaskRunContext<Record<string, never>>;
    const id = store.registerTask<Record<string, never>>({
      recordId: 'rec-1',
      formId: 'Survey',
      fieldId: 'track',
      label: 'GPS Track',
      scope: 'notebook',
      initialMeta: {},
      run: c => {
        ctx = c;
        return new Promise<void>(resolve => {
          c.onAction(actionId => {
            onAction(actionId);
            if (actionId === 'stop') resolve();
          });
        });
      },
    });
    return {store, id, ctx, onAction};
  }

  it('answers an alert once, running its task action', async () => {
    const {store, id, ctx, onAction} = startAlertingTask();
    ctx.alert({
      severity: 'warning',
      title: 'Almost full',
      actions: [{id: 'finish', label: 'Finish', taskAction: 'stop'}],
    });
    const [alert] = store.getAlerts();
    await Promise.all([
      store.respondToAlert(alert.id, 'finish'),
      store.respondToAlert(alert.id, 'finish'),
    ]);

    expect(onAction).toHaveBeenCalledTimes(1);
    expect(getTask(store, id)?.status).toBe('completed');
    expect(store.getAlerts()).toEqual([]);
  });

  it('replaces alerts by key, and closes them with the task unless they outlive it', async () => {
    const {store, id, ctx} = startAlertingTask();
    const titles = () => store.getAlerts().map(a => a.title);
    ctx.alert({key: 'a', severity: 'info', title: 'First'});
    ctx.alert({key: 'a', severity: 'info', title: 'Second'});
    ctx.alert({severity: 'info', title: 'Lasting', outlivesTask: true});
    expect(titles()).toEqual(['Second', 'Lasting']);

    await ctx.stop();
    expect(getTask(store, id)?.status).toBe('completed');
    expect(titles()).toEqual(['Lasting']);

    await store.respondToAlert(store.getAlerts()[0].id, 'ok');
    expect(titles()).toEqual([]);
  });

  it('closes every alert when a task is cancelled or the notebook closes', async () => {
    for (const end of ['cancel', 'dispose'] as const) {
      const {store, id, ctx} = startAlertingTask();
      ctx.alert({severity: 'info', title: 'Lasting', outlivesTask: true});
      await (end === 'cancel' ? store.cancelTask(id) : store.disposeAll());
      ctx.alert({severity: 'info', title: 'Late', outlivesTask: true});
      expect(store.getAlerts()).toEqual([]);
    }
  });

  it('shares the type badge, and drops progress and problems once finished', async () => {
    const store = new BackgroundTaskStore();
    const finish = createDeferred();
    const typeBadge = {label: 'GPS track'};
    const id = store.registerTask({
      recordId: 'rec-1',
      formId: 'Survey',
      fieldId: 'track',
      label: 'Track',
      typeBadge,
      scope: 'lineage',
      initialMeta: {},
      run: async ctx => {
        ctx.reportProgress('Saving…');
        ctx.setProblem('No signal');
        await finish.promise;
      },
    });
    expect(getTask(store, id)).toMatchObject({
      typeBadge,
      progress: 'Saving…',
      problem: 'No signal',
    });

    finish.resolve();
    await vi.waitFor(() =>
      expect(getTask(store, id)?.status).toBe('completed')
    );
    expect(getTask(store, id)?.progress).toBeUndefined();
    expect(getTask(store, id)?.problem).toBeUndefined();
  });

  it('names a record by its latest HRID, for running and later tasks', async () => {
    const {services, hrids} = createMockServices();
    const store = new BackgroundTaskStore({
      services,
    });
    let ctx!: TaskRunContext;
    const register = (fieldId: string) =>
      store.registerTask<unknown>({
        recordId: 'rec-1',
        formId: 'Survey',
        formLabel: 'Survey',
        // Copied when the form opened, before the user had filled it in
        recordLabel: 'rec-1',
        fieldId,
        label: 'Track',
        scope: 'notebook',
        initialMeta: {},
        run: c => {
          ctx = c;
          return new Promise(() => undefined);
        },
      });
    const first = register('a');
    expect(getTask(store, first)?.recordLabel).toBe('rec-1');

    const listener = vi.fn();
    store.subscribe(listener);
    store.setRecordLabel('rec-1', 'Site 42');
    store.setRecordLabel('rec-1', 'Site 42');
    store.setRecordLabel('rec-1', undefined);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(getTask(store, first)?.recordLabel).toBe('Site 42');

    const second = register('b');
    expect(getTask(store, second)?.recordLabel).toBe('Site 42');
    ctx.alert({severity: 'info', title: 'Hello'});
    expect(store.getAlerts()[0].source).toBe('Survey · Site 42');

    // Renamed on another device, and picked up by a save with no form open
    hrids['rec-1'] = 'Site 43';
    await ctx.field.updateData(() => 'point');
    expect(getTask(store, first)?.recordLabel).toBe('Site 43');
    await store.disposeAll();
  });
});

describe('BackgroundTaskStore finished tasks', () => {
  const config = (
    overrides: Partial<BackgroundTaskConfig> = {}
  ): BackgroundTaskConfig => ({
    recordId: 'rec-1',
    formId: 'Survey',
    fieldId: 'field',
    label: 'Task',
    scope: 'notebook',
    initialMeta: {},
    run: async () => {},
    ...overrides,
  });

  it('removes saved and discarded tasks after a few seconds, but not failed ones', async () => {
    vi.useFakeTimers();
    try {
      const store = new BackgroundTaskStore();
      const saved = store.registerTask(config());
      const discarded = store.registerTask(
        config({run: () => new Promise(() => {})})
      );
      const failed = store.registerTask(
        config({run: () => Promise.reject(new Error('no'))})
      );
      await store.cancelTask(discarded);
      await vi.advanceTimersByTimeAsync(FINISHED_TASK_LINGER_MS - 1);
      expect(store.getSnapshots()).toHaveLength(3);

      await vi.advanceTimersByTimeAsync(1);
      expect(store.getTaskSnapshot(saved)).toBeUndefined();
      expect(store.getSnapshots().map(t => t.id)).toEqual([failed]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps an alert that outlives its task open once the task is removed', async () => {
    vi.useFakeTimers();
    try {
      const store = new BackgroundTaskStore();
      store.registerTask(
        config({
          run: async ctx => {
            ctx.alert({
              severity: 'info',
              title: 'Limit reached',
              outlivesTask: true,
            });
          },
        })
      );
      await vi.advanceTimersByTimeAsync(FINISHED_TASK_LINGER_MS);
      expect(store.getSnapshots()).toHaveLength(0);
      expect(store.getAlerts().map(a => a.title)).toEqual(['Limit reached']);
    } finally {
      vi.useRealTimers();
    }
  });
});
