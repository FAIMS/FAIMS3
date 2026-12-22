// SPDX-License-Identifier: Apache-2.0

/*
 * Filename: conditionals.ts
 * Description:  Evaluate conditional expressions for branching logic etc.
 */

import {ConditionalExpression, RecordValues} from './types';

/** Optional hook to map a raw stored field value before condition evaluation. */
export type ConditionValueMapper = (
  fieldRef: string,
  rawValue: unknown
) => unknown;

/**
 * Behavioral metadata registered alongside each condition operator compiler.
 *
 * Consumed by the designer and validation helpers so operator capabilities
 * live at the single registration site rather than in scattered sets.
 */
export type ConditionOperatorMeta = {
  /**
   * True when the operator's RHS `value` is a freeform pattern or substring
   * (e.g. regex or substring match) rather than a literal field option value.
   */
  readonly freeformValue?: boolean;
  /**
   * True when the operator's RHS `value` is a list of target values
   * (`string[]`) rather than a single scalar value (e.g. `is-one-of`,
   * `contains-one-of`).
   */
  readonly multiValue?: boolean;
  /**
   * True for boolean group combinators (`and`, `or`) whose children live in
   * `conditions` instead of comparing a `field` against `value`.
   */
  readonly isGroup?: boolean;
};

// Create a register of compiler functions and their operator metadata
type FieldCompilerFn = (
  e: ConditionalExpression,
  mapFieldValue?: ConditionValueMapper
) => (values: RecordValues) => boolean;
const compileFns: {[fn: string]: FieldCompilerFn} = {};
const operatorMeta = new Map<string, ConditionOperatorMeta>();
const registerCompiler = (
  operator: string,
  compiler: FieldCompilerFn,
  meta: ConditionOperatorMeta = {}
) => {
  compileFns[operator] = compiler;
  operatorMeta.set(operator, Object.freeze({...meta}));
};

const readFieldValue = (
  values: RecordValues,
  field: string,
  mapFieldValue?: ConditionValueMapper
): unknown =>
  mapFieldValue ? mapFieldValue(field, values[field]) : values[field];

const isComparableOperand = (val: unknown): val is number | string | Date =>
  typeof val === 'number' || typeof val === 'string' || val instanceof Date;

/** True when `text` is a non-blank string that parses to exactly `num`. */
const numericStringEquals = (text: string, num: number): boolean =>
  text.trim() !== '' && Number(text) === num;

/**
 * Strict equality, except that a number also equals its numeric string form.
 *
 * Older Designer versions saved condition values for number fields as strings
 * (e.g. "90"), while the field itself holds a number. Loose `==` is avoided
 * because it would also match 0 against '' and false.
 */
const conditionValuesEqual = (a: unknown, b: unknown): boolean => {
  if (typeof a === 'string' && typeof b === 'number') {
    return numericStringEquals(a, b);
  }
  if (typeof a === 'number' && typeof b === 'string') {
    return numericStringEquals(b, a);
  }
  return a === b;
};

/** Returns the registered metadata for a condition operator, if any. */
export const getConditionOperatorMeta = (
  operator: string | undefined
): ConditionOperatorMeta | undefined =>
  operator ? operatorMeta.get(operator) : undefined;

/**
 * True when `operator` compares against a freeform pattern or substring
 * (e.g. `regex`, `string-contains`, `contains-regex`) rather than a literal
 * choice option value.
 */
export const isFreeformConditionOperator = (
  operator: string | undefined
): boolean => getConditionOperatorMeta(operator)?.freeformValue === true;

/**
 * True when `operator` expects a list of target values (`string[]`) rather
 * than a single scalar value (e.g. `is-one-of`, `contains-one-of`).
 */
export const isMultiValueConditionOperator = (
  operator: string | undefined
): boolean => getConditionOperatorMeta(operator)?.multiValue === true;

/**
 * True when `operator` is a boolean group combinator (`and`, `or`).
 */
export const isGroupConditionOperator = (
  operator: string | undefined
): boolean => getConditionOperatorMeta(operator)?.isGroup === true;

// return an array of the field names that are referenced
// in this expression
export const getDependantFields = (
  expression: ConditionalExpression | null | undefined
): Set<string> => {
  if (expression === undefined || expression === null) return new Set();
  else if (expression.field !== undefined) return new Set([expression.field]);
  else if (expression.conditions) {
    let result = new Set<string>();
    for (let i = 0; i < expression.conditions.length; i++) {
      result = new Set([
        ...result,
        ...getDependantFields(expression.conditions[i]),
      ]);
    }
    return result;
  }
  // fallback would only be for malformed conditions (no field, no conditions)
  return new Set<string>();
};

