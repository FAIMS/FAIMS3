// SPDX-License-Identifier: Apache-2.0

/*
 * Filename: resolveComputedValues.ts
 * Description:
 *   Resolves a record's computed and aggregate field values at read time,
 *   so a value follows its inputs when a parent or linked record changes
 *   after the record's last save.
 */

import {
  ExprValue,
  fieldIdsForViewset,
  getHridFieldMap,
  isMetadataRef,
  isParentRef,
  isRelatedRef,
  splitRelatedReference,
  ValuesObject,
} from '../uiSpecification';
import {
  aggregateRelationFieldId,
  aggregateRelationFields,
} from './aggregateFields';
import {isComputedFieldName} from './computedFields';
import {runDerivedFieldPasses} from './derivedFieldPasses';
import {
  DerivedReadCache,
  DerivedReadEngine,
} from '../databaseEngine/derivedRead';
import {resolveAggregateRecords} from './resolveAggregateRecords';
import {resolveParentValues} from './resolveParentValues';
import {linkedRecordId, resolveRelatedValues} from './resolveRelatedValues';

/**
 * Records whose aggregates are being resolved, per run. A linked record
 * that reads back through one of them gets its stored aggregate values,
 * which ends the loop after one pass.
 */
const aggregating = new WeakMap<DerivedReadCache, Set<string>>();

/**
 * Evaluates the computed and aggregate fields of one record against its
 * current inputs.
 *
 * Reads the parent or linked records only when an expression in the form
 * references them, and the records an aggregate reads only when the form
 * has aggregate fields. A field whose inputs could not be read keeps its
 * stored value: a parent or linked record that has not synced yet must not
 * blank it.
 *
 * @param values The record's raw stored values
 * @param parents The record's parent links, when the caller already holds them; an empty list means the record has no parent
 * @param metadataValues Notebook metadata; omitted leaves _METADATA fields stored
 * @param derivedDepth Hops already resolved to reach this record
 * @param derivedCache Records already resolved in this list or export run
 * @returns Computed and aggregate values that differ from the stored ones,
 * keyed by field
 */
