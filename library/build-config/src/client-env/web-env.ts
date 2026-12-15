// SPDX-License-Identifier: Apache-2.0
/**
 * Layer 2 — Control Centre ENV schema.
 *
 * Required: VITE_WEB_URL, VITE_API_URL, VITE_APP_URL.
 * Name fields are optional; each falls back to VITE_APP_LONG_TITLE or
 * VITE_APP_SHORT_TITLE, and those fall back to `FAIMS`. Generated env
 * always sets the specific key for each surface.
 */
import {z} from 'zod';
import {
  boolWithDefault,
  enumWithDefault,
  intWithDefault,
  maxLongLivedDaysWithDefault,
  optionalEnum,
  optionalEnvString,
  OptionalCsvSchema,
  parseBugsnagKey,
  requiredEnvUrl,
  resolveInjectedAppVersion,
  stringWithDefault,
} from '../env-coercion.js';
import {
  DEFAULT_LONG_LIVED_TOKEN_DURATION_HINTS,
  ForceRemoteDeletionSchema,
  MapSourceSchema,
  MapStyleSchema,
  SatelliteSourceSchema,
  SHARED_DEFAULTS,
  buildMapConfig,
  deriveNotebookNames,
  resolveLongLivedDurationHints,
} from '../shared-schemas.js';

/** Control Centre `import.meta.env` schema. */
export const WebEnvSchema = z
  .object({
    /** Control Centre origin. Trailing slash is preserved. Required. */
    VITE_WEB_URL: requiredEnvUrl('VITE_WEB_URL', {stripSlash: false}),
    VITE_API_URL: requiredEnvUrl('VITE_API_URL'),
    VITE_APP_URL: requiredEnvUrl('VITE_APP_URL'),
    VITE_APP_LONG_TITLE: optionalEnvString(),
    VITE_APP_SHORT_TITLE: optionalEnvString(),
    VITE_WEB_DOCUMENT_TITLE: optionalEnvString(),
    VITE_WEB_LOGO_TITLE: optionalEnvString(),
    VITE_WEB_LOGO_SUBTITLE: optionalEnvString(),
    VITE_WEB_OPEN_APP_LABEL: optionalEnvString(),
    VITE_WEB_OPEN_APP_TOOLTIP: optionalEnvString(),
    VITE_NOTEBOOK_NAME: stringWithDefault('project'),
    VITE_THEME: stringWithDefault('default'),
    VITE_DEVELOPER_MODE: boolWithDefault(false),
    VITE_FORCE_REMOTE_DELETION: enumWithDefault(
      ForceRemoteDeletionSchema,
      'never'
    ),
    VITE_DELETE_ON_DEACTIVATION: boolWithDefault(false),
    VITE_MAXIMUM_LONG_LIVED_DURATION_DAYS: maxLongLivedDaysWithDefault(
      SHARED_DEFAULTS.maximumLongLivedDurationDays
    ),
    /** CSV of day-duration chips; clamped to the max. */
    VITE_LONG_LIVED_TOKEN_DURATION_HINTS: optionalEnvString(),
    VITE_MAP_SOURCE: enumWithDefault(MapSourceSchema, 'osm'),
    VITE_MAP_SOURCE_KEY: stringWithDefault(''),
    VITE_MAP_STYLE: enumWithDefault(MapStyleSchema, 'basic'),
    VITE_SATELLITE_SOURCE: optionalEnum(SatelliteSourceSchema),
    VITE_BUGSNAG_KEY: optionalEnvString(),
    VITE_DOCS_URL: optionalEnvString(),
    VITE_MAX_DESIGN_FILE_SIZE_MB: intWithDefault(
      SHARED_DEFAULTS.maxDesignFileSizeMb
    ),
    /** CSV of TEAM role ids hidden from dropdowns. */
    VITE_EXCLUDED_TEAM_ROLES: optionalEnvString(),
  })
  .strip();

/** Parsed Control Centre environment variables. */
export type WebEnv = z.infer<typeof WebEnvSchema>;

/** Options for {@link parseWebEnv}. */
export interface ParseWebEnvOptions {
  /** Vite `define` `__APP_VERSION__` (package.json version). */
  appVersion?: string;
}