// compile an expression into a function that will evaluate
// that expression given a set of field values
export const compileExpression = (
  expression: ConditionalExpression | null | undefined,
  mapFieldValue?: ConditionValueMapper
) => {
  // if we don't get an expression, then this field/view has no condition
  // so return a fn that will always return true
  if (expression === undefined || expression === null) return () => true;
  if (expression.operator in compileFns) {
    return compileFns[expression.operator](expression, mapFieldValue);
  } else {
    throw new Error(
      `Unknown operator ${expression.operator} in conditional expression`
    );
  }
};

registerCompiler(
  'equal',
  (expression: ConditionalExpression, mapFieldValue?: ConditionValueMapper) => {
    return (values: RecordValues) => {
      if (expression.field && expression.field in values)
        return conditionValuesEqual(
          expression.value,
          readFieldValue(values, expression.field, mapFieldValue)
        );
      else return false;
    };
  }
);

registerCompiler(
  'not-equal',
  (expression: ConditionalExpression, mapFieldValue?: ConditionValueMapper) => {
    return (values: RecordValues) => {
      if (expression.field && expression.field in values)
        return !conditionValuesEqual(
          expression.value,
          readFieldValue(values, expression.field, mapFieldValue)
        );
      else return true; // because if it isn't there, it isn't equal to X
    };
  }
);

registerCompiler(
  'greater',
  (expression: ConditionalExpression, mapFieldValue?: ConditionValueMapper) => {
    return (values: RecordValues) => {
      if (expression.field && expression.field in values) {
        const val = readFieldValue(values, expression.field, mapFieldValue);
        if (!isComparableOperand(val)) return false;
        return val > expression.value;
      } else return false;
    };
  }
);

registerCompiler(
  'greater-equal',
  (expression: ConditionalExpression, mapFieldValue?: ConditionValueMapper) => {
    return (values: RecordValues) => {
      if (expression.field && expression.field in values) {
        const val = readFieldValue(values, expression.field, mapFieldValue);
        if (!isComparableOperand(val)) return false;
        return val >= expression.value;
      } else return false;
    };
  }
);

registerCompiler(
  'less',
  (expression: ConditionalExpression, mapFieldValue?: ConditionValueMapper) => {
    return (values: RecordValues) => {
      if (expression.field && expression.field in values) {
        const val = readFieldValue(values, expression.field, mapFieldValue);
        if (!isComparableOperand(val)) return false;
        return val < expression.value;
      } else return false;
    };
  }
);

registerCompiler(
  'less-equal',
  (expression: ConditionalExpression, mapFieldValue?: ConditionValueMapper) => {
    return (values: RecordValues) => {
      if (expression.field && expression.field in values) {
        const val = readFieldValue(values, expression.field, mapFieldValue);
        if (!isComparableOperand(val)) return false;
        return val <= expression.value;
      } else return false;
    };
  }
);

registerCompiler(
  'string-contains',
  (expression: ConditionalExpression, mapFieldValue?: ConditionValueMapper) => {
    return (values: RecordValues) => {
      if (expression.field && expression.field in values) {
        const val = readFieldValue(values, expression.field, mapFieldValue);
        if (typeof val !== 'string') {
          return false;
        }
        return val.includes(expression.value);
      } else return false;
    };
  },
  {freeformValue: true}
);

registerCompiler(
  'string-does-not-contain',
  (expression: ConditionalExpression, mapFieldValue?: ConditionValueMapper) => {
    return (values: RecordValues) => {
      if (expression.field && expression.field in values) {
        const val = readFieldValue(values, expression.field, mapFieldValue);
        if (typeof val !== 'string') {
          return false;
        }
        return !val.includes(expression.value);
      } else return false;
    };
  },
  {freeformValue: true}
);

registerCompiler(
  'regex',
  (expression: ConditionalExpression, mapFieldValue?: ConditionValueMapper) => {
    return (values: RecordValues) => {
      if (expression.field && expression.field in values) {
        const val = readFieldValue(values, expression.field, mapFieldValue);
        if (typeof val !== 'string') {
          return false;
        }
        const re = new RegExp(expression.value);
        return re.test(val);
      } else return false;
    };
  },
  {freeformValue: true}
);

