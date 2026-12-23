// SPDX-License-Identifier: Apache-2.0

/*
 * Filename: fieldValueMappers.ts
 * Description:
 *   Builtin field value mappers for conditions and computed expressions.
 *   Mirrors templateFunctions.ts: lives in @faims3/data-model so app, API,
 *   and designer share one implementation without pulling in React.
 */

import {extractBearingNumber} from '../bearingTypes';
import {
  ExprType,
  ExprValue,
  FAIMS_TYPE_TO_EXPR_TYPE,
} from '../uiSpecification/expressions';
import {addressValueForTemplate} from './templateFunctions';

/**
 * Maps a field's raw stored value (e.g. a JSON object) to a scalar value for
 * use in conditional logic and computed expressions, and declares the scalar
 * expression type it produces.
 */
export interface FieldValueMapper {
  /** Scalar expression type produced by `mapValue`. */
  exprType: ExprType;
  /** Convert a raw stored field value to a scalar (or null if absent/invalid). */
  mapValue: (value: unknown) => ExprValue | null;
}

export type FieldValueMapperLookup = (args: {
  namespace: string;
  name: string;
}) => FieldValueMapper | undefined;

/** Maps TakeBearing JSON `{value, source, type}` to its numeric bearing. */
export const bearingValueMapper: FieldValueMapper = {
  exprType: 'number',
  mapValue: extractBearingNumber,
};

/** Maps AddressField JSON to its display string (or null when blank). */
export const addressValueMapper: FieldValueMapper = {
  exprType: 'string',
  mapValue: (value: unknown): string | null => {
    const text = addressValueForTemplate(value);
    return text.length > 0 ? text : null;
  },
};

// Keyed by namespace::component-name, matching the field registry identity.
const BUILTIN_FIELD_VALUE_MAPPERS: Record<string, FieldValueMapper> = {
  'faims-custom::TakeBearing': bearingValueMapper,
  'faims-custom::AddressField': addressValueMapper,
};

export const getBuiltinFieldValueMapper: FieldValueMapperLookup = ({
  namespace,
  name,
}) => BUILTIN_FIELD_VALUE_MAPPERS[`${namespace}::${name}`];

/** Minimal field definition shape needed to resolve an expression type or value mapper. */
export interface ExprTypeFieldLike {
  'type-returned'?: string;
  'component-namespace'?: string;
  'component-name'?: string;
}

/**
 * Resolve a field's expression type: checks `FAIMS_TYPE_TO_EXPR_TYPE` on
 * `type-returned` first, then falls back to any registered `FieldValueMapper`.
 */
export function getFieldExprType(
  field: ExprTypeFieldLike | undefined,
  getValueMapper: FieldValueMapperLookup = getBuiltinFieldValueMapper
): ExprType | undefined {
  if (!field) {
    return undefined;
  }
  const direct = FAIMS_TYPE_TO_EXPR_TYPE[field['type-returned'] ?? ''];
  if (direct) {
    return direct;
  }
  const mapper = getValueMapper({
    namespace: field['component-namespace'] ?? '',
    name: field['component-name'] ?? '',
  });
  return mapper?.exprType;
}

/**
 * Map a raw stored field value for condition / expression evaluation using the
 * field's registered `FieldValueMapper` if one exists; otherwise return raw.
 */
export function mapFieldValueForEvaluation(
  raw: unknown,
  field: ExprTypeFieldLike | undefined,
  getValueMapper: FieldValueMapperLookup = getBuiltinFieldValueMapper
): unknown {
  if (!field) {
    return raw;
  }
  const mapper = getValueMapper({
    namespace: field['component-namespace'] ?? '',
    name: field['component-name'] ?? '',
  });
  return mapper ? mapper.mapValue(raw) : raw;
}