export const resolveComputedValues = async ({
  engine,
  recordId,
  formId,
  values,
  parents,
  metadataValues,
  derivedDepth = 0,
  derivedCache,
}: {
  engine: DerivedReadEngine;
  recordId: string;
  formId: string;
  values: ValuesObject;
  parents?: ReadonlyArray<{recordId: string}>;
  metadataValues?: Record<string, string>;
  derivedDepth?: number;
  derivedCache?: DerivedReadCache;
}): Promise<Record<string, ExprValue | null>> => {
  const uiSpecification = engine.uiSpec;

  // Compiled references of each computed field in this form.
  const refsByField = new Map<string, string[]>();
  for (const fieldId of fieldIdsForViewset(uiSpecification, formId)) {
    const field = uiSpecification.fields[fieldId];
    if (field?.expressionRefs && isComputedFieldName(field['component-name'])) {
      refsByField.set(fieldId, field.expressionRefs);
    }
  }
  // Relation fields the form's aggregate fields read through.
  const aggregateRelations = aggregateRelationFields({uiSpecification, formId});
  if (refsByField.size === 0 && aggregateRelations.size === 0) {
    return {};
  }

  const allRefs = Array.from(refsByField.values()).flat();
  // The caller read the record's revision and it names no parent: a real
  // blank, unlike a parent that could not be read.
  const hasNoParent = parents !== undefined && parents.length === 0;
  const [parentValues, relatedValues] = await Promise.all([
    allRefs.some(isParentRef) && !hasNoParent
      ? resolveParentValues({
          engine,
          recordId,
          formId,
          parents,
          derivedDepth: derivedDepth + 1,
          derivedCache,
        })
      : null,
    allRefs.some(isRelatedRef)
      ? resolveRelatedValues({
          engine,
          values,
          formId,
          derivedDepth: derivedDepth + 1,
          derivedCache,
        })
      : {},
  ]);

  // Runs after the reads above so every read made while this record is
  // marked finishes before the mark is lifted.
  let aggregateRecords: Record<string, ValuesObject[]> = {};
  if (aggregateRelations.size > 0) {
    // Linked records share this run's reads, so a parent they all reference
    // is read once.
    const cache: DerivedReadCache = derivedCache ?? new Map();
    const inFlight = aggregating.get(cache) ?? new Set<string>();
    aggregating.set(cache, inFlight);
    if (!inFlight.has(recordId)) {
      inFlight.add(recordId);
      const before = cache.get(recordId);
      try {
        aggregateRecords = await resolveAggregateRecords({
          engine,
          values,
          formId,
          derivedDepth: derivedDepth + 1,
          derivedCache: cache,
        });
      } finally {
        inFlight.delete(recordId);
        // A read of this record made meanwhile holds its stored aggregates.
        if (cache.get(recordId) !== before) cache.delete(recordId);
      }
    }
  }

  // Templated strings stay as stored on read
  const {updates} = runDerivedFieldPasses({
    values,
    uiSpecification,
    formId,
    context: {
      parentValues: parentValues ?? undefined,
      relatedValues,
      aggregateRecords,
      metadataValues,
    },
    templated: false,
  });

  // Whether a reference's source could not be read. A link field with no
  // link is a real blank, not a failed read.
  const unresolved = (ref: string): boolean => {
    if (isParentRef(ref)) return parentValues === null && !hasNoParent;
    if (isMetadataRef(ref)) return metadataValues === undefined;
    if (!isRelatedRef(ref)) return false;
    const relFieldId = splitRelatedReference(ref)?.relFieldId;
    return (
      relFieldId !== undefined &&
      linkedRecordId(values[relFieldId]) !== null &&
      !(relFieldId in relatedValues)
    );
  };
  // Walk in evaluation order so a field that reads an unresolved computed
  // field is unresolved too, and keeps its stored value with it.
  const rank = (fieldId: string) =>
    uiSpecification.fields[fieldId]?.expressionOrder ?? Number.MAX_SAFE_INTEGER;
  // An aggregate whose linked records were not read keeps its stored value,
  // and so does a computed field that reads it.
  const unresolvedFields = new Set<string>();
  for (const fieldId of fieldIdsForViewset(uiSpecification, formId)) {
    const relationFieldId = aggregateRelationFieldId(
      uiSpecification.fields[fieldId]
    );
    if (
      relationFieldId !== null &&
      aggregateRelations.has(relationFieldId) &&
      !(relationFieldId in aggregateRecords)
    ) {
      unresolvedFields.add(fieldId);
    }
  }
  for (const [fieldId, refs] of Array.from(refsByField).sort(
    ([a], [b]) => rank(a) - rank(b)
  )) {
    if (refs.some(ref => unresolved(ref) || unresolvedFields.has(ref))) {
      unresolvedFields.add(fieldId);
      delete updates[fieldId];
    }
  }
  return updates;
};

/**
 * Applies resolved computed values to a record hydrated outside the engine
 * (record lists, exports), which holds raw values keyed by field.
 */
export const applyComputedValues = async <
  R extends {
    record_id: string;
    type: string;
    data?: ValuesObject;
    hrid?: string | null;
  },
>({
  engine,
  record,
  metadataValues,
  derivedCache,
}: {
  engine: DerivedReadEngine;
  record: R;
  metadataValues?: Record<string, string>;
  derivedCache?: DerivedReadCache;
}): Promise<R> => {
  if (!record.data) {
    return record;
  }
  const updates = await resolveComputedValues({
    engine,
    recordId: record.record_id,
    formId: record.type,
    values: record.data,
    metadataValues,
    derivedCache,
  });
  if (Object.keys(updates).length === 0) {
    return record;
  }
  const data = {...record.data, ...updates};
  // The HRID follows its field; a blank falls back to the record ID.
  const hridFieldName = getHridFieldMap(engine.uiSpec)[record.type];
  if (hridFieldName === undefined || !(hridFieldName in updates)) {
    return {...record, data};
  }
  const hrid = updates[hridFieldName];
  return {
    ...record,
    data,
    hrid: typeof hrid === 'string' && hrid !== '' ? hrid : record.record_id,
  };
};