registerCompiler(
  'or',
  (expression: ConditionalExpression, mapFieldValue?: ConditionValueMapper) => {
    // true if any of the conditions are true
    if (expression.conditions) {
      const compiledConditions = expression.conditions.map(
        (condition: ConditionalExpression) => {
          return compileExpression(condition, mapFieldValue);
        }
      );
      return (values: RecordValues) => {
        return compiledConditions.some(fn => fn(values));
      };
    } else {
      // if there are no conditions then default to true
      return () => true;
    }
  },
  {isGroup: true}
);

registerCompiler(
  'and',
  (expression: ConditionalExpression, mapFieldValue?: ConditionValueMapper) => {
    // true if all of the conditions are true
    if (expression.conditions) {
      const compiledConditions = expression.conditions.map(
        (condition: ConditionalExpression) => {
          return compileExpression(condition, mapFieldValue);
        }
      );
      return (values: RecordValues) => {
        return compiledConditions.every(fn => fn(values));
      };
    } else {
      // if there are no conditions then default to true
      return () => true;
    }
  },
  {isGroup: true}
);

/**
 * Trims whitespace in order to sanitize comparisons
 * @param input The input string to sanitize
 * @returns The output with whitespace trimmed
 */
const sanitizeComparisonInput = (input: string): string => {
  return input.trim();
};

/**
 * Checks if the item is a string array
 * @param value The value to check
 * @returns True iff is an array of strings
 */
export const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every(item => typeof item === 'string');

/**
 * True when the scalar field value is any of the listed target strings.
 * Missing field, non-string value, or an empty/invalid target list → false.
 */
registerCompiler(
  'is-one-of',
  (expression: ConditionalExpression, mapFieldValue?: ConditionValueMapper) => {
    return (values: RecordValues) => {
      if (!(expression.field && expression.field in values)) return false;

      const targets = expression.value as string[] | undefined | null;
      if (!targets || !isStringArray(targets) || targets.length === 0) {
        return false;
      }

      const present = readFieldValue(values, expression.field, mapFieldValue);
      if (typeof present !== 'string') return false;

      // Strict match, same as equal — no trimming.
      return targets.some(target => target === present);
    };
  },
  {multiValue: true}
);

/**
 * True when the scalar field value is none of the listed target strings.
 * Missing field, non-string value, or an empty/invalid target list → true,
 * matching not-equal's missing-field behaviour.
 */
registerCompiler(
  'is-not-one-of',
  (expression: ConditionalExpression, mapFieldValue?: ConditionValueMapper) => {
    return (values: RecordValues) => {
      if (!(expression.field && expression.field in values)) return true;

      const targets = expression.value as string[] | undefined | null;
      if (!targets || !isStringArray(targets) || targets.length === 0) {
        return true;
      }

      const present = readFieldValue(values, expression.field, mapFieldValue);
      if (typeof present !== 'string') return true;

      // Strict match, same as not-equal — no trimming.
      return !targets.some(target => target === present);
    };
  },
  {multiValue: true}
);

/**
 * This condition checks that the list contains the targeted entry. If an error
 * occurs or other edge case, returns false to reflect 'not' containing.
 */
registerCompiler('contains', (expression: ConditionalExpression) => {
  return (values: RecordValues) => {
    if (expression.field && expression.field in values) {
      try {
        // cast the types into their desired values but be 'careful'
        const valuePresent = values[expression.field]! as
          | string[]
          | undefined
          | null;
        const target = expression.value as string | undefined | null;

        // empty string is okay - be explicit
        if (
          target === undefined ||
          target === null ||
          !isStringArray(valuePresent)
        ) {
          // The condition has been setup incorrectly - this should be defined
          return false;
        }

        // If the list undefined or empty, return false since contains will
        // always be false
        if (!valuePresent) {
          return false;
        }

        // Try seeing if it contains it
        if (
          valuePresent
            .map(v => sanitizeComparisonInput(v))
            .includes(sanitizeComparisonInput(target))
        ) {
          return true;
        }

        // Otherwise, back out
        return false;
      } catch (e) {
        // Exception occurred - just console the error and return false - this
        // condition has not evaluated properly
        console.error(
          'Exception during comparison occurred - contains operation - returning false',
          e
        );
        return false;
      }
    } else return false;
  };
});

/**
 * This condition checks if the list contains at least one of the specified values.
 * This effectively acts as an OR condition for multi-select fields.
 * If an error occurs or other edge case is encountered, returns false to reflect 'not containing'.
 */
