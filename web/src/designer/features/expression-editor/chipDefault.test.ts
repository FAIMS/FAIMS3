// SPDX-License-Identifier: Apache-2.0
/**
 * @file Tests for converting chip defaults between stored literal and input text.
 */
import {describe, expect, it} from 'vitest';
import {decodeDefault, encodeDefault} from './chipDefault';

describe('encodeDefault', () => {
  it('treats empty input as no default', () => {
    expect(encodeDefault('', 'number')).toEqual({ok: true, source: undefined});
    expect(encodeDefault('  ', 'number')).toEqual({
      ok: true,
      source: undefined,
    });
    expect(encodeDefault('', 'string')).toEqual({ok: true, source: undefined});
    expect(encodeDefault('', 'boolean')).toEqual({ok: true, source: undefined});
  });

  it('encodes numbers, including negatives and decimals', () => {
    expect(encodeDefault('0', 'number')).toEqual({ok: true, source: '0'});
    expect(encodeDefault(' -1.50 ', 'number')).toEqual({
      ok: true,
      source: '-1.5',
    });
  });

  it('rejects text that is not a number', () => {
    expect(encodeDefault('abc', 'number').ok).toBe(false);
  });

  it('quotes text and escapes quotes and backslashes', () => {
    expect(encodeDefault('n/a', 'string')).toEqual({ok: true, source: "'n/a'"});
    expect(encodeDefault("it's", 'string')).toEqual({
      ok: true,
      source: "'it\\'s'",
    });
    expect(encodeDefault('a\\b', 'string')).toEqual({
      ok: true,
      source: "'a\\\\b'",
    });
  });

  it('rejects braces in text', () => {
    expect(encodeDefault('a}b', 'string').ok).toBe(false);
    expect(encodeDefault('{a', 'string').ok).toBe(false);
  });

  it('accepts only true or false for a true/false field', () => {
    expect(encodeDefault('true', 'boolean')).toEqual({
      ok: true,
      source: 'true',
    });
    expect(encodeDefault('yes', 'boolean').ok).toBe(false);
  });
});

describe('decodeDefault', () => {
  it('shows nothing when there is no default', () => {
    expect(decodeDefault(undefined, 'number')).toBe('');
  });

  it('shows numbers and true/false as stored', () => {
    expect(decodeDefault('-1.5', 'number')).toBe('-1.5');
    expect(decodeDefault('false', 'boolean')).toBe('false');
  });

  it('unquotes text and reverses the escaping', () => {
    expect(decodeDefault("'n/a'", 'string')).toBe('n/a');
    expect(decodeDefault('"n/a"', 'string')).toBe('n/a');
    expect(decodeDefault("'it\\'s'", 'string')).toBe("it's");
  });

  it('round-trips text through encode and decode', () => {
    for (const text of ['plain', "it's", 'a\\b', 'a, b', ' spaced ']) {
      const encoded = encodeDefault(text, 'string');
      expect(encoded.ok && decodeDefault(encoded.source, 'string')).toBe(text);
    }
  });
});
