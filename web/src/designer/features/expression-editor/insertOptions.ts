// SPDX-License-Identifier: Apache-2.0
/**
 * @file Everything that can be inserted into an expression (fields, parent
 * and linked fields, notebook metadata, functions, constants) as one list,
 * with one ranked search over it. The search is separate from any control so
 * a picker and an in-editor popup can share the same results.
 */

import {
  encodeConstantRef,
  EXPRESSION_CONSTANTS,
  EXPRESSION_FUNCTION_INFO,
} from '@faims3/data-model';
import type {FieldSearchEntry} from '../field-search';
import {weightedFuzzySearch} from '../search';

/** What an option inserts. */
export type InsertKind =
  | 'field'
  | 'parent'
  | 'linked'
  | 'metadata'
  | 'function'
  | 'constant';

/** Label for one option of each kind, shown on a search result. */
export const INSERT_KIND_LABELS: Record<InsertKind, string> = {
  field: 'Field',
  parent: 'Parent field',
  linked: 'Linked record field',
  metadata: 'Notebook metadata',
  function: 'Function',
  constant: 'Constant',
};

/** Heading for each kind when browsing with no query, in display order. */
export const INSERT_GROUP_LABELS: Record<InsertKind, string> = {
  field: 'Fields',
  parent: 'Parent fields',
  linked: 'Linked record fields',
  metadata: 'Notebook metadata',
  function: 'Functions',
  constant: 'Constants',
};

/** One-word label for each kind, for the picker's filter checkboxes. */
export const INSERT_FILTER_LABELS: Record<InsertKind, string> = {
  field: 'Fields',
  parent: 'Parents',
  linked: 'Linked',
  metadata: 'Metadata',
  function: 'Functions',
  constant: 'Constants',
};

/** Every kind, in display order. */
export const INSERT_KINDS = Object.keys(INSERT_GROUP_LABELS) as InsertKind[];

// Every form offers fields, functions and constants. The kind filter is only
// offered when there are more kinds than that to narrow down.
const KINDS_ALWAYS_PRESENT = 3;

/**
 * Whether the options span enough kinds for the kind filter to be offered.
 *
 * @param options - From buildInsertOptions.
 */
export const hasInsertKindFilter = (options: {kind: InsertKind}[]): boolean =>
  new Set(options.map(option => option.kind)).size > KINDS_ALWAYS_PRESENT;

/**
 * The options left once the kind filter is applied, for the Insert picker
 * and the `@` popup alike. Hidden kinds are ignored while no filter is
 * offered, so a kind cannot stay hidden with no checkbox to bring it back.
 *
 * @param options - From buildInsertOptions.
 * @param hiddenKinds - Kinds unticked in the filter.
 */
export const visibleInsertOptions = (
  options: InsertOption[],
  hiddenKinds: ReadonlySet<InsertKind>
): InsertOption[] =>
  hiddenKinds.size === 0 || !hasInsertKindFilter(options)
    ? options
    : options.filter(option => !hiddenKinds.has(option.kind));

/** One thing that can be inserted into an expression. */
export type InsertOption = {
  kind: InsertKind;
  /** Unique across kinds. */
  key: string;
  /** The reference to put in braces, or the function name. */
  value: string;
  /** Primary search text: field heading, function or constant name. */
  name: string;
  /** Shown in place of `name` when set, e.g. a function's signature. */
  title?: string;
  /** Secondary line: helper text, description or value. Searchable. */
  detail: string;
  /** Where a field lives, e.g. `Form › Section`. Not searched. */
  location: string;
  /** Other words that find this option exactly, e.g. `average` for avg. */
  keywords: string[];
  /** `keywords` joined, for fuzzy matching. */
  keywordText: string;
};

/** A reference offered by one of the editor's lookups. */
export type InsertReference = {ref: string; label: string};

/** Builds one option; fills in the key and the joined keywords. */
const option = (
  kind: InsertKind,
  value: string,
  name: string,
  rest: Partial<Pick<InsertOption, 'title' | 'detail' | 'location'>> & {
    keywords?: string[];
  } = {}
): InsertOption => ({
  kind,
  key: `${kind}:${value}`,
  value,
  name,
  title: rest.title,
  detail: rest.detail ?? '',
  location: rest.location ?? '',
  keywords: rest.keywords ?? [],
  keywordText: (rest.keywords ?? []).join(' '),
});

/**
 * Builds the full list of options for one computed field.
 *
 * @param fields - The form's referenceable fields.
 * @param parentFields - Fields on possible parent forms.
 * @param linkedFields - Fields on records linked through a single-link field.
 * @param metadata - The notebook's referenceable custom metadata.
 */