registerCompiler(
  'contains-one-of',
  (expression: ConditionalExpression) => {
    return (values: RecordValues) => {
      if (expression.field && expression.field in values) {
        try {
          const valuePresent = values[expression.field]! as
            | string[]
            | undefined
            | null;
          const targets = expression.value as string[] | undefined | null;

          // Ensure targets is a valid array of strings
          if (!targets || !Array.isArray(targets) || !isStringArray(targets)) {
            return false;
          }
          // Ensure the value from the field is a valid array
          if (!valuePresent || !Array.isArray(valuePresent)) {
            return false;
          }
          // Check if any of the target values exist in the field's array
          return targets.some(target =>
            valuePresent
              .map(v => sanitizeComparisonInput(v))
              .includes(sanitizeComparisonInput(target))
          );
        } catch (e) {
          console.error("Exception during 'contains-one-of' evaluation:", e);
          return false;
        }
      } else return false;
    };
  },
  {multiValue: true}
);

/**
 * This condition checks that the list does NOT contain any of the specified values.
 * This effectively acts as a NOT-OR condition for multi-select fields.
 * If an error occurs or other edge case is encountered, returns true to reflect 'not containing'.
 */
registerCompiler(
  'does-not-contain-any-of',
  (expression: ConditionalExpression) => {
    return (values: RecordValues) => {
      if (expression.field && expression.field in values) {
        try {
          const valuePresent = values[expression.field]! as
            | string[]
            | undefined
            | null;
          const targets = expression.value as string[] | undefined | null;

          // Ensure targets is a valid array of strings
          if (!targets || !Array.isArray(targets) || !isStringArray(targets)) {
            return true; // Default to true, as if it doesn’t contain any invalid target
          }

          // Ensure the value from the field is a valid array
          if (!valuePresent || !Array.isArray(valuePresent)) {
            return true; // If the list is undefined or empty, return true (it does NOT contain any of the targets)
          }

          // Check if none of the target values exist in the field's array
          return !targets.some(target =>
            valuePresent
              .map(v => sanitizeComparisonInput(v))
              .includes(sanitizeComparisonInput(target))
          );
        } catch (e) {
          console.error(
            "Exception during 'does-not-contain-any-of' evaluation:",
            e
          );
          return true; // Default to true if an error occurs
        }
      } else return false;
    };
  },
  {multiValue: true}
);

/**
 * This condition checks if the list contains *all* of the specified values.
 * This effectively acts as an AND condition for multi-select fields.
 * If an error occurs or another edge case is encountered, returns false.
 */
registerCompiler(
  'contains-all-of',
  (expression: ConditionalExpression) => {
    return (values: RecordValues) => {
      if (expression.field && expression.field in values) {
        try {
          const valuePresent = values[expression.field] as
            | string[]
            | undefined
            | null;
          const targets = expression.value as string[] | undefined | null;

          // Ensure targets is a valid array of strings
          if (!targets || !Array.isArray(targets) || !isStringArray(targets)) {
            return false;
          }

          // Ensure the value from the field is a valid array
          if (!valuePresent || !Array.isArray(valuePresent)) {
            return false;
          }

          // Check if all target values exist in the field's array
          return targets.every(target =>
            valuePresent
              .map(v => sanitizeComparisonInput(v))
              .includes(sanitizeComparisonInput(target))
          );
        } catch (e) {
          console.error("Exception during 'contains-all-of' evaluation:", e);
          return false;
        }
      } else return false;
    };
  },
  {multiValue: true}
);

/**
 * This condition checks if the list does *not* contain *all* of the specified values.
 * This effectively acts as a NOT-AND condition for multi-select fields.
 * If an error occurs or another edge case is encountered, returns true.
 */

registerCompiler(
  'does-not-contain-all-of',
  (expression: ConditionalExpression) => {
    return (values: RecordValues) => {
      if (expression.field && expression.field in values) {
        try {
          const valuePresent = values[expression.field] as
            | string[]
            | undefined
            | null;
          const targets = expression.value as string[] | undefined | null;

          // Ensure targets is a valid array of strings
          if (!targets || !Array.isArray(targets) || !isStringArray(targets)) {
            return true;
          }

          // Ensure the value from the field is a valid array
          if (!valuePresent || !Array.isArray(valuePresent)) {
            return true;
          }

          // Check if NOT all target values exist in the field's array
          return !targets.every(target =>
            valuePresent
              .map(v => sanitizeComparisonInput(v))
              .includes(sanitizeComparisonInput(target))
          );
        } catch (e) {
          console.error(
            "Exception during 'does-not-contain-all-of' evaluation:",
            e
          );
          return true;
        }
      } else return false;
    };
  },
  {multiValue: true}
);

