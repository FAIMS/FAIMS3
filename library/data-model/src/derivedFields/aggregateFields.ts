// SPDX-License-Identifier: Apache-2.0

/*
 * Filename: aggregateFields.ts
 * Description:
 *   Aggregate field evaluation: reduces a number field on the records linked
 *   through a Related Records field (Child or Linked, single or multiple) to
 *   one value. Pure, so the form and the read-time resolver share it; the
 *   linked records arrive through the record context (see
 *   resolveAggregateRecords).
 */

import {z} from 'zod';
import {
  FieldDefinition,
  fieldIdsForViewset,
  RELATED_RECORD_SELECTOR,
  UiSpecModel,
  ValuesObject,
} from '../uiSpecification';
import {logWarn} from '../logging';
import {RecordContext} from './recordContext';
import {hasComputedValueChanged} from './valueUtils';

/** Component name of the aggregate field. */
export const AGGREGATE_FIELD_NAME = 'AggregateField';

/** Whether `field` is an aggregate field. */
export const isAggregateField = (field: FieldDefinition | undefined): boolean =>
  field?.['component-name'] === AGGREGATE_FIELD_NAME;

export const AGGREGATE_FUNCTIONS = [
  'mean',
  'min',
  'max',
  'sum',
  'first',
  'last',
  'count',
  'settled',
] as const;

export type AggregateFunction = (typeof AGGREGATE_FUNCTIONS)[number];

/** Functions that reduce the collected values without reading them as a sequence. */
export type ReduceFunction = Exclude<AggregateFunction, 'settled'>;

/** Functions whose result depends on the order the values are read in. */
export const ORDER_DEPENDENT_FUNCTIONS: readonly AggregateFunction[] = [
  'first',
  'last',
  'settled',
];

/** Display name of each function, shared by the form and the designer. */
export const AGGREGATE_LABELS: Record<AggregateFunction, string> = {
  mean: 'Mean (average)',
  min: 'Minimum',
  max: 'Maximum',
  sum: 'Sum',
  first: 'First record',
  last: 'Last record',
  count: 'Count of values',
  settled: 'First value that settled',
};

// Absent and empty both mean "not chosen".
const optionalFieldId = z
  .string()
  .optional()
  .transform(value => (value === '' ? undefined : value));

/**
 * The aggregate-specific `component-parameters` of an AggregateField. The
 * field component composes it with the base parameter schema, and the
 * aggregate pass parses stored parameters with it.
 */
export const AggregateParametersSchema = z.object({
  /** Related Records field on this form whose linked records are aggregated. */
  relationFieldId: z.string(),
  /** Field on the linked form supplying the values. */
  childFieldId: z.string(),
  /**
   * Field on the linked form the values are ordered by, ascending. Without
   * one the order is the order the records were linked in.
   */
  orderByFieldId: optionalFieldId,
  /** Field on this form holding the tolerance a settled aggregate reads. */
  toleranceFieldId: optionalFieldId,
  /**
   * The least distance in the ordering between the pair a settled aggregate
   * compares, in the ordering field's units (minutes for a date or datetime).
   */
  minimumOrderGap: z.number().min(0).optional(),
  aggregate: z.enum(AGGREGATE_FUNCTIONS),
});

export type AggregateParameters = z.infer<typeof AggregateParametersSchema>;

/** What a new AggregateField starts with. */
export const AGGREGATE_PARAMETER_DEFAULTS: z.input<
  typeof AggregateParametersSchema
> = {
  relationFieldId: '',
  childFieldId: '',
  aggregate: 'mean',
};

/**
 * Outcome of evaluating an aggregate. `values` is in link order, or in the
 * order `orderByFieldId` gives when one is named.
 *
 * - `relation-not-found` and `misconfigured`: the parameters do not describe
 *   an aggregate that can be evaluated. The field keeps its stored value.
 * - `unresolved`: the linked records could not be read. The field keeps its
 *   stored value.
 * - `awaiting-input`: a value read off this record is not entered yet. The
 *   result is blank.
 */
export type AggregateResolution =
  | {kind: 'relation-not-found'}
  | {kind: 'misconfigured'; reason: string}
  | {kind: 'unresolved'}
  | {kind: 'awaiting-input'; reason: string}
  | {kind: 'value'; result: number | null; values: number[]};

/** One record's contribution: the value, and the key it is ordered by. */
export interface OrderedValue {
  value: number;
  /** Absent when no ordering field is named. */
  order?: number;
}

/** Finite numbers and numeric strings; anything else is not a number. */
const toNumber = (raw: unknown): number | null => {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  if (typeof raw === 'string' && raw.trim() !== '') {
    const n = Number(raw);
    return Number.isFinite(n) ? n : null;
  }
  return null;
};

const total = (values: number[]): number => values.reduce((a, b) => a + b, 0);