export const buildInsertOptions = ({
  fields,
  parentFields,
  linkedFields,
  metadata,
}: {
  fields: FieldSearchEntry[];
  parentFields: InsertReference[];
  linkedFields: InsertReference[];
  metadata: InsertReference[];
}): InsertOption[] => [
  ...fields.map(entry =>
    option('field', entry.fieldId, entry.label, {
      detail: entry.helperText,
      location:
        entry.viewSetLabel && entry.sectionLabel
          ? `${entry.viewSetLabel} › ${entry.sectionLabel}`
          : entry.viewSetLabel,
    })
  ),
  ...parentFields.map(({ref, label}) => option('parent', ref, label)),
  ...linkedFields.map(({ref, label}) => option('linked', ref, label)),
  ...metadata.map(({ref, label}) => option('metadata', ref, label)),
  ...EXPRESSION_FUNCTION_INFO.map(fn =>
    option('function', fn.name, fn.name, {
      title: fn.signature,
      detail: fn.description,
      keywords: fn.keywords,
    })
  ),
  ...[...EXPRESSION_CONSTANTS].map(([name, value]) =>
    option('constant', encodeConstantRef(name), name, {
      detail: `≈ ${value.toPrecision(6)}`,
    })
  ),
];

/** One search result, with fuzzysort metadata for highlighting when present. */
export type InsertSearchResult = {
  option: InsertOption;
  fuzzysort?: Fuzzysort.KeysResult<InsertOption>;
};

// Fuzzy keys and weights: name first, then the reference and keywords, then
// the secondary line.
const SEARCH_KEYS = ['name', 'value', 'keywordText', 'detail'] as const;
const SEARCH_WEIGHTS = [4, 3, 3, 1] as const;

// Match tiers, best first. A tier always outranks the fuzzy score, so a
// short name such as avg cannot be pushed down by a long field heading.
const EXACT = 0;
const PREFIX = 1;
const FUZZY = 2;

/** The best tier `query` (lower case) reaches on an option's name or keywords. */
const matchTier = (candidate: InsertOption, query: string): number => {
  const words = [candidate.name, ...candidate.keywords].map(word =>
    word.toLowerCase()
  );
  if (words.includes(query)) return EXACT;
  return words.some(word => word.startsWith(query)) ? PREFIX : FUZZY;
};

// Within the exact and prefix tiers: functions first, constants last. There
// are few of either, and a function is the hardest thing to find otherwise.
const tieRank = (kind: InsertKind): number =>
  kind === 'function' ? 0 : kind === 'constant' ? 2 : 1;

/**
 * Searches the options.
 *
 * With no query, returns every option grouped by kind and sorted by name,
 * for browsing. With a query, returns one ranked list: exact matches on a
 * name or keyword, then names or keywords that start with the query, then
 * fuzzy matches by score.
 *
 * @param options - From {@link buildInsertOptions}.
 * @param query - Text typed by the author.
 * @param limit - Most results to return for a query.
 */
export const searchInsertOptions = (
  options: InsertOption[],
  query: string,
  limit = 50
): InsertSearchResult[] => {
  const trimmed = query.trim().toLowerCase();
  if (trimmed === '') {
    return [...options]
      .sort(
        (a, b) =>
          INSERT_KINDS.indexOf(a.kind) - INSERT_KINDS.indexOf(b.kind) ||
          a.name.localeCompare(b.name, undefined, {sensitivity: 'base'})
      )
      .map(candidate => ({option: candidate}));
  }

  const ranked = new Map<
    string,
    InsertSearchResult & {tier: number; score: number}
  >();
  for (const match of weightedFuzzySearch(options, trimmed, SEARCH_KEYS, {
    weights: SEARCH_WEIGHTS,
    limit: options.length,
  })) {
    ranked.set(match.obj.key, {
      option: match.obj,
      fuzzysort: match.fuzzysort,
      tier: matchTier(match.obj, trimmed),
      score: match.score,
    });
  }
  // An exact or prefix match counts even if the fuzzy search dropped it.
  for (const candidate of options) {
    const tier = matchTier(candidate, trimmed);
    if (tier !== FUZZY && !ranked.has(candidate.key)) {
      ranked.set(candidate.key, {option: candidate, tier, score: 0});
    }
  }

  return [...ranked.values()]
    .sort(
      (a, b) =>
        a.tier - b.tier ||
        (a.tier === FUZZY
          ? 0
          : tieRank(a.option.kind) - tieRank(b.option.kind)) ||
        b.score - a.score ||
        a.option.name.localeCompare(b.option.name)
    )
    .slice(0, limit)
    .map(({option: candidate, fuzzysort}) => ({option: candidate, fuzzysort}));
};
