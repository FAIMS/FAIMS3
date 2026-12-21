// SPDX-License-Identifier: Apache-2.0
/**
 * @file Autocomplete popup for fixed-vocabulary field comparisons: when the
 * author writes `{SelectField} == '` or `!= '` (single or double quotes, or
 * reversed `'...' == {SelectField}`), offers a fuzzy-searchable dropdown of
 * that field's options.
 *
 * Authoring-assist counterpart to {@link validateExpressionVocab} in
 * `@faims3/data-model`:
 * - Strict fixed-vocab fields (`allowOther: false`) guide authors to valid
 *   predefined options.
 * - Fields with "Other" enabled (`allowOther: true`) also offer a custom-value
 *   entry formatted with the stored `Other: <text>` prefix.
 * - References declaring a string blank default (`{ref, 'default'}`) also
 *   surface a special `Default value: <default>` option so comparisons against
 *   the fallback value are easy to author and match vocab validation.
 */

import type {
  Completion,
  CompletionContext,
  CompletionResult,
} from '@codemirror/autocomplete';
import type {EditorView} from '@codemirror/view';
import {
  OTHER_VALUE_PREFIX,
  parseBracedReference,
  parseStringDefaultLiteral,
  type FieldVocabOption,
} from '@faims3/data-model';
import {chipCatalogFacet} from './refChipExtension';
import {
  MATCH_EXACT,
  MATCH_FUZZY,
  MATCH_PREFIX,
  rankExactPrefixFuzzy,
} from './tieredSearch';

/** Quote character opening a string literal in an expression. */
export type QuoteChar = "'" | '"';

/** Active fixed-vocab comparison context around the caret. */
export type OptionComparisonMatch = {
  /** Inner `{ref}` identifier (e.g. `f_abc`, `_PARENT.f_abc`, `rel.f_abc`). */
  ref: string;
  /** String default value from `{ref, 'default'}`, when present. */
  defaultValue?: string;
  /** Quote character (`'` or `"`) that opened the string literal. */
  quote: QuoteChar;
  /** Document offset of the opening quote. */
  quoteStart: number;
  /** Unescaped query text between the opening quote and the caret. */
  query: string;
};

/** One ranked search hit over a field's vocabulary options. */
export type VocabSearchResult = {
  option: FieldVocabOption;
  fuzzysort?: Fuzzysort.KeysResult<FieldVocabOption>;
};

/** Unescapes `\'`, `\"`, and `\\` inside a typed string literal query. */
const unescapeQuery = (raw: string): string => raw.replace(/\\(.)/g, '$1');

/** Escapes `value` and wraps it in `quote` for a valid expression literal. */
export const escapeOptionLiteral = (
  value: string,
  quote: QuoteChar
): string => {
  const escaped = value
    .replace(/\\/g, '\\\\')
    .replace(new RegExp(quote === "'" ? "'" : '"', 'g'), `\\${quote}`);
  return `${quote}${escaped}${quote}`;
};

type ParsedRefWithDefault = {
  ref: string;
  defaultValue?: string;
};

/** Parses `{inner}` into its field ref and optional string default literal. */
const parseRefWithDefault = (inner: string): ParsedRefWithDefault | null => {
  const {ref, defaultSource} = parseBracedReference(inner);
  if (ref.length === 0) return null;
  const defaultValue = parseStringDefaultLiteral(defaultSource);
  return defaultValue !== null ? {ref, defaultValue} : {ref};
};

/**
 * Extracts the `{ref}` immediately before an equality operator (`==` or `!=`)
 * in `prefix` (the text preceding the opening quote), allowing optional
 * whitespace and wrapping parentheses around `{ref}`.
 */
