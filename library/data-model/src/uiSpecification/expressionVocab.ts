// SPDX-License-Identifier: Apache-2.0

/*
 * Filename: expressionVocab.ts
 * Description:
 *   Fixed-vocabulary extraction for choice and hierarchical select fields,
 *   plus AST-based semantic validation ensuring computed-field expressions
 *   compare fixed-vocab fields against valid option values (respecting
 *   `{ref, 'default'}` string defaults and "Other", whose custom answers are
 *   stored as `Other: text`).
 *
 *   Role vs. Zod schemas and expression compilation:
 *   - Zod schemas (`types.ts`) only validate JSON structure and persistable
 *     field shapes; they do not parse expression strings or cross-check them
 *     against another field's `ElementProps.options`.
 *   - The expression compiler (`expressions.ts`) validates syntax and types
 *     (`string == string`), and must stay permissive toward string literal
 *     values so existing notebooks still evaluate at runtime.
 *   - This module provides an optional, pure cross-field semantic pass in
 *     `@faims3/data-model` consumed by the designer's live validation and
 *     autocomplete (`validateField.ts` and `optionCompletion.ts`).
 */

import jsep from 'jsep';
import {isConstantRef} from './expressionConstants';
import {parseExpressionAst, type BracedReference} from './expressions';
import {isMetadataRef} from './metadataReferences';
import {decodeParentRef, isParentRef, isRelatedRef} from './parentReferences';
import {splitRelatedReference} from './relatedForms';

/** One selectable option in a fixed-vocabulary field. */
export type FieldVocabOption = {
  /** Stored / exported value that expressions compare against. */
  value: string;
  /** Human-readable display label (defaults to `value`). */
  label: string;
};

/** Fixed vocabulary extracted from a select / multi-select / hierarchical field. */
export type FieldVocab = {
  /** Predefined options in field-defined order. */
  options: FieldVocabOption[];
  /** Whether the field's "Other" option is enabled (allowing custom values). */
  allowOther: boolean;
};

/** Structural subset of a field definition needed to inspect fixed vocabulary. */
export type VocabFieldLike = {
  'component-namespace'?: string;
  'component-name'?: string;
  'component-parameters'?: Record<string, unknown>;
};

/** Extracts fixed vocabulary options from a field definition, or `null` if none. */
export type FieldVocabExtractor = (field: VocabFieldLike) => FieldVocab | null;

/** Lookup function resolving a field's vocabulary (e.g. from `@faims3/forms`). */
export type FieldVocabLookup = (
  field: VocabFieldLike | undefined
) => FieldVocab | null;

/** One fixed-vocabulary validation issue found in an expression. */
export type ExpressionVocabIssue = {
  /** 'error' when the field disallows "Other"; 'warning' when "Other" is enabled. */
  severity: 'error' | 'warning';
  /** The expression reference as written (e.g. `f_abc`, `_PARENT.f_abc`). */
  ref: string;
  /** The underlying field ID in `fields`. */
  fieldId: string;
  /** The literal string value found in the expression. */
  value: string;
  /** Human-readable message for inline designer alerts. */
  message: string;
};

/**
 * Prefix of a stored custom "Other" answer, e.g. `Other: loam`. Re-exported as
 * `OTHER_PREFIX` in `@faims3/forms` (`lib/hooks/useOtherOption.ts`).
 */
export const OTHER_VALUE_PREFIX = 'Other: ';

/** Max valid option values shown inline in an error message before truncating. */
const MAX_SHOWN_OPTIONS = 6;

type OptionTreeNode = {
  name?: unknown;
  label?: unknown;
  type?: unknown;
  children?: unknown;
};

/**
 * Formats the full hierarchical path for an `AdvancedSelect` option-tree node
 * (`parentPath > segment`, encoding image nodes as `${label}(${name})`).
 * Shared between `flattenOptionTree` and `@faims3/forms` `AdvancedSelect`.
 */
export const formatOptionTreeFullPath = (
  parentPath: string,
  node: {name: string; label?: string; type?: string}
): string => {
  const segment =
    node.type === 'image' && node.label !== undefined
      ? `${node.label}(${node.name})`
      : node.name;
  return parentPath !== '' ? `${parentPath} > ${segment}` : segment;
};

/**
 * Formats the stored value for a selected `AdvancedSelect` option-tree node
 * according to `valuetype` (`'full'` stores the full path; `'child'` stores the
 * leaf name, or `${label}(${name})` for image nodes with a non-empty label).
 * Shared between `flattenOptionTree` and `@faims3/forms` `AdvancedSelect`.
 */
