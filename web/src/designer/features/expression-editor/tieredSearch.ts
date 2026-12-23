// SPDX-License-Identifier: Apache-2.0
/**
 * @file Exact / prefix / fuzzy ranking shared by the `@` insert popup and
 * the fixed-vocab option popup.
 */

import {weightedFuzzySearch} from '../search';

// Match tiers, best first. A tier always outranks the fuzzy score, so a
// short name such as avg cannot be pushed down by a long field heading.
/** Highest match tier: exact match on the query. */
export const MATCH_EXACT = 0;
/** Middle match tier: prefix match on the query. */
export const MATCH_PREFIX = 1;
/** Lowest match tier: fuzzy match on the query. */
export const MATCH_FUZZY = 2;

/** One ranked hit, with the original list index for a stable tie-break. */
export type TieredSearchHit<T> = {
  item: T;
  fuzzysort?: Fuzzysort.KeysResult<T>;
  tier: number;
  score: number;
  index: number;
};

/**
 * Ranks `items` for a non-empty lower-cased query.
 *
 * Exact matches, then prefix matches, then weighted fuzzy matches. An exact
 * or prefix match is kept even if fuzzysort dropped it below threshold.
 *
 * @param args.compare - Tie-break after tier. Callers add score and their own
 *   secondary keys (kind, name, or original order).
 */
export const rankExactPrefixFuzzy = <T extends object>(args: {
  items: T[];
  query: string;
  keyOf: (item: T) => string;
  matchTier: (item: T, query: string) => number;
  searchKeys: ReadonlyArray<keyof T & string>;
  searchWeights: readonly number[];
  compare: (a: TieredSearchHit<T>, b: TieredSearchHit<T>) => number;
}): TieredSearchHit<T>[] => {
  const {items, query, keyOf, matchTier, searchKeys, searchWeights, compare} =
    args;
  const ranked = new Map<string, TieredSearchHit<T>>();
  const indexOf = new Map(items.map((item, index) => [keyOf(item), index]));

  for (const match of weightedFuzzySearch(items, query, searchKeys, {
    weights: searchWeights,
    limit: items.length,
  })) {
    const key = keyOf(match.obj);
    ranked.set(key, {
      item: match.obj,
      fuzzysort: match.fuzzysort,
      tier: matchTier(match.obj, query),
      score: match.score,
      index: indexOf.get(key) ?? 0,
    });
  }

  // An exact or prefix match counts even if the fuzzy search dropped it.
  for (const [index, item] of items.entries()) {
    const tier = matchTier(item, query);
    const key = keyOf(item);
    if (tier !== MATCH_FUZZY && !ranked.has(key)) {
      ranked.set(key, {item, tier, score: 0, index});
    }
  }

  return [...ranked.values()].sort((a, b) => a.tier - b.tier || compare(a, b));
};