const refBeforeOperator = (prefix: string): ParsedRefWithDefault | null => {
  const trimmed = prefix.trimEnd();
  if (!trimmed.endsWith('==') && !trimmed.endsWith('!=')) return null;
  // Guard against malformed `===` or `!==` prefixes.
  const beforeOpChar = trimmed[trimmed.length - 3];
  if (beforeOpChar === '=' || beforeOpChar === '!') return null;

  let lhs = trimmed.slice(0, -2).trimEnd();
  while (lhs.endsWith(')')) {
    lhs = lhs.slice(0, -1).trimEnd();
  }
  if (!lhs.endsWith('}')) return null;

  const openBrace = lhs.lastIndexOf('{');
  if (openBrace === -1) return null;
  const inner = lhs.slice(openBrace + 1, -1);
  if (inner.length === 0 || inner.includes('{') || inner.includes('}')) {
    return null;
  }
  return parseRefWithDefault(inner);
};

/**
 * Finds the end offset to replace when completing a string literal whose caret
 * is at `pos`. If the current string already has a closing `quote` on the same
 * line, returns the offset right after that closing quote so completing does
 * not leave a duplicate quote; otherwise returns `pos`.
 */
export const findReplaceEnd = (
  doc: string,
  pos: number,
  quote: QuoteChar
): number => {
  // Caret sitting directly before the closing quote: `{f} == 'hed|'`
  if (doc[pos] === quote) return pos + 1;

  const lineEnd = doc.indexOf('\n', pos);
  const end = lineEnd === -1 ? doc.length : lineEnd;

  // Count unescaped matching quotes on the remainder of the line (skipping
  // `{ref, default}` spans). An odd count means the first quote closes the
  // currently open string literal; an even count means it is still unclosed.
  let firstQuotePos = -1;
  let count = 0;
  let i = pos;
  while (i < end) {
    const ch = doc[i];
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === '{' && firstQuotePos !== -1) {
      const close = doc.indexOf('}', i + 1);
      if (close !== -1 && close < end) {
        i = close + 1;
        continue;
      }
    }
    if (ch === quote) {
      if (firstQuotePos === -1) firstQuotePos = i;
      count++;
    }
    i++;
  }

  return count % 2 === 1 && firstQuotePos !== -1 ? firstQuotePos + 1 : pos;
};

/**
 * Extracts `{ref}` after a closed string literal for reversed comparisons like
 * `'hed|' == {f_veg}`.
 */
