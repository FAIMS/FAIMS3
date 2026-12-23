// SPDX-License-Identifier: Apache-2.0
/**
 * An open form reads the records its aggregate fields aggregate over, and the
 * derived-field passes compute the aggregates and the fields that read them.
 */
import {
  compileUiSpecConditionals,
  CompiledUiSpecModel,
  UiSpecModel,
} from '@faims3/data-model';
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen, waitFor} from '@testing-library/react';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {RELATED_HYDRATION_QUERY_KEY} from '../../rendering/fields/view/specialised/RelatedRecord';
import {
  EditableFormManager,
  type EditableFormManagerHandle,
} from './EditableFormManager';

vi.mock('@capacitor/core', () => ({
  Capacitor: {getPlatform: () => 'web'},
}));

const meta = {
  annotation: {include: false, label: 'annotation'},
  uncertainty: {include: false, label: 'uncertainty'},
};

// `name` is the field's ID: the form binds each field's state by it.
const field = (
  name: string,
  componentName: string,
  typeReturned: string,
  parameters: Record<string, unknown> = {}
) => ({
  'component-namespace': 'faims-custom',
  'component-name': componentName,
  'type-returned': typeReturned,
  'component-parameters': {label: name, name, required: false, ...parameters},
  validationSchema: [],
  initialValue: null,
  meta,
  condition: null,
  persistent: false,
});

// The relation is hidden so the test renders only the derived fields; form
// state still carries its links.
const uiSpec = (): CompiledUiSpecModel => {
  const spec = {
    fields: {
      readings: field(
        'readings',
        'RelatedRecordSelector',
        'faims-core::Relationship',
        {
          related_type: 'READING',
          relation_type: 'faims-core::Child',
          multiple: true,
          hidden: true,
        }
      ),
      'mean-depth': field(
        'mean-depth',
        'AggregateField',
        'faims-core::Number',
        {
          relationFieldId: 'readings',
          childFieldId: 'depth',
          aggregate: 'mean',
        }
      ),
      'depth-plus': field(
        'depth-plus',
        'ComputedNumber',
        'faims-core::Number',
        {expression: '{mean-depth} + 1'}
      ),
      depth: field('depth', 'NumberField', 'faims-core::Number'),
    },
    views: {
      'FORM-v1': {
        label: 'Form',
        fields: ['readings', 'mean-depth', 'depth-plus'],
      },
      'READING-v1': {label: 'Reading', fields: ['depth']},
    },
    viewsets: {
      FORM: {label: 'Form', views: ['FORM-v1']},
      READING: {label: 'Reading', views: ['READING-v1']},
    },
    visible_types: ['FORM', 'READING'],
  } as unknown as UiSpecModel;
  compileUiSpecConditionals(spec);
  return spec as CompiledUiSpecModel;
};

const hydrated = {
  hrid: 'REC-1',
  record: {_id: 'rec-1', formId: 'FORM', type: 'FORM'},
  revision: {_id: 'rev-1', deleted: false, relationship: {parent: []}},
  created: new Date(0).toISOString(),
  createdBy: 'tester',
};

type Reading = {depth: number; deleted?: boolean};
let readings: Record<string, Reading>;

beforeEach(() => {
  readings = {r1: {depth: 10}, r2: {depth: 14}};
});

