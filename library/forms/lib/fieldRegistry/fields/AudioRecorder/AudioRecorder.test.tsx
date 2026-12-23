// SPDX-License-Identifier: Apache-2.0
import {Capacitor} from '@capacitor/core';
import '@testing-library/jest-dom/vitest';
import {act, fireEvent, render, screen, waitFor} from '@testing-library/react';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {
  BackgroundTaskProvider,
  BackgroundTaskStore,
  isActiveTaskStatus,
  type BackgroundTaskServices,
  type FormSessionHandle,
} from '../../../backgroundTasks';
import {AudioRecorder} from './index';

const {
  checkPermissions,
  requestPermissions,
  startRecording,
  pauseRecording,
  resumeRecording,
  stopRecording,
  cancelRecording,
  getRecordingStatus,
  addListener,
} = vi.hoisted(() => ({
  checkPermissions: vi.fn(),
  requestPermissions: vi.fn(),
  startRecording: vi.fn(),
  pauseRecording: vi.fn(),
  resumeRecording: vi.fn(),
  stopRecording: vi.fn(),
  cancelRecording: vi.fn(),
  getRecordingStatus: vi.fn(),
  addListener: vi.fn(),
}));

vi.mock('@capgo/capacitor-audio-recorder', () => ({
  RecordingStatus: {
    Inactive: 'INACTIVE',
    Recording: 'RECORDING',
    Paused: 'PAUSED',
  },
  CapacitorAudioRecorder: {
    checkPermissions,
    requestPermissions,
    startRecording,
    pauseRecording,
    resumeRecording,
    stopRecording,
    cancelRecording,
    getRecordingStatus,
    addListener,
  },
}));

vi.mock('../../../hooks/useAttachment', () => ({
  useAttachments: (ids: string[]) =>
    ids.map(id => ({data: {url: `blob:${id}`}, isLoading: false})),
}));

const getActiveTasks = (store: BackgroundTaskStore) =>
  store.getSnapshots().filter(t => isActiveTaskStatus(t.status));

const getTask = (store: BackgroundTaskStore, id: string) =>
  store.getTaskSnapshot(id);

function makeAudioProps(
  fieldId: string,
  label: string,
  recordId = 'rec-parent'
) {
  return {
    name: fieldId,
    fieldId,
    label,
    helperText: '',
    required: false,
    disabled: false,
    maximumNumberOfRecordings: 0,
    state: {
      value: {data: [], attachments: []},
      meta: {errors: []},
    } as never,
    setFieldData: vi.fn(),
    setFieldAnnotation: vi.fn(),
    addAttachment: vi.fn(async () => 'att-1'),
    removeAttachment: vi.fn(),
    handleBlur: vi.fn(),
    trigger: {commit: vi.fn(async () => undefined)},
    config: {
      mode: 'full' as const,
      recordId,
      recordMode: 'parent' as const,
      attachmentEngine: () => ({}) as never,
      taskContext: {
        recordId,
        formId: 'InterviewForm',
        recordLabel: 'Interview 1',
      },
    } as never,
  };
}