const refAfterOperator = (
  afterClosingQuote: string
): ParsedRefWithDefault | null => {
  const match = /^\s*(?:==|!=)\s*\(*\s*\{([^{}]+)\}/.exec(afterClosingQuote);
  if (!match) return null;
  return parseRefWithDefault(match[1]);
};

/**
 * Finds the open string literal (`'` or `"`) containing `pos` in `doc`, or
 * `null` when `pos` is outside any string literal (or inside an unclosed
 * `{...}` reference).
 *
 * Uses a forward quote-aware scan over `doc.slice(0, pos)` so earlier strings,
 * escaped quotes, and `{ref, 'default'}` spans never confuse quote pairing.
 */
export const findOpenStringLiteral = (
  doc: string,
  pos: number
): {quote: QuoteChar; quoteStart: number} | null => {
  let inQuote: QuoteChar | null = null;
  let quoteStart = -1;
  let i = 0;

  while (i < pos) {
    const ch = doc[i];
    if (inQuote === null) {
      if (ch === '{') {
        const close = doc.indexOf('}', i + 1);
        if (close === -1 || close >= pos) {
          // Caret is inside an unclosed `{...}` reference, not a string literal.
          return null;
        }
        i = close + 1;
        continue;
      }
      if (ch === "'" || ch === '"') {
        inQuote = ch;
        quoteStart = i;
      }
      i++;
    } else {
      if (ch === '\\') {
        i += 2;
        continue;
      }
      if (ch === inQuote || ch === '\n') {
        inQuote = null;
        quoteStart = -1;
      }
      i++;
    }
  }

  return inQuote !== null && quoteStart !== -1
    ? {quote: inQuote, quoteStart}
    : null;
};

/**
 * Detects whether the caret at `pos` in `doc` is inside a string literal
 * compared via `==` or `!=` against a braced field reference `{ref}`.
 */
export const matchOptionComparison = (
  doc: string,
  pos: number
): OptionComparisonMatch | null => {
  const open = findOpenStringLiteral(doc, pos);
  if (!open) return null;

  const {quote: inQuote, quoteStart} = open;
  const query = unescapeQuery(doc.slice(quoteStart + 1, pos));
  const leftRef = refBeforeOperator(doc.slice(0, quoteStart));
  if (leftRef !== null) {
    return {...leftRef, quote: inQuote, quoteStart, query};
  }

  // Fallback for editing an existing reversed comparison: `'hed|' == {f_veg}`
  const replaceEnd = findReplaceEnd(doc, pos, inQuote);
  if (replaceEnd > pos) {
    const rightRef = refAfterOperator(doc.slice(replaceEnd));
    if (rightRef !== null) {
      return {...rightRef, quote: inQuote, quoteStart, query};
    }
  }

  return null;
};

// Fuzzy keys and weights: stored export value first, display label second.
const VOCAB_SEARCH_KEYS = ['value', 'label'] as const;
const VOCAB_SEARCH_WEIGHTS = [4, 2] as const;

const vocabMatchTier = (option: FieldVocabOption, query: string): number => {
  const val = option.value.toLowerCase();
  const lbl = option.label.toLowerCase();
  if (val === query || lbl === query) return MATCH_EXACT;
  if (val.startsWith(query) || lbl.startsWith(query)) return MATCH_PREFIX;
  return MATCH_FUZZY;
};

/**
 * Searches fixed-vocabulary options.
 *
 * With an empty query, preserves the field's defined option order for browsing.
 * With a query, ranks exact matches, then prefix matches, then weighted fuzzy
 * matches over `value` and `label`.
 */
export const searchVocabOptions = (
  options: FieldVocabOption[],
  query: string,
  limit = 50
): VocabSearchResult[] => {
  const trimmed = query.trim().toLowerCase();
  if (trimmed === '') {
    return options.slice(0, limit).map(option => ({option}));
  }

  return rankExactPrefixFuzzy({
    items: options,
    query: trimmed,
    keyOf: option => option.value,
    matchTier: vocabMatchTier,
    searchKeys: VOCAB_SEARCH_KEYS,
    searchWeights: VOCAB_SEARCH_WEIGHTS,
    compare: (a, b) => b.score - a.score || a.index - b.index,
  })
    .slice(0, limit)
    .map(({item: option, fuzzysort}) => ({option, fuzzysort}));
};

/**
 * Replaces the typed comparison string literal with the chosen option value,
 * closing the quote cleanly and placing the caret right after the closing quote.
 */
export const applyOptionValue = (
  view: EditorView,
  value: string,
  quote: QuoteChar,
  from: number,
  to: number
): void => {
  const doc = view.state.doc.toString();
  const replaceEnd = findReplaceEnd(doc, to, quote);
  const literal = escapeOptionLiteral(value, quote);
  view.dispatch({
    changes: {from, to: replaceEnd, insert: literal},
    selection: {anchor: from + literal.length},
  });
};

/**
 * CodeMirror completion source for fixed-vocabulary comparisons (`{field} == '`).
 *
 * Reads the referenced field's vocabulary from {@link chipCatalogFacet}:
 * - Strict fixed-vocab fields (`allowOther: false`) offer valid options and,
 *   when nothing matches the typed text, still show the valid options to
 *   encourage selecting one.
 * - Fields with "Other" enabled (`allowOther: true`) offer predefined options
 *   plus a custom-value entry that inserts the stored `Other: text` form.
 */
export const optionCompletionSource = (
  context: CompletionContext
): CompletionResult | null => {
  const match = matchOptionComparison(
    context.state.doc.toString(),
    context.pos
  );
  if (!match) return null;

  const model = context.state.facet(chipCatalogFacet).get(match.ref);
  if (!model?.vocab) return null;

  const {options: vocabOptions, allowOther} = model.vocab;
  const query = match.query;
  const trimmed = query.trim();
  const browsing = trimmed === '';
  const defaultValue = match.defaultValue;
  const defaultDisplayLabel =
    defaultValue !== undefined
      ? defaultValue === ''
        ? "Default value: ''"
        : `Default value: ${defaultValue}`
      : undefined;
  const hasCustomDefault =
    defaultValue !== undefined &&
    !vocabOptions.some(opt => opt.value === defaultValue);
  const defaultSection = {name: 'Default value', rank: 1};

  const toCompletion = (
    opt: FieldVocabOption,
    section: Completion['section']
  ): Completion => ({
    label: opt.value,
    displayLabel:
      defaultValue !== undefined && opt.value === defaultValue
        ? defaultDisplayLabel
        : undefined,
    detail: opt.label !== opt.value ? opt.label : undefined,
    section,
    apply: (view, _completion, from, to) =>
      applyOptionValue(view, opt.value, match.quote, from, to),
  });

  const toDefaultCompletion = (): Completion => ({
    label: defaultValue ?? '',
    displayLabel: defaultDisplayLabel,
    section: defaultSection,
    apply: (view, _completion, from, to) =>
      applyOptionValue(view, defaultValue ?? '', match.quote, from, to),
  });

  const defaultMatchesQuery = (): boolean => {
    if (!hasCustomDefault || defaultValue === undefined) return false;
    if (browsing) return true;
    return (
      searchVocabOptions(
        [{value: defaultValue, label: defaultDisplayLabel ?? defaultValue}],
        query
      ).length > 0
    );
  };

  if (!allowOther) {
    if (vocabOptions.length === 0 && !hasCustomDefault) return null;
    const matches = searchVocabOptions(vocabOptions, query);
    const includeDefault = defaultMatchesQuery();

    if (browsing) {
      const section = {
        name: `Options for ${model.label} — select one`,
        rank: 0,
      };
      const options = matches.map(({option}) => toCompletion(option, section));
      if (includeDefault) options.push(toDefaultCompletion());
      return {
        from: match.quoteStart,
        to: context.pos,
        options,
        filter: false,
      };
    }

    if (matches.length > 0 || includeDefault) {
      const section = {name: `Options for ${model.label}`, rank: 0};
      const options = matches.map(({option}) => toCompletion(option, section));
      if (includeDefault) options.push(toDefaultCompletion());
      return {
        from: match.quoteStart,
        to: context.pos,
        options,
        filter: false,
      };
    }

    // Nothing matched the typed text on a strict fixed-vocab field: keep the
    // valid options (and any default value) visible to guide the author back.
    const fallbackSection = {
      name: `No match for "${trimmed}" — select a valid option`,
      rank: 0,
    };
    const options = vocabOptions.map(option =>
      toCompletion(option, fallbackSection)
    );
    if (hasCustomDefault) options.push(toDefaultCompletion());
    return {
      from: match.quoteStart,
      to: context.pos,
      options,
      filter: false,
    };
  }

  // "Other" is enabled: offer predefined options, default value, and custom values.
  const matches = searchVocabOptions(vocabOptions, query);
  const predefinedSection = {
    name: browsing
      ? `Options for ${model.label} (or type a custom value)`
      : `Options for ${model.label}`,
    rank: 0,
  };
  const completions: Completion[] = matches.map(({option}) =>
    toCompletion(option, predefinedSection)
  );
  if (defaultMatchesQuery()) {
    completions.push(toDefaultCompletion());
  }

  const hasExactMatch =
    vocabOptions.some(opt => opt.value === query) ||
    (defaultValue !== undefined && query === defaultValue);
  const customValue = query.startsWith(OTHER_VALUE_PREFIX)
    ? query
    : `${OTHER_VALUE_PREFIX}${query}`;
  if (
    !browsing &&
    !hasExactMatch &&
    customValue.length > OTHER_VALUE_PREFIX.length
  ) {
    completions.push({
      label: customValue,
      displayLabel: `Use "${customValue}"`,
      detail: 'Custom "Other" value',
      section: {name: 'Custom value (Other)', rank: 2},
      apply: (view, _completion, from, to) =>
        applyOptionValue(view, customValue, match.quote, from, to),
    });
  }

  if (completions.length === 0) return null;

  return {
    from: match.quoteStart,
    to: context.pos,
    options: completions,
    filter: false,
  };
};
