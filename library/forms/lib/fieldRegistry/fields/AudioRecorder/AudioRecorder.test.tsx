// SPDX-License-Identifier: Apache-2.0
import '@testing-library/jest-dom/vitest';
import {act, fireEvent, render, screen, waitFor} from '@testing-library/react';
import {beforeEach, describe, expect, it, vi} from 'vitest';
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
} = vi.hoisted(() => ({
  checkPermissions: vi.fn(),
  requestPermissions: vi.fn(),
  startRecording: vi.fn(),
  pauseRecording: vi.fn(),
  resumeRecording: vi.fn(),
  stopRecording: vi.fn(),
  cancelRecording: vi.fn(),
}));

vi.mock('@capgo/capacitor-audio-recorder', () => ({
  CapacitorAudioRecorder: {
    checkPermissions,
    requestPermissions,
    startRecording,
    pauseRecording,
    resumeRecording,
    stopRecording,
    cancelRecording,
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
