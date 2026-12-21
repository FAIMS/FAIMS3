// SPDX-License-Identifier: Apache-2.0
import {describe, expect, it} from 'vitest';
import {
  COMPUTED_NUMBER_DOC_FALLBACK,
  COMPUTED_NUMBER_DOC_PATH,
  COMPUTED_TEXT_DOC_FALLBACK,
  COMPUTED_TEXT_DOC_PATH,
  computedFieldDocsUrl,
} from './computed-field-docs';

describe('computedFieldDocsUrl', () => {
  it('joins the deployment docs site with the page for the field type', () => {
    expect(computedFieldDocsUrl('https://docs.fieldmark.app', false)).toBe(
      `https://docs.fieldmark.app${COMPUTED_NUMBER_DOC_PATH}`
    );
    expect(computedFieldDocsUrl('https://docs.example.org/', true)).toBe(
      `https://docs.example.org${COMPUTED_TEXT_DOC_PATH}`
    );
  });

  it('falls back to the repository page when no docs site is configured', () => {
    expect(computedFieldDocsUrl('', false)).toBe(COMPUTED_NUMBER_DOC_FALLBACK);
    expect(computedFieldDocsUrl('', true)).toBe(COMPUTED_TEXT_DOC_FALLBACK);
  });
});