/**
 * This condition checks that the list does not contain the targeted entry.
 * Chooses to be error tolerant to only match on the exact case. If an error
 * occurs or other edge case, returns true to reflect 'not' containing.
 */
registerCompiler('does-not-contain', (expression: ConditionalExpression) => {
  return (values: RecordValues) => {
    if (expression.field && expression.field in values) {
      try {
        // cast the types into their desired values but be 'careful'
        const valuePresent = values[expression.field]! as
          | string[]
          | undefined
          | null;
        const target = expression.value as string | undefined | null;

        // empty string is okay - be explicit
        if (
          target === undefined ||
          target === null ||
          !isStringArray(valuePresent)
        ) {
          // The condition has been setup incorrectly - since we are doing
          // exclusion let's return OK
          return true;
        }

        // If the list undefined or empty, return true since not-contains will
        // always be true
        if (!valuePresent) {
          return true;
        }

        // Try seeing if it contains it - if it does return false (since we wan't not contains)
        if (
          valuePresent
            .map(v => sanitizeComparisonInput(v))
            .includes(sanitizeComparisonInput(target))
        ) {
          return false;
        }

        // Otherwise - it doesn't contain it - all good
        return true;
      } catch (e) {
        // Exception occurred - just console the error and return true - this
        // condition has not evaluated properly
        console.error(
          'Exception during comparison occurred - not-contains operation - returning true',
          e
        );
        return true;
      }
    } else return false;
  };
});

/**
 * This condition checks that the list contains the targeted entry matching the
 * specified regex. If an error occurs or other edge case, returns false to
 * reflect 'not' containing.
 */
registerCompiler(
  'contains-regex',
  (expression: ConditionalExpression) => {
    return (values: RecordValues) => {
      if (expression.field && expression.field in values) {
        try {
          // cast the types into their desired values but be 'careful'
          const valuePresent = values[expression.field]! as
            | string[]
            | undefined
            | null;
          const target = expression.value as string | undefined | null;

          // empty string is okay - be explicit
          if (
            target === undefined ||
            target === null ||
            !isStringArray(valuePresent)
          ) {
            // The condition has been setup incorrectly - this should be defined
            return false;
          }

          // Compile search regex
          const re = new RegExp(target);

          // If the list undefined or empty, return false since contains will
          // always be false
          if (!valuePresent) {
            return false;
          }

          // Try seeing if any element matches
          if (valuePresent.some(v => re.test(v))) {
            return true;
          }

          // Otherwise, back out
          return false;
        } catch (e) {
          // Exception occurred - just console the error and return false - this
          // condition has not evaluated properly
          console.error(
            'Exception during comparison occurred - contains-regex operation - returning false',
            e
          );
          return false;
        }
      } else return false;
    };
  },
  {freeformValue: true}
);

/**
 * This condition checks that the list does not contain the targeted entry.
 * Chooses to be error tolerant to only match on the exact case. If an error
 * occurs or other edge case, returns true to reflect 'not' containing.
 */
registerCompiler(
  'does-not-contain-regex',
  (expression: ConditionalExpression) => {
    return (values: RecordValues) => {
      if (expression.field && expression.field in values) {
        try {
          // cast the types into their desired values but be 'careful'
          const valuePresent = values[expression.field]! as
            | string[]
            | undefined
            | null;
          const target = expression.value as string | undefined | null;

          // empty string is okay - be explicit
          if (
            target === undefined ||
            target === null ||
            !isStringArray(valuePresent)
          ) {
            // The condition has been setup incorrectly - since we are doing
            // exclusion let's return OK
            return true;
          }

          // Compile search regex
          const re = new RegExp(target);

          // If the list undefined or empty, return true since not-contains will
          // always be true
          if (!valuePresent) {
            return true;
          }

          // Try seeing if any element matches - if it does return false (since we wan't not contains)
          if (valuePresent.some(v => re.test(v))) {
            return false;
          }

          // Otherwise - it doesn't contain it - all good
          return true;
        } catch (e) {
          // Exception occurred - just console the error and return true - this
          // condition has not evaluated properly
          console.error(
            'Exception during comparison occurred - not-contains-regex operation - returning true',
            e
          );
          return true;
        }
      } else return false;
    };
  },
  {freeformValue: true}
);
