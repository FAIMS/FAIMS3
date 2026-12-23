// SPDX-License-Identifier: Apache-2.0
import '@testing-library/jest-dom/vitest';
import {haversineMeters} from '../../../geo';
import {act, fireEvent, render, screen} from '@testing-library/react';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {
  BackgroundTaskProvider,
  BackgroundTaskStore,
  TaskAlertHost,
  isActiveTaskStatus,
  type BackgroundTaskServices,
  type FormSessionHandle,
} from '../../../backgroundTasks';
import {GeoJSONFeatureOrCollectionSchema} from '../../../components/maps/types';
import {GPSTrack, gpsTrackFieldSpec, type GPSTrackFeature} from './index';
import {locationSource} from './locationSource';
import {
  buildGPSTrackGeoJSON,
  computeTrackDistanceMeters,
  formatDistance,
  formatDuration,
  shouldAcceptSample,
} from './trackUtils';

/** `getFix` gives the device's next fix. The rest pass it on. */
const {getFix, getCurrentPosition, watchPosition, clearWatch} = vi.hoisted(
  () => ({
    getFix: vi.fn(),
    getCurrentPosition: vi.fn(),
    watchPosition: vi.fn(),
    clearWatch: vi.fn(),
  })
);

vi.mock('@capacitor/geolocation', () => ({
  Geolocation: {getCurrentPosition, watchPosition, clearWatch},
}));

type WatchCallback = (position: unknown, err?: unknown) => void;

/** Timers of the watches that are running, by ID. */
const watches = new Map<string, ReturnType<typeof setInterval>>();

/** Makes a device whose watches give a fix at once, then every 2 seconds. */
function mockDevice() {
  watches.clear();
  getFix.mockReset();
  getCurrentPosition.mockReset().mockImplementation(() => getFix());
  watchPosition
    .mockReset()
    .mockImplementation(async (_options: unknown, callback: WatchCallback) => {
      const id = `watch-${watchPosition.mock.calls.length}`;
      const giveFix = async () => {
        try {
          callback(await getFix());
        } catch (err) {
          callback(null, err);
        }
      };
      watches.set(id, setInterval(giveFix, 2000));
      void giveFix();
      return id;
    });
  clearWatch.mockReset().mockImplementation(async ({id}: {id: string}) => {
    clearInterval(watches.get(id));
    watches.delete(id);
  });
}

vi.mock('../../../components/maps/MapPreview', () => ({
  MapPreview: ({value}: {value: GPSTrackFeature}) => (
    <div data-testid="mock-map-preview">{value?.geometry?.type}</div>
  ),
}));

const getActiveTasks = (store: BackgroundTaskStore) =>
  store.getSnapshots().filter(t => isActiveTaskStatus(t.status));

const getTask = (store: BackgroundTaskStore, id: string) =>
  store.getTaskSnapshot(id);

function makePosition(longitude: number, latitude: number, timestamp: number) {
  return {
    timestamp,
    coords: {
      longitude,
      latitude,
      accuracy: 4.5,
      altitude: 120,
      altitudeAccuracy: 3,
      speed: 1.2,
      heading: 90,
    },
  };
}

describe('GPSTrack trackUtils', () => {
  it('emits valid RFC 7946 GeoJSON Point for 1 sample and LineString for 2+ samples', () => {
    const s1 = {
      timestamp: 1000,
      longitude: 151.2,
      latitude: -33.86,
      altitude: 10,
      accuracy: 4,
      altitude_accuracy: null,
      speed: null,
      heading: null,
    };
    const s2 = {
      ...s1,
      timestamp: 6000,
      longitude: 151.201,
      latitude: -33.861,
    };

    const onePoint = buildGPSTrackGeoJSON({
      samples: [s1],
      startedAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:01.000Z',
      refreshRateSeconds: 5,
      saveIntervalSeconds: 30,
    });
    expect(onePoint?.geometry.type).toBe('Point');
    expect(onePoint?.geometry.coordinates).toEqual([151.2, -33.86]);
    expect(GeoJSONFeatureOrCollectionSchema.safeParse(onePoint).success).toBe(
      true
    );

    const lineTrack = buildGPSTrackGeoJSON({
      samples: [s1, s2],
      startedAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:06.000Z',
      refreshRateSeconds: 5,
      saveIntervalSeconds: 30,
    });
    expect(lineTrack?.geometry.type).toBe('LineString');
    expect(lineTrack?.geometry.coordinates).toEqual([
      [151.2, -33.86],
      [151.201, -33.861],
    ]);
    expect(lineTrack?.properties.pointCount).toBe(2);
    expect(lineTrack?.properties.totalDistanceMeters).toBeGreaterThan(100);
    expect(GeoJSONFeatureOrCollectionSchema.safeParse(lineTrack).success).toBe(
      true
    );
  });

  it('filters close samples when minDistanceMeters > 0 and formats distance', () => {
    const base = {
      timestamp: 1000,
      longitude: 151.2,
      latitude: -33.86,
      altitude: null,
      accuracy: 5,
      altitude_accuracy: null,
      speed: null,
      heading: null,
    };
    const nearby = {...base, timestamp: 2000, longitude: 151.20001};
    const far = {...base, timestamp: 3000, longitude: 151.201};

    expect(haversineMeters(151.2, -33.86, 151.20001, -33.86)).toBeLessThan(2);
    expect(shouldAcceptSample(base, nearby, 10)).toBe(false);
    expect(shouldAcceptSample(base, far, 10)).toBe(true);
    expect(shouldAcceptSample(base, {...base}, 0)).toBe(false);
    expect(formatDistance(45)).toBe('45 m');
    expect(formatDistance(1450)).toBe('1.45 km');
  });
});