/** Renders the manager over the stub readings with stale derived values. */
const renderManager = () => {
  const updateRevision = vi.fn(
    async (_args: {update: Record<string, {data: unknown}>}) => undefined
  );
  const dataEngine = {
    uiSpec: uiSpec(),
    form: {
      createRevision: vi.fn(async () => ({_id: 'rev-2'})),
      updateRevision,
      stampUpdatedAtIfNewer: vi.fn(async () => undefined),
      getExistingFormData: vi.fn(async ({recordId}: {recordId: string}) => {
        const reading = readings[recordId];
        if (!reading) throw new Error('not synced');
        return {
          formId: 'READING',
          data: {depth: {data: reading.depth}},
          context: {revision: {deleted: reading.deleted === true}},
        };
      }),
    },
    hydrated: {getHydratedRecord: vi.fn(async () => hydrated)},
  };
  const queryClient = new QueryClient({
    defaultOptions: {queries: {retry: false}},
  });
  let handle: EditableFormManagerHandle | undefined;

  render(
    <QueryClientProvider client={queryClient}>
      <EditableFormManager
        recordId="rec-1"
        activeUser="tester"
        revisionId="rev-1"
        formId="FORM"
        mode="parent"
        existingRecord={hydrated as never}
        initialData={{
          readings: {
            data: [{record_id: 'r1'}, {record_id: 'r2'}, {record_id: 'r3'}],
          },
          'mean-depth': {data: 99},
          'depth-plus': {data: 999},
        }}
        navigationContext={{mode: 'root'}}
        onReady={h => {
          handle = h;
        }}
        config={
          {
            mode: 'full',
            layout: 'inline',
            platform: 'web',
            mapConfig: () => ({}),
            recordId: 'rec-1',
            projectId: 'project-1',
            decodedToken: {globalRoles: [], resourceRoles: []},
            dataEngine: () => dataEngine,
            attachmentEngine: () => ({
              storeAttachmentFromBlob: vi.fn(),
              loadAttachmentAsBlob: vi.fn(),
            }),
            recordMode: 'parent',
            navigation: {
              toRecord: vi.fn(),
              getToRecordLink: () => '/record',
              navigateToLink: vi.fn(),
              navigateToRecordList: {label: 'Back', navigate: vi.fn()},
              navigateToViewRecord: vi.fn(),
            },
            appName: 'test-app',
            user: 'tester',
          } as never
        }
      />
    </QueryClientProvider>
  );

  return {updateRevision, queryClient, handle: () => handle!};
};

describe('EditableFormManager with an aggregate field', () => {
  it('keeps the stored values while a linked record cannot be read', async () => {
    // r3 is linked but has not synced.
    const {updateRevision, handle} = renderManager();
    await screen.findByDisplayValue('99');
    await handle().flushSave();
    expect(screen.getByDisplayValue('999')).toBeInstanceOf(HTMLInputElement);
    expect(updateRevision).not.toHaveBeenCalled();
  });

  it('computes the aggregate and the field that reads it on open', async () => {
    readings.r3 = {depth: 12};
    renderManager();
    // Mean of 10, 14 and 12, replacing the stale 99 and 999.
    await screen.findByDisplayValue('12');
    expect(screen.getByDisplayValue('13')).toBeInstanceOf(HTMLInputElement);
  });

  it('saves the values it computed', async () => {
    readings.r3 = {depth: 12};
    const {updateRevision, handle} = renderManager();
    await screen.findByDisplayValue('12');
    await handle().flushSave();
    expect(updateRevision).toHaveBeenCalledTimes(1);
    const {update} = updateRevision.mock.calls[0][0];
    expect(update['mean-depth'].data).toBe(12);
    expect(update['depth-plus'].data).toBe(13);
  });

  it('leaves a deleted linked record out', async () => {
    readings.r1.depth = 20;
    readings.r3 = {depth: 99, deleted: true};
    renderManager();
    // Mean of 20 and 14.
    await screen.findByDisplayValue('17');
  });

  it('follows a linked record that changes while the form is open', async () => {
    readings.r3 = {depth: 12};
    const {queryClient} = renderManager();
    await screen.findByDisplayValue('12');

    // The Related Records field invalidates these queries after a change.
    readings.r3 = {depth: 12, deleted: true};
    readings.r2.depth = 20;
    await queryClient.invalidateQueries({
      queryKey: RELATED_HYDRATION_QUERY_KEY,
    });

    await waitFor(() =>
      expect(screen.getByDisplayValue('15')).toBeInstanceOf(HTMLInputElement)
    );
    expect(screen.getByDisplayValue('16')).toBeInstanceOf(HTMLInputElement);
  });
});