describe('AudioRecorder background task integration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    checkPermissions.mockResolvedValue({recordAudio: 'granted'});
    requestPermissions.mockResolvedValue({recordAudio: 'granted'});
    startRecording.mockResolvedValue(undefined);
    pauseRecording.mockResolvedValue(undefined);
    resumeRecording.mockResolvedValue(undefined);
    cancelRecording.mockResolvedValue(undefined);
    getRecordingStatus.mockResolvedValue({status: 'INACTIVE'});
    stopRecording.mockResolvedValue({
      blob: new Blob(['fake-audio'], {type: 'audio/mp4'}),
    });
  });

  it('continues recording after field unmount (child form) and saves attachment to detached parent lease', async () => {
    const revisions: Record<string, Record<string, any>> = {
      'rev-1': {
        otherField: {data: 'preserved-answer'},
        interview_audio: {data: [], attachments: []},
      },
    };
    const createRevision = vi.fn(async () => {
      revisions['rev-2'] = structuredClone(revisions['rev-1']);
      return {_id: 'rev-2'};
    });
    const updateRevision = vi.fn(
      async ({
        revisionId,
        update,
      }: {
        revisionId: string;
        update: Record<string, any>;
      }) => {
        revisions[revisionId] = structuredClone(update);
      }
    );
    const storeAttachmentFromBlob = vi.fn(async () => ({
      identifier: {id: 'att-audio-1'},
      metadata: {filename: 'interview.m4a', contentType: 'audio/mp4'},
    }));

    const services: BackgroundTaskServices = {
      dataEngine: () =>
        ({
          form: {
            createRevision,
            getExistingFormData: async ({
              revisionId,
            }: {
              revisionId?: string;
            }) => ({
              data: structuredClone(revisions[revisionId ?? 'rev-1']),
              context: {
                record: {_id: 'rec-parent', heads: [revisionId ?? 'rev-1']},
                revision: {_id: revisionId ?? 'rev-1'},
              },
            }),
            updateRevision,
          },
          hydrated: {
            getHeads: async () => [revisions['rev-2'] ? 'rev-2' : 'rev-1'],
          },
        }) as never,
      attachmentEngine: () =>
        ({
          storeAttachmentFromBlob,
          storeAttachmentFromBase64: vi.fn(),
        }) as never,
      platform: 'web',
      user: 'interviewer',
    };

    const store = new BackgroundTaskStore({
      projectId: 'proj-1',
      mode: 'full',
      services,
    });

    const session: FormSessionHandle = {
      projectId: 'proj-1',
      recordId: 'rec-parent',
      formId: 'InterviewForm',
      mode: 'parent',
      activeUser: 'interviewer',
      getWorkingRevisionId: () => 'rev-1',
      hasCreatedWorkingRevision: () => false,
      getFieldEntry: () => ({data: [], attachments: []}),
      updateFieldData: vi.fn(),
      addAttachment: vi.fn(async () => 'att-inline'),
      flushSave: vi.fn(async () => undefined),
    };
    const unregister = store.registerFormSession(session);

    const {unmount} = render(
      <BackgroundTaskProvider projectId="proj-1" mode="full" store={store}>
        <AudioRecorder {...makeAudioProps('interview_audio', 'Interview')} />
      </BackgroundTaskProvider>
    );

    fireEvent.click(screen.getByRole('button', {name: 'Record'}));

    await waitFor(() => {
      expect(startRecording).toHaveBeenCalledTimes(1);
    });

    const activeTasks = getActiveTasks(store);
    expect(activeTasks).toHaveLength(1);
    expect(activeTasks[0].scope).toBe('lineage');
    expect(activeTasks[0].exclusiveKey).toBe('microphone');

    // Pause & resume through global store (same path as BackgroundTaskBar)
    await act(async () => {
      await store.dispatchAction(activeTasks[0].id, 'pause');
    });
    expect(pauseRecording).toHaveBeenCalledTimes(1);
    expect(getTask(store, activeTasks[0].id)?.status).toBe('paused');

    await act(async () => {
      await store.dispatchAction(activeTasks[0].id, 'resume');
    });
    expect(resumeRecording).toHaveBeenCalledTimes(1);
    expect(getTask(store, activeTasks[0].id)?.status).toBe('running');

    // Simulate navigating away to a child form: unmount field & unregister parent session
    unmount();
    unregister();

    // Recording is STILL running while detached!
    expect(getTask(store, activeTasks[0].id)?.status).toBe('running');
    expect(stopRecording).not.toHaveBeenCalled();

    // Stop from global BackgroundTaskBar while detached
    await act(async () => {
      await store.stopTask(activeTasks[0].id);
    });

    expect(stopRecording).toHaveBeenCalledTimes(1);
    expect(storeAttachmentFromBlob).toHaveBeenCalledTimes(1);
    expect(createRevision).toHaveBeenCalledTimes(1);
    expect(revisions['rev-2'].otherField.data).toBe('preserved-answer');
    expect(revisions['rev-2'].interview_audio.data).toEqual(['att-audio-1']);
    expect(revisions['rev-2'].interview_audio.attachments[0].attachmentId).toBe(
      'att-audio-1'
    );
    expect(getTask(store, activeTasks[0].id)?.status).toBe('completed');
  });

  it('enforces exclusive microphone lock across multiple AudioRecorder fields', async () => {
    const store = new BackgroundTaskStore({
      projectId: 'proj-1',
      mode: 'preview',
    });

    render(
      <BackgroundTaskProvider projectId="proj-1" mode="preview" store={store}>
        <AudioRecorder {...makeAudioProps('audio_1', 'Primary Interview')} />
        <AudioRecorder {...makeAudioProps('audio_2', 'Follow-up Audio')} />
      </BackgroundTaskProvider>
    );

    const recordButtons = screen.getAllByRole('button', {name: 'Record'});
    fireEvent.click(recordButtons[0]);

    await waitFor(() => {
      expect(startRecording).toHaveBeenCalledTimes(1);
    });

    // Second AudioRecorder is locked out and names the owner
    const secondRecordBtn = screen.getByRole('button', {name: 'Record'});
    expect(secondRecordBtn).toBeDisabled();
    expect(
      screen.getByText('"Primary Interview" is currently using the microphone.')
    ).toBeInTheDocument();

    // Cancel discards without saving
    fireEvent.click(screen.getByRole('button', {name: 'Cancel'}));
    await waitFor(() => {
      expect(cancelRecording).toHaveBeenCalled();
      expect(getActiveTasks(store)).toHaveLength(0);
    });
  });

  it.each([
    {failing: 'attachment write', attachFails: true, attachCalls: 2},
    {failing: 'form save', attachFails: false, attachCalls: 1},
  ])(
    'keeps the audio when the $failing fails, and retry saves it once',
    async ({attachFails, attachCalls}) => {
      const store = new BackgroundTaskStore({
        projectId: 'proj-1',
        mode: 'full',
      });
      let failing = true;
      let data: unknown = [];
      const addAttachment = vi.fn<FormSessionHandle['addAttachment']>(
        async () => {
          if (failing && attachFails) throw new Error('disk full');
          return 'att-1';
        }
      );
      store.registerFormSession({
        projectId: 'proj-1',
        recordId: 'rec-parent',
        formId: 'InterviewForm',
        mode: 'parent',
        activeUser: 'interviewer',
        getWorkingRevisionId: () => 'rev-1',
        hasCreatedWorkingRevision: () => true,
        getFieldEntry: () => ({data}),
        updateFieldData: (_fieldId, updater) => {
          data = updater(data);
        },
        addAttachment,
        flushSave: async () => {
          if (failing) throw new Error('disk full');
        },
      });

      render(
        <BackgroundTaskProvider projectId="proj-1" mode="full" store={store}>
          <AudioRecorder {...makeAudioProps('audio', 'Interview')} />
        </BackgroundTaskProvider>
      );
      fireEvent.click(screen.getByRole('button', {name: 'Record'}));
      fireEvent.click(await screen.findByRole('button', {name: 'Stop'}));

      const retry = await screen.findByRole('button', {name: 'Retry'});
      expect(store.getSnapshots()[0].hasUnsavedData).toBe(true);
      // Recording again would drop the audio the failed task still holds
      expect(screen.getByRole('button', {name: 'Record'})).toBeDisabled();

      failing = false;
      fireEvent.click(retry);
      await waitFor(() =>
        expect(store.getSnapshots()[0].status).toBe('completed')
      );
      expect(data).toEqual(['att-1']);
      expect(addAttachment).toHaveBeenCalledTimes(attachCalls);
      expect(startRecording).toHaveBeenCalledTimes(1);
    }
  );

  it.each([
    {action: 'Stop', status: 'completed'},
    {action: 'Cancel', status: 'cancelled'},
  ])(
    'releases the microphone when $action is pressed while the recorder starts',
    async ({action, status}) => {
      let finishStarting!: () => void;
      startRecording.mockImplementation(
        () =>
          new Promise<void>(resolve => {
            finishStarting = resolve;
          })
      );
      const store = new BackgroundTaskStore({
        projectId: 'proj-1',
        mode: 'full',
      });
      render(
        <BackgroundTaskProvider projectId="proj-1" mode="full" store={store}>
          <AudioRecorder {...makeAudioProps('audio', 'Interview')} />
        </BackgroundTaskProvider>
      );
      fireEvent.click(screen.getByRole('button', {name: 'Record'}));
      await waitFor(() => expect(startRecording).toHaveBeenCalledTimes(1));
      cancelRecording.mockClear();

      fireEvent.click(screen.getByRole('button', {name: action}));
      await act(async () => finishStarting());

      await waitFor(() => expect(store.getSnapshots()[0].status).toBe(status));
      expect(cancelRecording).toHaveBeenCalledTimes(1);
      expect(stopRecording).not.toHaveBeenCalled();
    }
  );

  it('removes the recording that its row plays', () => {
    const props = makeAudioProps('audio', 'Interview');
    const store = new BackgroundTaskStore({projectId: 'proj-1', mode: 'full'});
    const {container} = render(
      <BackgroundTaskProvider projectId="proj-1" mode="full" store={store}>
        <AudioRecorder
          {...props}
          state={
            {
              // As saved: IDs oldest first, attachments newest first
              value: {
                data: ['first', 'second'],
                attachments: [
                  {attachmentId: 'second'},
                  {attachmentId: 'first'},
                ],
              },
              meta: {errors: []},
            } as never
          }
        />
      </BackgroundTaskProvider>
    );
    const played = [...container.querySelectorAll('audio')].map(audio =>
      audio.getAttribute('src')
    );
    expect(played).toEqual(['blob:first', 'blob:second']);

    fireEvent.click(
      screen.getAllByRole('button', {name: 'Remove recording'})[0]
    );
    expect(props.removeAttachment).toHaveBeenCalledWith({
      attachmentId: 'first',
    });
  });

  it('does not start recording when cancelled at the permission prompt', async () => {
    let answerPrompt!: (result: {recordAudio: string}) => void;
    checkPermissions.mockResolvedValue({recordAudio: 'prompt'});
    requestPermissions.mockImplementation(
      () =>
        new Promise(resolve => {
          answerPrompt = resolve;
        })
    );
    const store = new BackgroundTaskStore({projectId: 'proj-1', mode: 'full'});
    render(
      <BackgroundTaskProvider projectId="proj-1" mode="full" store={store}>
        <AudioRecorder {...makeAudioProps('audio', 'Interview')} />
      </BackgroundTaskProvider>
    );
    fireEvent.click(screen.getByRole('button', {name: 'Record'}));
    await waitFor(() => expect(requestPermissions).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole('button', {name: 'Cancel'}));
    await act(async () => answerPrompt({recordAudio: 'granted'}));

    await waitFor(() =>
      expect(store.getSnapshots()[0].status).toBe('cancelled')
    );
    expect(startRecording).not.toHaveBeenCalled();
  });
});