/**
 * Reduces values with the given function. Null when there are no values,
 * except count, which is 0.
 */
export function aggregateValues({
  values,
  aggregate,
}: {
  values: number[];
  aggregate: ReduceFunction;
}): number | null {
  if (aggregate === 'count') return values.length;
  if (values.length === 0) return null;
  switch (aggregate) {
    case 'mean':
      return total(values) / values.length;
    case 'sum':
      return total(values);
    case 'min':
      return Math.min(...values);
    case 'max':
      return Math.max(...values);
    case 'first':
      return values[0];
    case 'last':
      return values[values.length - 1];
  }
}

/**
 * A stored value as a key to order by. A number orders by itself; a date or
 * datetime orders by minutes. Null when the value is neither.
 */
export const toOrderKey = (raw: unknown): number | null => {
  const asNumber = toNumber(raw);
  if (asNumber !== null) return asNumber;
  if (typeof raw !== 'string' || raw.trim() === '') return null;
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? null : parsed.getTime() / 60000;
};

/**
 * The first value within `tolerance` of an earlier one that is at least
 * `minimumGap` before it in the ordering. Takes the first such value so a
 * later value drifting out does not take a settled result away.
 *
 * @param ordered The collected values, earliest first
 * @returns The settled value, or null while nothing has settled
 */
export function settledValue({
  ordered,
  tolerance,
  minimumGap,
}: {
  ordered: OrderedValue[];
  tolerance: number;
  minimumGap: number;
}): number | null {
  for (let index = 1; index < ordered.length; index += 1) {
    const entry = ordered[index];
    if (entry.order === undefined) continue;
    // Compare with the latest earlier value far enough back, not the
    // neighbour, so recording more often cannot stop a value settling.
    let against: OrderedValue | undefined;
    for (let earlier = index - 1; earlier >= 0; earlier -= 1) {
      const candidate = ordered[earlier];
      if (
        candidate.order !== undefined &&
        entry.order - candidate.order >= minimumGap
      ) {
        against = candidate;
        break;
      }
    }
    if (against && Math.abs(entry.value - against.value) <= tolerance) {
      return entry.value;
    }
  }
  return null;
}

/** Target form of a Related Records field of any relation type, else null. */
export const getRelationTargetForm = (
  field: FieldDefinition | undefined
): string | null => {
  if (
    !field ||
    field['component-namespace'] !== RELATED_RECORD_SELECTOR.namespace ||
    field['component-name'] !== RELATED_RECORD_SELECTOR.name
  ) {
    return null;
  }
  const target = field['component-parameters']?.related_type;
  return typeof target === 'string' && target !== '' ? target : null;
};

/** Record IDs from a relation field value (single entry or array), deduplicated. */
export const linkedRecordIds = (raw: unknown): string[] => {
  const entries = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const ids: string[] = [];
  for (const entry of entries) {
    const id = (entry as {record_id?: unknown} | null)?.record_id;
    if (typeof id === 'string' && !ids.includes(id)) ids.push(id);
  }
  return ids;
};

/**
 * The relation field an aggregate field reads through, or null when `field`
 * is not an aggregate field or names none.
 */
export const aggregateRelationFieldId = (
  field: FieldDefinition | undefined
): string | null => {
  if (!isAggregateField(field)) return null;
  const params = AggregateParametersSchema.pick({
    relationFieldId: true,
  }).safeParse(field?.['component-parameters']);
  return params.success ? params.data.relationFieldId : null;
};

/**
 * The relation fields the aggregate fields of a form read through, each with
 * its target form. Fields with unreadable parameters or a relation field
 * that is not a Related Records field are left out.
 */
export const aggregateRelationFields = ({
  uiSpecification,
  formId,
}: {
  uiSpecification: UiSpecModel;
  formId: string;
}): Map<string, string> => {
  const relations = new Map<string, string>();
  for (const fieldId of fieldIdsForViewset(uiSpecification, formId)) {
    const relationFieldId = aggregateRelationFieldId(
      uiSpecification.fields[fieldId]
    );
    if (relationFieldId === null) continue;
    const targetForm = getRelationTargetForm(
      uiSpecification.fields[relationFieldId]
    );
    if (targetForm) relations.set(relationFieldId, targetForm);
  }
  return relations;
};

// A field's label for a message shown to whoever fills the form.
const fieldLabel = (uiSpec: UiSpecModel, fieldId: string): string => {
  const label = uiSpec.fields[fieldId]?.['component-parameters']?.label;
  return typeof label === 'string' && label !== '' ? label : fieldId;
};

/**
 * Evaluates one aggregate from linked records that are already read.
 *
 * Blank and non-numeric values are skipped. With an ordering field, a record
 * carrying no value for it is left out.
 *
 * @param parameters The field's parsed aggregate parameters
 * @param records Raw values of the live linked records in link order;
 * undefined when they could not be read
 * @param values This record's current values, supplying the tolerance
 */
