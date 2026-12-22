// SPDX-License-Identifier: Apache-2.0
import '@testing-library/jest-dom/vitest';
import {haversineMeters} from '../../../geo';
import {act, fireEvent, render, screen} from '@testing-library/react';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {
  BackgroundTaskProvider,
  BackgroundTaskStore,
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
  shouldAcceptSample,
} from './trackUtils';

const {getCurrentPosition} = vi.hoisted(() => ({
  getCurrentPosition: vi.fn(),
}));

vi.mock('@capacitor/geolocation', () => ({
  Geolocation: {
    getCurrentPosition,
  },
}));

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
    vi.clearAllMocks();
    locationSource.reset();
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
    getCurrentPosition.mockImplementation(async () => {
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
    expect(getCurrentPosition).toHaveBeenCalledTimes(1);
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
    getCurrentPosition.mockImplementation(async () => {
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
    expect(getCurrentPosition).toHaveBeenCalledTimes(3);
  });

  it('stops straight away when asked before the first fix arrives', async () => {
    let deliverFix!: (position: unknown) => void;
    getCurrentPosition.mockImplementation(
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
    expect(getCurrentPosition).toHaveBeenCalledTimes(1);
    expect(
      screen.getByRole('button', {name: 'Start GPS Track'})
    ).toBeInTheDocument();
  });

  it('records overlapping tracks that share fixes and stop independently', async () => {
    let fixes = 0;
    getCurrentPosition.mockImplementation(async () => {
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
    expect(getCurrentPosition).toHaveBeenCalledTimes(3);

    // The fence starts from a new fix, not the survey's half-second-old one
    await act(async () => {
      fireEvent.click(screen.getByRole('button', {name: 'Start fence'}));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(getCurrentPosition).toHaveBeenCalledTimes(4);
    expect(getActiveTasks(store)).toHaveLength(2);

    // Then it adds no requests of its own: at 8.5s it reuses the 8s fix
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4200);
    });
    expect(getCurrentPosition).toHaveBeenCalledTimes(6);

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
      1000, 2000, 3000, 5000, 6000, 7000,
    ]);
    expect(saved.fence!.properties.pointCount).toBe(2);
  });

  it('continues a saved track, and saves on pause and when the app goes to the background', async () => {
    let fixes = 0;
    getCurrentPosition.mockImplementation(async () => {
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