/** Opens a form session that keeps the field's data in memory. */
function openForm(store: BackgroundTaskStore) {
  const form = {data: [] as unknown};
  const addAttachment = vi.fn<FormSessionHandle['addAttachment']>(
    async () => 'att-1'
  );
  store.registerFormSession({
    projectId: 'proj-1',
    recordId: 'rec-parent',
    formId: 'InterviewForm',
    mode: 'parent',
    activeUser: 'interviewer',
    getWorkingRevisionId: () => 'rev-1',
    hasCreatedWorkingRevision: () => true,
    getFieldEntry: () => ({data: form.data}),
    updateFieldData: (_fieldId, updater) => {
      form.data = updater(form.data);
    },
    addAttachment,
    flushSave: async () => undefined,
  });
  return {form, addAttachment};
}

/** A promise settled by the test, for a call that is slow to answer. */
function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return {promise, resolve, reject};
}

describe('AudioRecorder leaving and returning to the app', () => {
  // Stands in for the native recorder
  let status: string;
  let listeners: Map<string, (event: unknown) => void>;
  const fetchFile = vi.fn();

  const wait = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));

  beforeEach(() => {
    vi.useFakeTimers();
    vi.resetAllMocks();
    status = 'INACTIVE';
    listeners = new Map();
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(true);
    vi.stubGlobal('fetch', fetchFile);
    fetchFile.mockImplementation(async () => ({
      status: 200,
      blob: async () => new Blob(['native-audio'], {type: 'audio/mp4'}),
    }));

    checkPermissions.mockResolvedValue({recordAudio: 'granted'});
    getRecordingStatus.mockImplementation(async () => ({status}));
    startRecording.mockImplementation(async () => {
      status = 'RECORDING';
    });
    pauseRecording.mockImplementation(async () => {
      if (status !== 'RECORDING') throw new Error('No active recording.');
      status = 'PAUSED';
    });
    resumeRecording.mockImplementation(async () => {
      if (status !== 'PAUSED') throw new Error('No paused recording.');
      status = 'RECORDING';
    });
    stopRecording.mockImplementation(async () => {
      if (status === 'INACTIVE') throw new Error('No active recording.');
      status = 'INACTIVE';
      return {uri: 'file:///stopped.m4a'};
    });
    cancelRecording.mockImplementation(async () => {
      status = 'INACTIVE';
    });
    addListener.mockImplementation(async (event, handler) => {
      listeners.set(event, handler);
      return {
        remove: async () => {
          listeners.delete(event);
        },
      };
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  /** Starts a recording, and returns what is needed to follow it. */
  async function startRecordingTask() {
    const store = new BackgroundTaskStore({projectId: 'proj-1', mode: 'full'});
    const session = openForm(store);
    render(
      <BackgroundTaskProvider projectId="proj-1" mode="full" store={store}>
        <AudioRecorder {...makeAudioProps('audio', 'Interview')} />
      </BackgroundTaskProvider>
    );
    fireEvent.click(screen.getByRole('button', {name: 'Record'}));
    await wait();
    const task = () => store.getSnapshots()[0];
    expect(task().status).toBe('running');
    return {
      ...session,
      store,
      task,
      elapsed: () => (task().meta as {elapsedMs: number}).elapsedMs,
      send: (event: 'app:background' | 'app:foreground') =>
        act(async () => {
          void store.emitAppEvent(event);
          await vi.advanceTimersByTimeAsync(0);
        }),
      press: async (name: string) => {
        fireEvent.click(screen.getByRole('button', {name}));
        await wait();
      },
    };
  }

  it('pauses while away and resumes on return, without counting that time', async () => {
    const {task, elapsed, send, press, form} = await startRecordingTask();
    await wait(10_000);

    // Both the browser and the native app report each change
    await send('app:background');
    await send('app:background');
    expect(task().status).toBe('paused');
    expect(status).toBe('PAUSED');

    await wait(60_000);
    await send('app:foreground');
    await send('app:foreground');
    expect(task().status).toBe('running');
    expect(status).toBe('RECORDING');
    expect(pauseRecording).toHaveBeenCalledTimes(1);
    expect(resumeRecording).toHaveBeenCalledTimes(1);

    await wait(5_000);
    expect(elapsed()).toBe(15_000);

    await press('Stop');
    expect(task().status).toBe('completed');
    expect(form.data).toEqual(['att-1']);
    expect(listeners.size).toBe(0);
  });

  it('ends up recording after a brief interruption', async () => {
    const {store, task} = await startRecordingTask();
    await act(async () => {
      void store.emitAppEvent('app:background');
      void store.emitAppEvent('app:foreground');
      void store.emitAppEvent('app:background');
      void store.emitAppEvent('app:foreground');
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(task().status).toBe('running');
    expect(status).toBe('RECORDING');
    expect(pauseRecording).toHaveBeenCalledTimes(1);
    expect(resumeRecording).toHaveBeenCalledTimes(1);
  });

  it('copes with the app being suspended before the pause finishes', async () => {
    const {task, elapsed, send} = await startRecordingTask();
    await wait(10_000);
    const pausing = deferred();
    pauseRecording.mockImplementation(() => pausing.promise);

    await send('app:background');
    // Suspended: the clock moves on, but no timers run
    vi.setSystemTime(Date.now() + 600_000);
    await send('app:foreground');
    expect(resumeRecording).not.toHaveBeenCalled();

    status = 'PAUSED';
    await act(async () => pausing.resolve());
    await wait();
    expect(task().status).toBe('running');
    expect(status).toBe('RECORDING');
    expect(elapsed()).toBe(10_000);
  });

  it('does not count time suspended before any event arrived', async () => {
    const {elapsed, send} = await startRecordingTask();
    await wait(10_000);
    vi.setSystemTime(Date.now() + 600_000);
    await send('app:background');
    await send('app:foreground');
    expect(elapsed()).toBe(10_000);
  });

  it('leaves a recording that the user paused as it is', async () => {
    const {task, send, press} = await startRecordingTask();
    await press('Pause');
    await send('app:background');
    await send('app:foreground');
    expect(task().status).toBe('paused');
    expect(pauseRecording).toHaveBeenCalledTimes(1);
    expect(resumeRecording).not.toHaveBeenCalled();

    await press('Resume');
    expect(task().status).toBe('running');
    expect(status).toBe('RECORDING');
  });

  it('stays paused if the user presses Pause while it is resuming', async () => {
    const {task, send, store} = await startRecordingTask();
    await send('app:background');
    const resuming = deferred();
    resumeRecording.mockImplementationOnce(async () => {
      await resuming.promise;
      status = 'RECORDING';
    });
    await send('app:foreground');
    await act(async () => {
      void store.dispatchAction(task().id, 'pause');
      resuming.resolve();
    });
    await wait();
    expect(task().status).toBe('paused');
    expect(status).toBe('PAUSED');
  });

  it.each([
    {failure: 'is refused', resume: () => Promise.reject(new Error('busy'))},
    {failure: 'never answers', resume: () => new Promise<void>(() => {})},
  ])('stays paused with a warning if resuming $failure', async ({resume}) => {
    const {task, elapsed, send, press} = await startRecordingTask();
    await send('app:background');
    resumeRecording.mockImplementationOnce(resume);
    await send('app:foreground');
    await wait(20_000);

    expect(task().status).toBe('paused');
    expect(task().degradedReason).toMatch(/could not resume/);
    expect(screen.getByRole('alert')).toHaveTextContent(/could not resume/);
    expect(elapsed()).toBe(0);
    expect(resumeRecording).toHaveBeenCalledTimes(1);

    await press('Resume');
    expect(task().status).toBe('running');
    expect(task().degradedReason).toBeNull();
    expect(status).toBe('RECORDING');
  });

  it('saves what was recorded if the device ended the recording', async () => {
    const {store, task, send, form} = await startRecordingTask();
    await send('app:background');
    listeners.get('recordingStopped')!({uri: 'file:///interrupted.m4a'});
    status = 'INACTIVE';
    await send('app:foreground');

    expect(task().status).toBe('completed');
    expect(form.data).toEqual(['att-1']);
    expect(fetchFile).toHaveBeenCalledWith('file:///interrupted.m4a');
    expect(stopRecording).not.toHaveBeenCalled();
    expect(store.getAlerts()[0].title).toBe('Recording ended early');
    expect(listeners.size).toBe(0);
  });

  it('fails clearly if the device ended the recording and left no audio', async () => {
    const {task, send, addAttachment} = await startRecordingTask();
    await send('app:background');
    status = 'INACTIVE';
    await send('app:foreground');

    expect(task().status).toBe('failed');
    expect(task().error).toMatch(/audio could not be recovered/);
    expect(task().hasUnsavedData).toBe(false);
    expect(addAttachment).not.toHaveBeenCalled();
    expect(listeners.size).toBe(0);
  });

  it('fails if the recorder reports an error', async () => {
    const {task} = await startRecordingTask();
    listeners.get('recordingError')!({message: 'disk full'});
    await wait();
    expect(task().status).toBe('failed');
    expect(task().error).toBe('Recording failed: disk full');
  });

  it.each([
    {action: 'stop', ends: 'completed', saved: ['att-1']},
    {action: 'cancel', ends: 'cancelled', saved: []},
  ])(
    'obeys $action while a pause is under way',
    async ({action, ends, saved}) => {
      const {store, task, send, form} = await startRecordingTask();
      const pausing = deferred();
      pauseRecording.mockImplementation(() => pausing.promise);
      await send('app:background');

      await act(async () => {
        void store.dispatchAction(task().id, action);
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(task().status).toBe(ends);

      await act(async () => pausing.resolve());
      await send('app:foreground');
      expect(task().status).toBe(ends);
      expect(form.data).toEqual(saved);
      expect(resumeRecording).not.toHaveBeenCalled();
      expect(listeners.size).toBe(0);
    }
  );

  it('keeps recording in a hidden browser tab', async () => {
    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(false);
    const {task, elapsed, send} = await startRecordingTask();
    await send('app:background');
    await wait(10_000);
    await send('app:foreground');
    expect(task().status).toBe('running');
    expect(elapsed()).toBe(10_000);
    expect(pauseRecording).not.toHaveBeenCalled();
    expect(addListener).not.toHaveBeenCalled();
  });

  it('does not attach a second copy when a slow save finishes after failing', async () => {
    const {task, press, form, addAttachment} = await startRecordingTask();
    const storing = deferred<string>();
    addAttachment.mockImplementation(() => storing.promise);
    await press('Stop');
    await wait(121_000);
    expect(task().status).toBe('failed');
    expect(task().hasUnsavedData).toBe(true);

    // Still under way, so a retry waits for it
    await press('Retry');
    expect(task().status).toBe('completing');
    await act(async () => storing.resolve('att-slow'));
    await wait();
    expect(task().status).toBe('completed');
    expect(form.data).toEqual(['att-slow']);
    expect(addAttachment).toHaveBeenCalledTimes(1);
    expect(startRecording).toHaveBeenCalledTimes(1);
  });

  it('settles on retry if the slow save finished in the meantime', async () => {
    const {task, press, form, addAttachment} = await startRecordingTask();
    const storing = deferred<string>();
    addAttachment.mockImplementation(() => storing.promise);
    await press('Stop');
    await wait(121_000);
    await act(async () => storing.resolve('att-slow'));
    await wait();
    expect(task().hasUnsavedData).toBe(false);

    await press('Retry');
    expect(task().status).toBe('completed');
    expect(form.data).toEqual(['att-slow']);
    expect(addAttachment).toHaveBeenCalledTimes(1);
    expect(startRecording).toHaveBeenCalledTimes(1);
  });

  it.each([
    {
      stuck: 'stopping the recorder',
      hang: () => {
        const stopping = deferred<{uri: string}>();
        stopRecording.mockImplementation(() => stopping.promise);
        return () => stopping.resolve({uri: 'file:///late.m4a'});
      },
    },
    {
      stuck: 'reading the file',
      hang: () => {
        fetchFile.mockImplementationOnce(() => new Promise(() => {}));
        return () => undefined;
      },
    },
  ])('can still save after $stuck hangs', async ({hang}) => {
    const {task, press, form} = await startRecordingTask();
    const recover = hang();
    await press('Stop');
    await wait(61_000);
    expect(task().status).toBe('failed');
    expect(task().hasUnsavedData).toBe(true);

    await act(async () => recover());
    await press('Retry');
    expect(task().status).toBe('completed');
    expect(form.data).toEqual(['att-1']);
    expect(startRecording).toHaveBeenCalledTimes(1);
  });

  it('keeps the file of an earlier recording when starting another', async () => {
    // On Android, cancelling an idle recorder deletes the last file
    await startRecordingTask();
    expect(cancelRecording).not.toHaveBeenCalled();
  });
});