export const formatOptionTreeNodeValue = (
  fullPath: string,
  valuetype: 'full' | 'child',
  node: {name: string; label?: string; type?: string}
): string => {
  if (valuetype === 'child') {
    return node.type === 'image' && node.label
      ? `${node.label}(${node.name})`
      : node.name;
  }
  return fullPath;
};

/**
 * Flattens an `AdvancedSelect` hierarchical `optiontree` into stored values
 * matching `AdvancedSelect/index.tsx` (`full` path or `child` leaf).
 */
const flattenOptionTree = (
  nodes: unknown,
  valuetype: 'full' | 'child',
  parentPath: string,
  out: FieldVocabOption[],
  seen: Set<string>
): void => {
  if (!Array.isArray(nodes)) return;
  for (const raw of nodes) {
    if (!raw || typeof raw !== 'object') continue;
    const node = raw as OptionTreeNode;
    if (typeof node.name !== 'string') continue;
    const nodeLabel = typeof node.label === 'string' ? node.label : undefined;
    const nodeType = typeof node.type === 'string' ? node.type : undefined;
    const normalizedNode = {name: node.name, label: nodeLabel, type: nodeType};

    const fullPath = formatOptionTreeFullPath(parentPath, normalizedNode);
    const value = formatOptionTreeNodeValue(
      fullPath,
      valuetype,
      normalizedNode
    );
    const label = valuetype === 'child' ? (nodeLabel ?? node.name) : fullPath;

    if (!seen.has(value)) {
      seen.add(value);
      out.push({value, label});
    }

    if (Array.isArray(node.children)) {
      flattenOptionTree(node.children, valuetype, fullPath, out, seen);
    }
  }
};

/**
 * Extracts fixed vocabulary from a flat choice field (`ElementProps.options`
 * plus `ElementProps.enableOtherOption`). Referenced by `@faims3/forms`
 * field specs (`RadioGroup`, `Select`, `MultiSelect`) so both packages share
 * one implementation.
 */
export const extractChoiceOptionsVocab: FieldVocabExtractor = field => {
  const params = field['component-parameters'];
  const elementProps =
    params && typeof params.ElementProps === 'object' && params.ElementProps
      ? (params.ElementProps as Record<string, unknown>)
      : undefined;
  const rawOptions = Array.isArray(elementProps?.options)
    ? elementProps.options
    : [];
  const options: FieldVocabOption[] = [];
  for (const raw of rawOptions) {
    if (!raw || typeof raw !== 'object') continue;
    const opt = raw as {value?: unknown; label?: unknown};
    if (typeof opt.value !== 'string') continue;
    const label =
      typeof opt.label === 'string' && opt.label.trim() !== ''
        ? opt.label
        : opt.value;
    options.push({value: opt.value, label});
  }
  return {
    options,
    allowOther: elementProps?.enableOtherOption === true,
  };
};

/**
 * Extracts fixed vocabulary from a hierarchical select field
 * (`ElementProps.optiontree` + `valuetype`). Referenced by `@faims3/forms`
 * `advancedSelectFieldSpec` so both packages share one implementation.
 */
export const extractOptionTreeVocab: FieldVocabExtractor = field => {
  const params = field['component-parameters'];
  const elementProps =
    params && typeof params.ElementProps === 'object' && params.ElementProps
      ? (params.ElementProps as Record<string, unknown>)
      : undefined;
  const valuetype = params?.valuetype === 'child' ? 'child' : 'full';
  const options: FieldVocabOption[] = [];
  flattenOptionTree(
    elementProps?.optiontree,
    valuetype,
    '',
    options,
    new Set()
  );
  return {
    options,
    allowOther: false,
  };
};

/**
 * Builtin fallback map used when callers in `@faims3/data-model` do not pass a
 * `@faims3/forms` field-registry lookup (mirrors `BUILTIN_TEMPLATE_FUNCTIONS`
 * in `derivedFields/templateFunctions.ts`).
 */
const BUILTIN_FIELD_VOCAB_EXTRACTORS = new Map<string, FieldVocabExtractor>([
  ['Select', extractChoiceOptionsVocab],
  ['RadioGroup', extractChoiceOptionsVocab],
  ['MultiSelect', extractChoiceOptionsVocab],
  ['AdvancedSelect', extractOptionTreeVocab],
]);

/**
 * Extracts the fixed vocabulary of a choice or hierarchical select field, or
 * `null` if the field does not have a fixed vocabulary.
 *
 * @param field Field definition from a uiSpec.
 * @param vocabLookup Optional registry-backed lookup (e.g. `getFieldVocabFromRegistry` in `@faims3/forms`).
 */
