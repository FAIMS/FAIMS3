// SPDX-License-Identifier: Apache-2.0

/*
 * Filename: recordFieldUpdate.ts
 * Description:
 *   Lets a host, such as a notebook view, update one field of a record with
 *   no form open.
 */

import {DataEngine} from '@faims3/data-model';

/**
 * Writes one field of a record with no form open. The field is written as
 * given; derived values resolve when the record is next read.
 *
 * @param dataEngine The notebook's data engine
 * @param recordId The record to update
 * @param fieldId A field in the record's form
 * @param value The field's new value
 * @param updatedBy Who is making the change
 * @returns The new head revision
 */
export function recordFieldUpdate({
  dataEngine,
  recordId,
  fieldId,
  value,
  updatedBy,
}: {
  dataEngine: DataEngine;
  recordId: string;
  fieldId: string;
  value: unknown;
  updatedBy: string;
}) {
  return dataEngine.form.updateRecordField({
    recordId,
    fieldId,
    value,
    updatedBy,
  });
}