/**
 * Parse the Control Centre Vite environment into a typed runtime config.
 * Web, API, and app URLs are required. Display names fall back to the
 * long or short title when a surface-specific variable is unset.
 */
export function parseWebEnv(
  raw: Record<string, unknown>,
  options: ParseWebEnvOptions = {}
) {
  const env = WebEnvSchema.parse(raw);
  const names = deriveNotebookNames(env.VITE_NOTEBOOK_NAME);
  const longTitle = env.VITE_APP_LONG_TITLE || 'FAIMS';
  const shortTitle = env.VITE_APP_SHORT_TITLE || longTitle;
  const providedHints = env.VITE_LONG_LIVED_TOKEN_DURATION_HINTS
    ? OptionalCsvSchema.parse(env.VITE_LONG_LIVED_TOKEN_DURATION_HINTS)
        .map(item => Number.parseInt(item, 10))
        .filter(item => Number.isFinite(item) && item > 0)
    : [...DEFAULT_LONG_LIVED_TOKEN_DURATION_HINTS];
  const webUrl = env.VITE_WEB_URL;
  const apiUrl = env.VITE_API_URL;
  const appUrl = env.VITE_APP_URL;

  return {
    ...names,
    documentTitle: env.VITE_WEB_DOCUMENT_TITLE || longTitle,
    logoTitle: env.VITE_WEB_LOGO_TITLE || longTitle,
    logoSubtitle: env.VITE_WEB_LOGO_SUBTITLE || shortTitle,
    openAppLabel: env.VITE_WEB_OPEN_APP_LABEL || `${shortTitle} App`,
    openAppTooltip:
      env.VITE_WEB_OPEN_APP_TOOLTIP ||
      `Open the ${longTitle} data collection app in a new window`,
    docsUrl: env.VITE_DOCS_URL ?? '',
    theme: env.VITE_THEME,
    developerMode: env.VITE_DEVELOPER_MODE,
    forceRemoteDeletion: env.VITE_FORCE_REMOTE_DELETION,
    deleteOnDeactivation: env.VITE_DELETE_ON_DEACTIVATION,
    maximumLongLivedDurationDays:
      env.VITE_MAXIMUM_LONG_LIVED_DURATION_DAYS === 'unlimited'
        ? undefined
        : env.VITE_MAXIMUM_LONG_LIVED_DURATION_DAYS,
    longLivedTokenDurationHints: resolveLongLivedDurationHints(
      providedHints,
      env.VITE_MAXIMUM_LONG_LIVED_DURATION_DAYS
    ),
    mapSource: env.VITE_MAP_SOURCE,
    mapSourceKey: env.VITE_MAP_SOURCE_KEY,
    mapStyle: env.VITE_MAP_STYLE,
    satelliteSource: env.VITE_SATELLITE_SOURCE,
    bugsnagApiKey: parseBugsnagKey(env.VITE_BUGSNAG_KEY),
    webUrl,
    apiUrl,
    appUrl,
    excludedTeamRoles: OptionalCsvSchema.parse(
      env.VITE_EXCLUDED_TEAM_ROLES ?? ''
    ),
    maxDesignFileSizeMb: env.VITE_MAX_DESIGN_FILE_SIZE_MB,
    maxDesignFileSizeBytes: env.VITE_MAX_DESIGN_FILE_SIZE_MB * 1024 * 1024,
    webHomeUrl: `${webUrl.replace(/\/$/, '')}/`,
    signinPath: `${apiUrl}/login?redirect=${webUrl}`,
    appTokenReturnPath: `${appUrl}/auth-return`,
    mapConfig: buildMapConfig({
      mapSource: env.VITE_MAP_SOURCE,
      mapSourceKey: env.VITE_MAP_SOURCE_KEY,
      mapStyle: env.VITE_MAP_STYLE,
      satelliteSource: env.VITE_SATELLITE_SOURCE,
    }),
    appVersion: resolveInjectedAppVersion(options.appVersion),
  };
}

/** Typed Control Centre runtime config produced by {@link parseWebEnv}. */
export type WebRuntimeConfig = ReturnType<typeof parseWebEnv>;