export function evaluateAggregate({
  parameters,
  records,
  values,
  uiSpecification,
}: {
  parameters: AggregateParameters;
  records: ReadonlyArray<ValuesObject> | undefined;
  values: ValuesObject;
  uiSpecification: UiSpecModel;
}): AggregateResolution {
  const {
    relationFieldId,
    childFieldId,
    orderByFieldId,
    toleranceFieldId,
    minimumOrderGap = 0,
    aggregate,
  } = parameters;

  if (relationFieldId === '' || childFieldId === '') {
    return {
      kind: 'misconfigured',
      reason:
        'This aggregate needs both a related records field and a field on ' +
        'the linked form to read.',
    };
  }
  if (!getRelationTargetForm(uiSpecification.fields[relationFieldId])) {
    return {kind: 'relation-not-found'};
  }
  if (aggregate === 'settled' && orderByFieldId === undefined) {
    return {
      kind: 'misconfigured',
      reason: 'This aggregate needs a field to order the records by.',
    };
  }
  if (aggregate === 'settled' && toleranceFieldId === undefined) {
    return {
      kind: 'misconfigured',
      reason: 'This aggregate needs a field holding the tolerance.',
    };
  }
  if (records === undefined) {
    return {kind: 'unresolved'};
  }

  const collected: OrderedValue[] = [];
  for (const record of records) {
    const value = toNumber(record[childFieldId]);
    if (value === null) continue;
    if (orderByFieldId === undefined) {
      collected.push({value});
      continue;
    }
    const order = toOrderKey(record[orderByFieldId]);
    if (order !== null) collected.push({value, order});
  }
  const ordered =
    orderByFieldId === undefined
      ? collected
      : [...collected].sort((a, b) => a.order! - b.order!);
  const plain = ordered.map(entry => entry.value);

  if (aggregate !== 'settled') {
    return {
      kind: 'value',
      result: aggregateValues({values: plain, aggregate}),
      values: plain,
    };
  }

  const tolerance = toNumber(values[toleranceFieldId!]);
  if (tolerance === null) {
    return {
      kind: 'awaiting-input',
      reason: `This value settles once "${fieldLabel(
        uiSpecification,
        toleranceFieldId!
      )}" holds a number.`,
    };
  }
  return {
    kind: 'value',
    result: settledValue({ordered, tolerance, minimumGap: minimumOrderGap}),
    values: plain,
  };
}

/**
 * Evaluates one aggregate field of a form from the record context.
 *
 * @returns The resolution, or null when `fieldId` is not an aggregate field
 * or its parameters cannot be parsed
 */
export function resolveAggregateField({
  fieldId,
  values,
  uiSpecification,
  context,
}: {
  fieldId: string;
  values: ValuesObject;
  uiSpecification: UiSpecModel;
  context?: RecordContext;
}): AggregateResolution | null {
  const field = uiSpecification.fields[fieldId];
  if (!isAggregateField(field)) return null;
  const parameters = AggregateParametersSchema.safeParse(
    field['component-parameters']
  );
  if (!parameters.success) {
    logWarn(
      `${AGGREGATE_FIELD_NAME} "${fieldId}" has unreadable parameters.`,
      parameters.error
    );
    return null;
  }
  return evaluateAggregate({
    parameters: parameters.data,
    records: context?.aggregateRecords?.[parameters.data.relationFieldId],
    values,
    uiSpecification,
  });
}

/**
 * Recomputes every aggregate field in the given form from the linked records
 * in the record context (context.aggregateRecords).
 *
 * An aggregate that cannot be evaluated, or whose linked records were not
 * read, keeps its current value. A blank result and an aggregate awaiting an
 * input on this record both yield null.
 *
 * @param values Current values, supplying the tolerance of a settled aggregate
 * @returns Whether anything changed, and the new values keyed by field name
 */
export function recomputeAggregateFields({
  values,
  uiSpecification,
  formId,
  context,
}: {
  values: ValuesObject;
  uiSpecification: UiSpecModel;
  formId: string;
  context?: RecordContext;
}): {changes: boolean; updates: Record<string, number | null>} {
  let changes = false;
  const updates: Record<string, number | null> = {};

  for (const fieldId of fieldIdsForViewset(uiSpecification, formId)) {
    const resolution = resolveAggregateField({
      fieldId,
      values,
      uiSpecification,
      context,
    });
    if (
      resolution === null ||
      resolution.kind === 'relation-not-found' ||
      resolution.kind === 'misconfigured' ||
      resolution.kind === 'unresolved'
    ) {
      continue;
    }
    const result = resolution.kind === 'value' ? resolution.result : null;
    if (hasComputedValueChanged(values[fieldId], result)) {
      updates[fieldId] = result;
      changes = true;
    }
  }

  return {changes, updates};
}