export const getFieldVocab = (
  field: VocabFieldLike | undefined,
  vocabLookup?: FieldVocabLookup
): FieldVocab | null => {
  if (!field) return null;
  if (vocabLookup) return vocabLookup(field);
  const componentName = field['component-name'];
  if (!componentName) return null;
  const extractor = BUILTIN_FIELD_VOCAB_EXTRACTORS.get(componentName);
  return extractor ? extractor(field) : null;
};

/**
 * Resolves an expression reference (`f_abc`, `_PARENT.f_abc`, `f_rel.f_abc`)
 * to the underlying field ID in `fields`, or `null` for non-field / missing refs.
 */
export const resolveVocabFieldId = (
  ref: string,
  fields: Record<string, VocabFieldLike>
): string | null => {
  if (isConstantRef(ref) || isMetadataRef(ref)) return null;
  if (isParentRef(ref)) {
    const id = decodeParentRef(ref);
    return id !== null && id in fields ? id : null;
  }
  if (ref in fields) return ref;
  if (isRelatedRef(ref)) {
    const parts = splitRelatedReference(ref);
    return parts !== null && parts.fieldId in fields ? parts.fieldId : null;
  }
  return null;
};

/** Formats valid options for an error message, truncating long lists. */
const formatValidOptions = (options: FieldVocabOption[]): string => {
  const shown = options
    .slice(0, MAX_SHOWN_OPTIONS)
    .map(opt => `'${opt.value}'`)
    .join(', ');
  const remaining = options.length - MAX_SHOWN_OPTIONS;
  return remaining > 0 ? `${shown}, ... (${options.length} total)` : shown;
};

/** Resolves a display label for a field ID. */
const defaultFieldLabel = (
  fieldId: string,
  fields: Record<string, VocabFieldLike>
): string => {
  const label = fields[fieldId]?.['component-parameters']?.label;
  return typeof label === 'string' && label.trim() !== '' ? label : fieldId;
};

/** Cached vocabulary + O(1) value membership set for a field ID. */
export type VocabLookupEntry = {
  vocab: FieldVocab;
  valueSet: Set<string>;
};

/** Extracts a placeholder reference from an Identifier AST node, if present. */
const placeholderFromNode = (
  node: jsep.Expression,
  placeholders: Map<string, BracedReference>
): BracedReference | undefined =>
  node.type === 'Identifier'
    ? placeholders.get((node as jsep.Identifier).name)
    : undefined;

/** Extracts a string literal value from a Literal AST node, if present. */
const stringLiteralFromNode = (node: jsep.Expression): string | undefined => {
  if (node.type !== 'Literal') return undefined;
  const value = (node as jsep.Literal).value;
  return typeof value === 'string' ? value : undefined;
};

/**
 * Parses the `defaultSource` of a braced reference `{ref, 'default'}` as a
 * string literal, or returns `null` when no valid string default is present.
 *
 * Kept separate from `compileDefault` in `expressions.ts` because authoring
 * checks and live autocomplete must tolerate incomplete/non-string defaults
 * without throwing `ExpressionError`.
 */
export const parseStringDefaultLiteral = (
  defaultSource: string | undefined
): string | null => {
  if (defaultSource === undefined || defaultSource.trim() === '') return null;
  try {
    const node = jsep(defaultSource);
    if (node.type === 'Literal') {
      const value = (node as jsep.Literal).value;
      if (typeof value === 'string') return value;
    }
  } catch {
    return null;
  }
  return null;
};

/**
 * Validates that string literals compared against fixed-vocabulary fields
 * (`==`, `!=`) are valid options for those fields. Blank defaults
 * (`{ref, 'default'}`) are not checked themselves — they can be any text — and
 * the default value itself is accepted in comparisons against that reference
 * (e.g. `{damageLevel, 'not answered'} == 'not answered'`).
 *
 * - When a field does NOT have "Other" enabled, an unknown option produces an
 *   `'error'` issue.
 * - When a field DOES have "Other" enabled, `'Other: text'` is valid; a bare
 *   unknown value produces a non-blocking `'warning'` issue, since custom
 *   answers are stored with the {@link OTHER_VALUE_PREFIX}.
 * - Syntax errors are ignored (return `[]`) because the expression compiler
 *   already reports them.
 * - Pass an optional `vocabCache` to share parsed vocabularies and `Set`
 *   lookups across multiple expressions in the same validation pass.
 */
