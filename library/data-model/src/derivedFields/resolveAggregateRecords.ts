// SPDX-License-Identifier: Apache-2.0

/*
 * Filename: resolveAggregateRecords.ts
 * Description:
 *   Reads the records linked through the Related Records fields that a
 *   form's aggregate fields aggregate over, for the aggregate pass (see
 *   aggregateFields.ts).
 */

import {ValuesObject} from '../uiSpecification';
import {logWarn} from '../logging';
import {
  DerivedReadCache,
  DerivedReadEngine,
} from '../databaseEngine/derivedRead';
import {aggregateRelationFields, linkedRecordIds} from './aggregateFields';

/**
 * Resolves the raw field values of the records linked through each relation
 * field an aggregate field on this form reads, keyed by that relation
 * field's ID and in link order.
 *
 * Reads the links from the supplied values rather than a stored revision, so
 * callers can re-resolve when a link changes during editing. Deleted records
 * and records of another form are left out. A relation with a linked record
 * that could not be read contributes no entry, so its aggregates keep their
 * stored values: a record that has not synced yet must not change them.
 */
export const resolveAggregateRecords = async ({
  engine,
  values,
  formId,
  derivedDepth,
  derivedCache,
}: {
  engine: DerivedReadEngine;
  values: ValuesObject;
  formId: string;
  /** Passed to linked-record reads; see getExistingFormData. */
  derivedDepth?: number;
  /** Passed to linked-record reads; see getExistingFormData. */
  derivedCache?: DerivedReadCache;
}): Promise<Record<string, ValuesObject[]>> => {
  const resolved: Record<string, ValuesObject[]> = {};
  const relations = aggregateRelationFields({
    uiSpecification: engine.uiSpec,
    formId,
  });

  for (const [relationFieldId, targetForm] of relations) {
    const records: ValuesObject[] = [];
    let readable = true;
    for (const recordId of linkedRecordIds(values[relationFieldId])) {
      try {
        const record = await engine.form.getExistingFormData({
          recordId,
          derivedDepth,
          derivedCache,
        });
        if (record.formId !== targetForm) continue;
        if (record.context?.revision.deleted === true) continue;
        // Unwrap {data: ...} entries to raw values.
        const recordValues: ValuesObject = {};
        for (const [k, v] of Object.entries(record.data)) {
          recordValues[k] = (v as {data?: unknown})?.data;
        }
        records.push(recordValues);
      } catch (e) {
        logWarn(
          `resolveAggregateRecords: failed to read record "${recordId}" linked via "${relationFieldId}"`,
          e
        );
        readable = false;
        break;
      }
    }
    if (readable) resolved[relationFieldId] = records;
  }
  return resolved;
};