describe('GPSTrack background task integration', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    locationSource.reset();
    mockDevice();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('samples at configured refreshRateSeconds and interval-saves GeoJSON across attached and detached child-form states', async () => {
    let callIndex = 0;
    const coords = [
      [151.2, -33.86],
      [151.201, -33.86],
      [151.202, -33.86],
      [151.203, -33.86],
    ];
    getFix.mockImplementation(async () => {
      const [lon, lat] = coords[Math.min(callIndex, coords.length - 1)];
      callIndex += 1;
      return makePosition(lon, lat, 1000 + callIndex * 2000);
    });

    const revisions: Record<string, Record<string, any>> = {
      'rev-1': {
        siteName: {data: 'Transect North'},
        track_field: {data: null},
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
      attachmentEngine: () => ({}) as never,
      platform: 'web',
      user: 'surveyor',
    };

    const store = new BackgroundTaskStore({
      projectId: 'proj-1',
      mode: 'full',
      services,
    });

    let attachedData: GPSTrackFeature | null = null;
    const flushSave = vi.fn(async () => undefined);
    const session: FormSessionHandle = {
      projectId: 'proj-1',
      recordId: 'rec-parent',
      formId: 'TransectForm',
      mode: 'parent',
      activeUser: 'surveyor',
      getWorkingRevisionId: () => 'rev-1',
      hasCreatedWorkingRevision: () => false,
      getFieldEntry: () => ({data: attachedData}),
      updateFieldData: (_fieldId, updater) => {
        attachedData = updater(attachedData) as GPSTrackFeature | null;
      },
      addAttachment: vi.fn(async () => 'unused'),
      flushSave,
    };
    const unregister = store.registerFormSession(session);

    const {unmount} = render(
      <BackgroundTaskProvider projectId="proj-1" mode="full" store={store}>
        <GPSTrack
          name="track_field"
          fieldId="track_field"
          label="Transect Track"
          required={false}
          disabled={false}
          refreshRateSeconds={2}
          saveIntervalSeconds={5}
          enableHighAccuracy={true}
          minDistanceMeters={0}
          timeout={10000}
          maxPoints={5760}
          state={{value: {data: null}, meta: {errors: []}} as never}
          setFieldData={vi.fn()}
          setFieldAnnotation={vi.fn()}
          addAttachment={vi.fn(async () => '')}
          removeAttachment={vi.fn()}
          handleBlur={vi.fn()}
          trigger={{commit: vi.fn(async () => undefined)}}
          config={
            {
              mode: 'full',
              appName: 'FAIMS3',
              recordId: 'rec-parent',
              recordMode: 'parent',
              mapConfig: () => ({
                mapSource: 'osm',
                mapSourceKey: '',
                mapStyle: 'basic',
              }),
              taskContext: {
                recordId: 'rec-parent',
                formId: 'TransectForm',
                recordLabel: 'Transect North',
              },
            } as never
          }
        />
      </BackgroundTaskProvider>
    );

    await act(async () => {
      fireEvent.click(screen.getByRole('button', {name: 'Start GPS Track'}));
      await Promise.resolve();
    });

    // First sample is captured & saved immediately as a Point
    expect(getFix).toHaveBeenCalledTimes(1);
    expect((attachedData as GPSTrackFeature | null)?.geometry.type).toBe(
      'Point'
    );
    expect(flushSave).toHaveBeenCalledTimes(1);

    const active = getActiveTasks(store);
    expect(active).toHaveLength(1);
    expect(active[0].scope).toBe('lineage');

    // Navigate away into a child form (unmount field & detach parent session)
    unmount();
    unregister();

    // Advance 5.2 seconds -> samples at 2s & 4s, plus interval save at 5s
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5200);
    });

    expect(createRevision).toHaveBeenCalledTimes(1);
    expect(updateRevision).toHaveBeenCalledTimes(1);
    const savedDetached = revisions['rev-2'].track_field
      .data as GPSTrackFeature;
    expect(savedDetached.geometry.type).toBe('LineString');
    expect(savedDetached.geometry.coordinates.length).toBeGreaterThanOrEqual(3);
    expect(revisions['rev-2'].siteName.data).toBe('Transect North');

    // Advance another 2s (one more sample) then stop & commit final track
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
      await store.stopTask(active[0].id);
    });

    const finalSaved = revisions['rev-2'].track_field.data as GPSTrackFeature;
    expect(finalSaved.geometry.type).toBe('LineString');
    expect(finalSaved.properties.pointCount).toBe(4);
    expect(getTask(store, active[0].id)?.status).toBe('completed');
  });

  it('fails when the final save fails, and retry stores the buffered points', async () => {
    let calls = 0;
    getFix.mockImplementation(async () => {
      calls += 1;
      return makePosition(151.2 + calls / 1000, -33.86, calls * 1000);
    });

    const store = new BackgroundTaskStore({projectId: 'proj-1', mode: 'full'});
    let saved: GPSTrackFeature | null = null;
    let pending: GPSTrackFeature | null = null;
    let failSaves = false;
    store.registerFormSession({
      projectId: 'proj-1',
      recordId: 'rec-1',
      formId: 'Form',
      mode: 'parent',
      activeUser: 'surveyor',
      getWorkingRevisionId: () => 'rev-1',
      hasCreatedWorkingRevision: () => true,
      getFieldEntry: () => ({data: saved}),
      updateFieldData: (_fieldId, updater) => {
        pending = updater(pending) as GPSTrackFeature | null;
      },
      addAttachment: vi.fn(async () => 'unused'),
      flushSave: async () => {
        if (failSaves) throw new Error('disk full');
        saved = pending;
      },
    });

    render(
      <BackgroundTaskProvider projectId="proj-1" mode="full" store={store}>
        <GPSTrack
          name="track"
          fieldId="track"
          label="Track"
          required={false}
          disabled={false}
          refreshRateSeconds={2}
          saveIntervalSeconds={60}
          enableHighAccuracy={true}
          minDistanceMeters={0}
          timeout={10000}
          maxPoints={5760}
          state={{value: {data: null}, meta: {errors: []}} as never}
          setFieldData={vi.fn()}
          setFieldAnnotation={vi.fn()}
          addAttachment={vi.fn(async () => '')}
          removeAttachment={vi.fn()}
          handleBlur={vi.fn()}
          trigger={{commit: vi.fn(async () => undefined)}}
          config={
            {
              mode: 'full',
              recordId: 'rec-1',
              mapConfig: () => ({}),
              taskContext: {recordId: 'rec-1', formId: 'Form'},
            } as never
          }
        />
      </BackgroundTaskProvider>
    );

    await act(async () => {
      fireEvent.click(screen.getByRole('button', {name: 'Start GPS Track'}));
      await vi.advanceTimersByTimeAsync(4500);
    });
    const [task] = getActiveTasks(store);

    failSaves = true;
    await act(async () => {
      await store.stopTask(task.id);
    });
    expect(getTask(store, task.id)?.status).toBe('failed');
    expect(saved!.properties.pointCount).toBe(1);
    // Starting again would drop the points the failed task still holds
    expect(
      screen.getByRole<HTMLButtonElement>('button', {name: 'Start GPS Track'})
        .disabled
    ).toBe(true);

    failSaves = false;
    await act(async () => {
      fireEvent.click(screen.getByRole('button', {name: 'Retry'}));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(getTask(store, task.id)?.status).toBe('completed');
    expect(saved!.properties.pointCount).toBe(3);
    // The retry only saves; it does not resume recording
    expect(getFix).toHaveBeenCalledTimes(3);
  });

  it('stops straight away when asked before the first fix arrives', async () => {
    let deliverFix!: (position: unknown) => void;
    getFix.mockImplementation(
      () =>
        new Promise(resolve => {
          deliverFix = resolve;
        })
    );
    const store = new BackgroundTaskStore({projectId: 'proj-1', mode: 'full'});

    render(
      <BackgroundTaskProvider projectId="proj-1" mode="full" store={store}>
        <GPSTrack
          name="track"
          fieldId="track"
          label="Track"
          required={false}
          disabled={false}
          refreshRateSeconds={2}
          saveIntervalSeconds={5}
          enableHighAccuracy={true}
          minDistanceMeters={0}
          timeout={10000}
          maxPoints={5760}
          state={{value: {data: null}, meta: {errors: []}} as never}
          setFieldData={vi.fn()}
          setFieldAnnotation={vi.fn()}
          addAttachment={vi.fn(async () => '')}
          removeAttachment={vi.fn()}
          handleBlur={vi.fn()}
          trigger={{commit: vi.fn(async () => undefined)}}
          config={
            {
              mode: 'full',
              recordId: 'rec-1',
              mapConfig: () => ({}),
              taskContext: {recordId: 'rec-1', formId: 'Form'},
            } as never
          }
        />
      </BackgroundTaskProvider>
    );
    fireEvent.click(screen.getByRole('button', {name: 'Start GPS Track'}));
    const [task] = getActiveTasks(store);

    await act(async () => {
      await store.stopTask(task.id);
    });
    expect(getTask(store, task.id)?.status).toBe('completed');

    // The late fix neither counts nor starts the sampling timers
    await act(async () => {
      deliverFix(makePosition(151.2, -33.86, 1000));
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(getFix).toHaveBeenCalledTimes(1);
    expect(
      screen.getByRole('button', {name: 'Start GPS Track'})
    ).toBeInTheDocument();
  });

  it('records overlapping tracks that share fixes and stop independently', async () => {
    let fixes = 0;
    getFix.mockImplementation(async () => {
      fixes += 1;
      return makePosition(151.2 + fixes / 1000, -33.86, fixes * 1000);
    });
    const saved: Record<string, GPSTrackFeature | null> = {};
    const store = new BackgroundTaskStore({projectId: 'proj-1', mode: 'full'});
    store.registerFormSession({
      projectId: 'proj-1',
      recordId: 'rec-1',
      formId: 'Form',
      mode: 'parent',
      activeUser: 'surveyor',
      getWorkingRevisionId: () => 'rev-1',
      hasCreatedWorkingRevision: () => true,
      getFieldEntry: fieldId => ({data: saved[fieldId] ?? null}),
      updateFieldData: (fieldId, updater) => {
        saved[fieldId] = updater(
          saved[fieldId] ?? null
        ) as GPSTrackFeature | null;
      },
      addAttachment: vi.fn(async () => 'unused'),
      flushSave: async () => undefined,
    });

    const trackField = (fieldId: string, refreshRateSeconds: number) => (
      <GPSTrack
        name={fieldId}
        fieldId={fieldId}
        label={fieldId}
        buttonLabelText={`Start ${fieldId}`}
        required={false}
        disabled={false}
        refreshRateSeconds={refreshRateSeconds}
        saveIntervalSeconds={60}
        enableHighAccuracy={true}
        minDistanceMeters={0}
        timeout={10000}
        maxPoints={5760}
        state={{value: {data: null}, meta: {errors: []}} as never}
        setFieldData={vi.fn()}
        setFieldAnnotation={vi.fn()}
        addAttachment={vi.fn(async () => '')}
        removeAttachment={vi.fn()}
        handleBlur={vi.fn()}
        trigger={{commit: vi.fn(async () => undefined)}}
        config={
          {
            mode: 'full',
            recordId: 'rec-1',
            mapConfig: () => ({}),
            taskContext: {recordId: 'rec-1', formId: 'Form'},
          } as never
        }
      />
    );
    render(
      <BackgroundTaskProvider projectId="proj-1" mode="full" store={store}>
        {trackField('survey', 2)}
        {trackField('fence', 4)}
      </BackgroundTaskProvider>
    );

    // Survey samples at 0, 2 and 4 seconds
    await act(async () => {
      fireEvent.click(screen.getByRole('button', {name: 'Start survey'}));
      await vi.advanceTimersByTimeAsync(4500);
    });
    expect(getFix).toHaveBeenCalledTimes(3);

    // The fence waits for a new fix, not the survey's half-second-old one
    await act(async () => {
      fireEvent.click(screen.getByRole('button', {name: 'Start fence'}));
      await vi.advanceTimersByTimeAsync(0);
    });
    const active = getActiveTasks(store);
    expect(active).toHaveLength(2);
    expect(active.find(t => t.fieldId === 'fence')?.meta).toMatchObject({
      pointCount: 0,
    });

    // It samples from the survey's watch, at 6 and 10 seconds
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6000);
    });
    expect(watchPosition).toHaveBeenCalledTimes(1);
    expect(getCurrentPosition).not.toHaveBeenCalled();

    const fence = getActiveTasks(store).find(t => t.fieldId === 'fence')!;
    await act(async () => {
      await store.stopTask(fence.id);
    });
    expect(getTask(store, fence.id)?.status).toBe('completed');
    expect(saved.fence!.properties.points.map(p => p.timestamp)).toEqual([
      4000, 6000,
    ]);

    // Stopping the fence leaves the survey recording
    const [survey] = getActiveTasks(store);
    expect(survey.fieldId).toBe('survey');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
      await store.stopTask(survey.id);
    });
    expect(saved.survey!.properties.points.map(p => p.timestamp)).toEqual([
      1000, 2000, 3000, 4000, 5000, 6000, 7000,
    ]);
    expect(saved.fence!.properties.pointCount).toBe(2);
  });

  it('continues a saved track, and saves on pause and when the app goes to the background', async () => {
    let fixes = 0;
    getFix.mockImplementation(async () => {
      fixes += 1;
      return makePosition(151.2 + fixes / 1000, -33.86, 10_000 + fixes * 1000);
    });
    const earlier = [
      {timestamp: 1000, longitude: 151.199, latitude: -33.86},
      {timestamp: 2000, longitude: 151.2, latitude: -33.86},
    ] as GPSTrackFeature['properties']['points'];
    let saved = buildGPSTrackGeoJSON({
      samples: earlier,
      startedAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:02.000Z',
      refreshRateSeconds: 2,
      saveIntervalSeconds: 600,
    });
    const store = new BackgroundTaskStore({projectId: 'proj-1', mode: 'full'});
    store.registerFormSession({
      projectId: 'proj-1',
      recordId: 'rec-1',
      formId: 'Form',
      mode: 'parent',
      activeUser: 'surveyor',
      getWorkingRevisionId: () => 'rev-1',
      hasCreatedWorkingRevision: () => true,
      getFieldEntry: () => ({data: saved}),
      updateFieldData: (_fieldId, updater) => {
        saved = updater(saved) as GPSTrackFeature | null;
      },
      addAttachment: vi.fn(async () => 'unused'),
      flushSave: async () => undefined,
    });
    render(
      <BackgroundTaskProvider projectId="proj-1" mode="full" store={store}>
        <GPSTrack
          name="track"
          fieldId="track"
          label="Track"
          required={false}
          disabled={false}
          refreshRateSeconds={2}
          saveIntervalSeconds={600}
          enableHighAccuracy={true}
          minDistanceMeters={0}
          timeout={10000}
          maxPoints={5760}
          state={{value: {data: saved}, meta: {errors: []}} as never}
          setFieldData={vi.fn()}
          setFieldAnnotation={vi.fn()}
          addAttachment={vi.fn(async () => '')}
          removeAttachment={vi.fn()}
          handleBlur={vi.fn()}
          trigger={{commit: vi.fn(async () => undefined)}}
          config={
            {
              mode: 'full',
              recordId: 'rec-1',
              mapConfig: () => ({}),
              taskContext: {recordId: 'rec-1', formId: 'Form'},
            } as never
          }
        />
      </BackgroundTaskProvider>
    );
    const savedTimes = () => saved!.properties.points.map(p => p.timestamp);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', {name: 'Continue Track'}));
      await vi.advanceTimersByTimeAsync(2500);
    });
    await act(async () => {
      await store.emitAppEvent('app:background');
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(savedTimes()).toEqual([1000, 2000, 11_000, 12_000]);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
      fireEvent.click(screen.getByRole('button', {name: 'Pause'}));
      await vi.advanceTimersByTimeAsync(10_000);
    });
    // Saved on pause, with nothing recorded after it
    expect(savedTimes()).toEqual([1000, 2000, 11_000, 12_000, 13_000]);

    const [task] = getActiveTasks(store);
    await act(async () => {
      await store.stopTask(task.id);
    });
    // The running distance total matches adding up the whole track
    expect(saved!.properties.startedAt).toBe('2026-01-01T00:00:00.000Z');
    expect(saved!.properties.totalDistanceMeters).toBeCloseTo(
      computeTrackDistanceMeters(saved!.properties.points),
      1
    );
  });

  /** Renders a track on an open form that saves with `flushSave`. */
  function renderTrack(
    flushSave: () => Promise<void>,
    {
      maxPoints,
      deploymentMax,
      initial = null,
    }: {
      maxPoints?: number;
      deploymentMax?: number;
      initial?: GPSTrackFeature | null;
    } = {}
  ) {
    let saved = initial;
    const setFieldData = vi.fn();
    const store = new BackgroundTaskStore({projectId: 'proj-1', mode: 'full'});
    store.registerFormSession({
      projectId: 'proj-1',
      recordId: 'rec-1',
      formId: 'Form',
      mode: 'parent',
      activeUser: 'surveyor',
      getWorkingRevisionId: () => 'rev-1',
      hasCreatedWorkingRevision: () => true,
      getFieldEntry: () => ({data: saved}),
      updateFieldData: (_fieldId, updater) => {
        saved = updater(saved) as GPSTrackFeature | null;
      },
      addAttachment: vi.fn(async () => 'unused'),
      flushSave,
    });
    render(
      <BackgroundTaskProvider projectId="proj-1" mode="full" store={store}>
        <TaskAlertHost />
        <GPSTrack
          name="track"
          fieldId="track"
          label="Track"
          required={false}
          disabled={false}
          refreshRateSeconds={2}
          saveIntervalSeconds={5}
          enableHighAccuracy={true}
          minDistanceMeters={0}
          timeout={10000}
          maxPoints={maxPoints as number}
          state={{value: {data: initial}, meta: {errors: []}} as never}
          setFieldData={setFieldData}
          setFieldAnnotation={vi.fn()}
          addAttachment={vi.fn(async () => '')}
          removeAttachment={vi.fn()}
          handleBlur={vi.fn()}
          trigger={{commit: vi.fn(async () => undefined)}}
          config={
            {
              mode: 'full',
              recordId: 'rec-1',
              gpsTrackMaxPoints: deploymentMax,
              mapConfig: () => ({}),
              taskContext: {recordId: 'rec-1', formId: 'Form'},
            } as never
          }
        />
      </BackgroundTaskProvider>
    );
    return {
      store,
      setFieldData,
      savedPoints: () => saved?.properties.pointCount,
    };
  }

  it('keeps warning about a failed save until one works, including while paused', async () => {
    let fixes = 0;
    getFix.mockImplementation(async () => {
      fixes += 1;
      return makePosition(151.2 + fixes / 1000, -33.86, fixes * 1000);
    });
    const flushSave = vi.fn(async () => undefined);
    const {store} = renderTrack(flushSave);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', {name: 'Start GPS Track'}));
      await vi.advanceTimersByTimeAsync(0);
    });

    flushSave.mockRejectedValue(new Error('disk full'));
    // The save at 5s fails, then the fix at 6s works
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6500);
    });
    expect(store.getSnapshots()[0]).toMatchObject({
      status: 'degraded',
      degradedReason: expect.stringContaining('Auto-save delayed'),
    });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', {name: 'Pause'}));
      await vi.advanceTimersByTimeAsync(0);
    });
    flushSave.mockResolvedValue(undefined);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(store.getSnapshots()[0]).toMatchObject({
      status: 'paused',
      degradedReason: null,
      meta: {unsavedPoints: 0},
    });
  });

  it('drops a fix that arrives after pausing, and takes a new one on resuming', async () => {
    getFix.mockResolvedValueOnce(makePosition(151.2, -33.86, 1000));
    const {store, savedPoints} = renderTrack(async () => undefined);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', {name: 'Start GPS Track'}));
      await vi.advanceTimersByTimeAsync(0);
    });

    let deliverFix!: (position: unknown) => void;
    getFix.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          deliverFix = resolve;
        })
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
      fireEvent.click(screen.getByRole('button', {name: 'Pause'}));
      deliverFix(makePosition(151.3, -33.86, 2000));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(store.getSnapshots()[0].meta).toMatchObject({pointCount: 1});

    getFix.mockResolvedValue(makePosition(151.4, -33.86, 3000));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', {name: 'Resume'}));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(store.getSnapshots()[0].meta).toMatchObject({pointCount: 2});
    await act(async () => {
      await store.stopTask(store.getSnapshots()[0].id);
    });
    expect(savedPoints()).toBe(2);
  });

  const mockMovingFixes = () => {
    let fixes = 0;
    getFix.mockImplementation(async () => {
      fixes += 1;
      return makePosition(151.2 + fixes / 1000, -33.86, fixes * 1000);
    });
  };

  const startTrack = async () => {
    await act(async () => {
      fireEvent.click(screen.getByRole('button', {name: 'Start GPS Track'}));
      await vi.advanceTimersByTimeAsync(0);
    });
  };

  const click = (name: string) =>
    act(async () => {
      fireEvent.click(screen.getByRole('button', {name}));
      await vi.advanceTimersByTimeAsync(0);
    });

  const wait = (ms: number) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });

  const emit = (
    store: BackgroundTaskStore,
    event: 'app:foreground' | 'app:background'
  ) =>
    act(async () => {
      // The browser and the device both report it
      await store.emitAppEvent(event);
      await store.emitAppEvent(event);
      await vi.advanceTimersByTimeAsync(0);
    });

  it('says when it is waiting for a signal, until a fix comes', async () => {
    mockMovingFixes();
    const {store} = renderTrack(async () => undefined);
    await startTrack();
    expect(store.getSnapshots()[0].typeBadge?.label).toBe('GPS track');

    getFix.mockRejectedValueOnce(new Error('unavailable'));
    await wait(2000);
    expect(store.getSnapshots()[0]).toMatchObject({
      status: 'degraded',
      degradedReason: 'Waiting for GPS signal…',
      meta: {pointCount: 1, permissionError: false},
    });

    await wait(2000);
    expect(store.getSnapshots()[0]).toMatchObject({
      status: 'running',
      degradedReason: null,
      meta: {pointCount: 2},
    });
    expect(watches.size).toBe(1);
  });

  it('fails when location is refused at the start, and lets go of the device', async () => {
    getFix.mockRejectedValue({message: 'Location permission was denied.'});
    const {store} = renderTrack(async () => undefined);
    await startTrack();
    expect(store.getSnapshots()[0]).toMatchObject({
      status: 'failed',
      error: 'Location permission denied.',
      meta: {permissionError: true},
    });
    await wait(120_000);
    expect(watchPosition).toHaveBeenCalledTimes(1);
    expect(watches.size).toBe(0);
  });

  it('recovers by itself on returning to the app', async () => {
    mockMovingFixes();
    const {store} = renderTrack(async () => undefined);
    await startTrack();
    await emit(store, 'app:background');
    // The device stops giving fixes while the app is away
    getFix.mockImplementation(() => new Promise(() => {}));
    await wait(60_000);
    expect(store.getSnapshots()[0]).toMatchObject({
      status: 'degraded',
      meta: {pointCount: 1},
    });

    getFix.mockReset();
    getFix.mockImplementation(async () =>
      makePosition(151.4 + Date.now() / 1e13, -33.86, Date.now())
    );
    const startsBefore = watchPosition.mock.calls.length;
    await emit(store, 'app:foreground');
    expect(watchPosition).toHaveBeenCalledTimes(startsBefore + 1);
    expect(watches.size).toBe(1);
    expect(store.getSnapshots()[0]).toMatchObject({
      status: 'running',
      degradedReason: null,
      meta: {pointCount: 2},
    });
    await wait(2000);
    expect(store.getSnapshots()[0].meta).toMatchObject({pointCount: 3});
  });

  it('stays paused on returning to the app', async () => {
    mockMovingFixes();
    const {store} = renderTrack(async () => undefined);
    await startTrack();
    await click('Pause');
    expect(watches.size).toBe(0);

    await emit(store, 'app:background');
    await wait(5000);
    await emit(store, 'app:foreground');
    await wait(60_000);
    expect(watchPosition).toHaveBeenCalledTimes(1);
    expect(store.getSnapshots()[0]).toMatchObject({
      status: 'paused',
      meta: {pointCount: 1, isPaused: true},
    });

    await click('Resume');
    expect(store.getSnapshots()[0].meta).toMatchObject({pointCount: 2});
  });

  it('warns before the point limit, then stops, saves and says so', async () => {
    mockMovingFixes();
    const {store, savedPoints} = renderTrack(async () => undefined, {
      maxPoints: 20,
    });
    await startTrack();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000 * 16);
    });
    expect(screen.queryByRole('alertdialog')).toBeNull();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    const warning = screen.getByRole('alertdialog');
    expect(warning).toHaveTextContent('GPS track almost full');
    expect(warning).toHaveTextContent('18 of 20 points');
    expect(warning).toHaveTextContent('In 4 sec or more');
    fireEvent.click(screen.getByRole('button', {name: 'Keep recording'}));
    expect(getActiveTasks(store)).toHaveLength(1);

    // Not warned again at 19 points
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(screen.queryByRole('alertdialog')).toBeNull();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
    });
    expect(savedPoints()).toBe(20);
    expect(getActiveTasks(store)).toHaveLength(0);
    expect(screen.getByRole('alertdialog')).toHaveTextContent(
      'GPS recording stopped'
    );
    fireEvent.click(screen.getByRole('button', {name: 'OK'}));
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('can stop from the warning, and replaces a warning left on screen', async () => {
    mockMovingFixes();
    const {store, savedPoints} = renderTrack(async () => undefined, {
      maxPoints: 20,
    });
    await startTrack();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000 * 17);
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', {name: 'Stop & save now'}));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(savedPoints()).toBe(18);
    expect(store.getAlerts()).toEqual([]);

    await startTrack();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000 * 25);
    });
    expect(store.getAlerts().map(a => a.title)).toEqual([
      'GPS recording stopped',
    ]);
  });

  it('offers to save again when the save at the limit fails', async () => {
    mockMovingFixes();
    const flushSave = vi.fn(async () => undefined);
    const {store} = renderTrack(flushSave, {maxPoints: 10});
    await startTrack();
    flushSave.mockRejectedValue(new Error('disk full'));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000 * 10);
    });
    expect(screen.getByRole('alertdialog')).toHaveTextContent(
      'could not be saved'
    );

    flushSave.mockResolvedValue(undefined);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', {name: 'Try saving again'}));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(store.getSnapshots()[0].status).toBe('completed');
    expect(store.getAlerts()).toEqual([]);
  });

  it('will not record over a full track, and confirms before removing it', () => {
    const initial = buildGPSTrackGeoJSON({
      samples: Array.from(
        {length: 10},
        (_, i) =>
          ({timestamp: i, longitude: 151 + i / 1000, latitude: -33}) as never
      ),
      startedAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      refreshRateSeconds: 5,
      saveIntervalSeconds: 30,
    });
    const {setFieldData} = renderTrack(async () => undefined, {
      maxPoints: 10,
      initial,
    });
    expect(screen.queryByRole('button', {name: /Start|Continue/})).toBeNull();
    expect(screen.getByText(/remove it first/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', {name: 'Remove Track'}));
    expect(screen.getByRole('alertdialog')).toHaveTextContent(
      'deletes all 10 points'
    );
    fireEvent.click(screen.getByRole('button', {name: 'Keep track'}));
    expect(setFieldData).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', {name: 'Remove Track'}));
    fireEvent.click(screen.getByRole('button', {name: 'Remove track'}));
    expect(setFieldData).toHaveBeenCalledWith(null);
  });

  it('stops at the deployment cap when the field allows more', async () => {
    mockMovingFixes();
    const {savedPoints} = renderTrack(async () => undefined, {
      maxPoints: 100,
      deploymentMax: 10,
    });
    await startTrack();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000 * 20);
    });
    expect(savedPoints()).toBe(10);
    expect(screen.getByRole('alertdialog')).toHaveTextContent(
      'limit of 10 points'
    );
  });

  it('formats durations', () => {
    expect([45, 2880, 3600, 4800].map(formatDuration)).toEqual([
      '45 sec',
      '48 min',
      '1 hr',
      '1 hr 20 min',
    ]);
  });

  it('accepts a saved track, and rejects other values', () => {
    const schema = gpsTrackFieldSpec.fieldDataSchemaFunction!({
      required: true,
    } as never);
    const track = buildGPSTrackGeoJSON({
      samples: [{timestamp: 1000, longitude: 151.2, latitude: -33.86} as never],
      startedAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      refreshRateSeconds: 5,
      saveIntervalSeconds: 30,
    });
    expect(schema.safeParse(track).success).toBe(true);
    expect(schema.safeParse(null).success).toBe(false);
    expect(schema.safeParse({type: 'Feature'}).success).toBe(false);
  });
});
