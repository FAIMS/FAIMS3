// SPDX-License-Identifier: Apache-2.0
/**
 * @file Public surface for the computed-field expression chip editor.
 */

export {ExpressionEditor} from './ExpressionEditor';
export type {
  ExpressionEditorHandle,
  ExpressionEditorProps,
} from './ExpressionEditor';
export {ExprChipTooltip} from './ExprChipTooltip';
export {
  buildChipModel,
  CHIP_KIND_LABELS,
  createChipCatalog,
  exprTypeLabel,
  fallbackChipModel,
} from './chipModel';
export type {ChipCatalog, ChipModel, ChipModelContext} from './chipModel';
export {buildInsertOptions, searchInsertOptions} from './insertOptions';
export type {
  InsertKind,
  InsertOption,
  InsertSearchResult,
} from './insertOptions';
export {
  applyOptionValue,
  escapeOptionLiteral,
  findReplaceEnd,
  matchOptionComparison,
  optionCompletionSource,
  searchVocabOptions,
} from './optionCompletion';
export type {
  OptionComparisonMatch,
  QuoteChar,
  VocabSearchResult,
} from './optionCompletion';
export {
  CHIP_LABEL_MAX_LENGTH,
  EXPR_CHIP_CLASS,
  truncateChipLabel,
} from './refChipExtension';