export const validateExpressionVocab = ({
  source,
  fields,
  getFieldLabel,
  vocabCache,
  getFieldVocab: vocabLookup,
}: {
  source: string;
  fields: Record<string, VocabFieldLike>;
  getFieldLabel?: (fieldId: string) => string;
  vocabCache?: Map<string, VocabLookupEntry | null>;
  getFieldVocab?: FieldVocabLookup;
}): ExpressionVocabIssue[] => {
  if (source.trim() === '') return [];

  let parsed: {
    ast: jsep.Expression;
    placeholders: Map<string, BracedReference>;
  };
  try {
    parsed = parseExpressionAst(source);
  } catch {
    return [];
  }

  const labelFor = (fieldId: string) =>
    getFieldLabel ? getFieldLabel(fieldId) : defaultFieldLabel(fieldId, fields);

  const cache = vocabCache ?? new Map<string, VocabLookupEntry | null>();
  const getVocabEntry = (fieldId: string): VocabLookupEntry | null => {
    if (cache.has(fieldId)) {
      return cache.get(fieldId) ?? null;
    }
    const vocab = getFieldVocab(fields[fieldId], vocabLookup);
    const entry = vocab
      ? {vocab, valueSet: new Set(vocab.options.map(opt => opt.value))}
      : null;
    cache.set(fieldId, entry);
    return entry;
  };

  const issues: ExpressionVocabIssue[] = [];
  const seen = new Set<string>();

  const checkValue = (refNode: BracedReference, literalValue: string) => {
    const {ref, defaultSource} = refNode;
    const fieldId = resolveVocabFieldId(ref, fields);
    if (!fieldId) return;
    const entry = getVocabEntry(fieldId);
    if (!entry) return;
    const {vocab, valueSet} = entry;

    if (valueSet.has(literalValue)) {
      return;
    }
    const defaultValue = parseStringDefaultLiteral(defaultSource);
    if (defaultValue !== null && literalValue === defaultValue) {
      return;
    }
    if (
      vocab.allowOther &&
      literalValue.startsWith(OTHER_VALUE_PREFIX) &&
      literalValue.length > OTHER_VALUE_PREFIX.length
    ) {
      return;
    }

    const severity: 'error' | 'warning' = vocab.allowOther
      ? 'warning'
      : 'error';
    const dedupeKey = `${severity}:${ref}:${literalValue}`;
    if (seen.has(dedupeKey)) return;
    seen.add(dedupeKey);

    const fieldLabel = labelFor(fieldId);
    const subject = `'${literalValue}'`;
    const hasCustomDefault =
      defaultValue !== null && !valueSet.has(defaultValue);

    let message: string;
    if (vocab.allowOther) {
      message = `"${fieldLabel}": ${subject} is not a predefined option and will never match. Custom "Other" answers are stored as '${OTHER_VALUE_PREFIX}${literalValue}'.`;
    } else if (vocab.options.length === 0 && !hasCustomDefault) {
      message = `"${fieldLabel}" has no options configured, so ${subject} is not a valid option.`;
    } else if (vocab.options.length === 0 && hasCustomDefault) {
      message = `"${fieldLabel}": ${subject} is not a valid option. Valid options: '${defaultValue}' (default).`;
    } else if (hasCustomDefault) {
      message = `"${fieldLabel}": ${subject} is not a valid option. Valid options: ${formatValidOptions(vocab.options)}, or '${defaultValue}' (default).`;
    } else {
      message = `"${fieldLabel}": ${subject} is not a valid option. Valid options: ${formatValidOptions(vocab.options)}.`;
    }

    issues.push({
      severity,
      ref,
      fieldId,
      value: literalValue,
      message,
    });
  };

  const walk = (node: jsep.Expression): void => {
    switch (node.type) {
      case 'BinaryExpression':
      case 'LogicalExpression': {
        const n = node as jsep.BinaryExpression;
        if (n.operator === '==' || n.operator === '!=') {
          const leftRef = placeholderFromNode(n.left, parsed.placeholders);
          const rightStr = stringLiteralFromNode(n.right);
          if (leftRef && rightStr !== undefined) {
            checkValue(leftRef, rightStr);
          }
          const rightRef = placeholderFromNode(n.right, parsed.placeholders);
          const leftStr = stringLiteralFromNode(n.left);
          if (rightRef && leftStr !== undefined) {
            checkValue(rightRef, leftStr);
          }
        }
        walk(n.left);
        walk(n.right);
        break;
      }
      case 'UnaryExpression': {
        const n = node as jsep.UnaryExpression;
        walk(n.argument);
        break;
      }
      case 'ConditionalExpression': {
        const n = node as jsep.ConditionalExpression;
        walk(n.test);
        walk(n.consequent);
        walk(n.alternate);
        break;
      }
      case 'CallExpression': {
        const n = node as jsep.CallExpression;
        for (const arg of n.arguments) walk(arg);
        break;
      }
      default:
        break;
    }
  };

  walk(parsed.ast);
  return issues;
};
