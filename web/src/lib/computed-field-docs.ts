// SPDX-License-Identifier: Apache-2.0

/** Published user-guide paths for the two computed field types. */
export const COMPUTED_NUMBER_DOC_PATH =
  '/field-types/number-fields/computed-number-field.html';
export const COMPUTED_TEXT_DOC_PATH =
  '/field-types/text-fields/computed-text-field.html';

/** Used when this Control Centre build has no docs site URL. */
export const COMPUTED_NUMBER_DOC_FALLBACK =
  'https://github.com/FAIMS/FAIMS3/blob/main/docs/user/field-types/number-fields/computed-number-field.md';
export const COMPUTED_TEXT_DOC_FALLBACK =
  'https://github.com/FAIMS/FAIMS3/blob/main/docs/user/field-types/text-fields/computed-text-field.md';

/**
 * Absolute URL for the expression syntax guide of a computed field. Pass
 * `config.docsUrl` from the Control Centre so this helper stays free of env
 * parsing.
 *
 * @param docsUrl - The deployment's docs site, or '' when it has none.
 * @param isText - True for Computed Text, false for Computed Number.
 */
export function computedFieldDocsUrl(docsUrl: string, isText: boolean): string {
  if (docsUrl) {
    const path = isText ? COMPUTED_TEXT_DOC_PATH : COMPUTED_NUMBER_DOC_PATH;
    return `${docsUrl.replace(/\/$/, '')}${path}`;
  }
  return isText ? COMPUTED_TEXT_DOC_FALLBACK : COMPUTED_NUMBER_DOC_FALLBACK;
}
