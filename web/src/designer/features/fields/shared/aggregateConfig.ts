// SPDX-License-Identifier: Apache-2.0

/**
 * @file Designer checks for an AggregateField's configuration, shared by the
 * field's editor and the collapsed-header Error chip.
 */

import {
  AggregateParametersSchema,
  FieldDefinition,
  fieldIdsForViewset,
  getFieldExprType,
  getRelationTargetForm,
} from '@faims3/data-model';
import type {FieldType, NotebookUISpec} from '../../../state/initial';

/** Date field types a linked record can be ordered by. */
const DATE_COMPONENT_NAMES = [
  'DatePicker',
  'DateTimePicker',
  'MonthPicker',
  'DateTimeNow',
];

/** Whether a field's values are numbers, so they can be aggregated. */
export const isAggregatableField = (field: FieldType): boolean =>
  getFieldExprType(field) === 'number';

/** Whether linked records can be ordered by a field: a number or a date. */
export const isOrderableField = (field: FieldType): boolean =>
  isAggregatableField(field) ||
  DATE_COMPONENT_NAMES.includes(field['component-name']);

/** The form a Related Records field links to, or null for any other field. */
export const relationTargetForm = (
  field: FieldType | undefined
): string | null =>
  getRelationTargetForm(field as unknown as FieldDefinition | undefined);

/**
 * Lists what stops an AggregateField from being evaluated. A selection not
 * yet made is not an error, so a newly added field starts clean; a selection
 * that no longer resolves is.
 *
 * @param field - The AggregateField definition
 * @param viewsetId - The form the field belongs to
 * @returns One message per fault, empty when the configuration is sound
 */
export const getAggregateConfigErrors = ({
  field,
  allFields,
  views,
  viewsets,
  viewsetId,
}: {
  field: FieldType;
  allFields: Record<string, FieldType>;
  views: NotebookUISpec['views'];
  viewsets: NotebookUISpec['viewsets'];
  viewsetId: string;
}): string[] => {
  const parsed = AggregateParametersSchema.safeParse(
    field['component-parameters']
  );
  if (!parsed.success) {
    return ['The aggregate settings are not valid.'];
  }
  const {
    relationFieldId,
    childFieldId,
    orderByFieldId,
    toleranceFieldId,
    aggregate,
  } = parsed.data;
  const errors: string[] = [];
  const formFieldIds = new Set(
    fieldIdsForViewset({views, viewsets}, viewsetId)
  );

  let targetFieldIds: Set<string> | null = null;
  if (relationFieldId !== '') {
    const targetForm = formFieldIds.has(relationFieldId)
      ? relationTargetForm(allFields[relationFieldId])
      : null;
    if (targetForm === null || !(targetForm in viewsets)) {
      errors.push(
        'The selected related records field no longer exists on this form.'
      );
    } else {
      targetFieldIds = new Set(
        fieldIdsForViewset({views, viewsets}, targetForm)
      );
    }
  }

  if (targetFieldIds) {
    if (childFieldId !== '' && !targetFieldIds.has(childFieldId)) {
      errors.push(
        'The selected field to aggregate no longer exists on the linked form.'
      );
    }
    if (orderByFieldId !== undefined && !targetFieldIds.has(orderByFieldId)) {
      errors.push(
        'The selected ordering field no longer exists on the linked form.'
      );
    }
  }

  if (toleranceFieldId !== undefined && !formFieldIds.has(toleranceFieldId)) {
    errors.push('The selected tolerance field no longer exists on this form.');
  }

  if (aggregate === 'settled') {
    if (orderByFieldId === undefined) {
      errors.push('A settled value needs a field to order the records by.');
    }
    if (toleranceFieldId === undefined) {
      errors.push('A settled value needs a tolerance field.');
    }
  }

  return errors;
};
