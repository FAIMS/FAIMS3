// SPDX-License-Identifier: Apache-2.0
/**
 * @file Unit tests for exact / prefix / fuzzy tiered ranking.
 */

import {describe, expect, it} from 'vitest';
import {
  MATCH_EXACT,
  MATCH_FUZZY,
  MATCH_PREFIX,
  rankExactPrefixFuzzy,
} from './tieredSearch';

type Item = {
  id: string;
  name: string;
  alias: string;
};

const tierFor = (item: Item, query: string): number => {
  const n = item.name.toLowerCase();
  const a = item.alias.toLowerCase();
  if (n === query || a === query) return MATCH_EXACT;
  if (n.startsWith(query) || a.startsWith(query)) return MATCH_PREFIX;
  return MATCH_FUZZY;
};

describe('rankExactPrefixFuzzy', () => {
  it('ranks exact matches before prefix matches before fuzzy matches', () => {
    const items: Item[] = [
      {id: 'fuzzy', name: 'my_c_a_t_item', alias: 'fuzzy'},
      {id: 'prefix', name: 'catalog', alias: 'list'},
      {id: 'exact', name: 'cat', alias: 'feline'},
    ];

    const hits = rankExactPrefixFuzzy({
      items,
      query: 'cat',
      keyOf: item => item.id,
      matchTier: tierFor,
      searchKeys: ['name', 'alias'],
      searchWeights: [4, 2],
      compare: (a, b) => b.score - a.score || a.index - b.index,
    });

    expect(hits.map(h => h.item.id)).toEqual(['exact', 'prefix', 'fuzzy']);
    expect(hits.map(h => h.tier)).toEqual([
      MATCH_EXACT,
      MATCH_PREFIX,
      MATCH_FUZZY,
    ]);
  });

  it('applies custom tie-break comparator within the same tier', () => {
    const items: Item[] = [
      {id: 'b', name: 'alpha_two', alias: ''},
      {id: 'a', name: 'alpha_one', alias: ''},
    ];

    const hits = rankExactPrefixFuzzy({
      items,
      query: 'alpha',
      keyOf: item => item.id,
      matchTier: tierFor,
      searchKeys: ['name'],
      searchWeights: [1],
      compare: (a, b) => a.item.id.localeCompare(b.item.id),
    });

    expect(hits.map(h => h.item.id)).toEqual(['a', 'b']);
  });

  it('retains exact or prefix matches even when fuzzysort drops them below threshold', () => {
    // A very long string with a prefix match can fall below fuzzysort's threshold
    const longPrefix = 'ab' + 'z'.repeat(500);
    const items: Item[] = [
      {id: 'long_prefix', name: longPrefix, alias: ''},
      {id: 'exact_alias', name: 'unrelated', alias: 'ab'},
      {id: 'nomatch', name: 'xyz', alias: 'uvw'},
    ];

    const hits = rankExactPrefixFuzzy({
      items,
      query: 'ab',
      keyOf: item => item.id,
      matchTier: tierFor,
      searchKeys: ['name', 'alias'],
      searchWeights: [4, 2],
      compare: (a, b) => b.score - a.score || a.index - b.index,
    });

    expect(hits.map(h => h.item.id)).toEqual(['exact_alias', 'long_prefix']);
  });
});
