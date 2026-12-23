// SPDX-License-Identifier: Apache-2.0
/**
 * Layer 2 — mobile app / PWA ENV schema.
 *
 * Required: VITE_CONDUCTOR_URL, VITE_APP_ID.
 * Name fields are optional; each falls back to VITE_APP_LONG_TITLE or
 * VITE_APP_SHORT_TITLE, and those fall back to `FAIMS`. Generated env
 * always sets the specific key for each surface.
 * Conditionally required: VITE_AUTOSUGGEST_MAPBOX_KEY (source=mapbox);
 * MapTiler key or map-tile key when source=maptiler.
 */
import {z} from 'zod';
import {
  boolWithDefault,
  enumWithDefault,
  intWithDefault,
  optionalEnum,
  optionalEnvString,
  parseBugsnagKey,
  requiredEnvString,
  requiredUrlCsv,
  resolveInjectedAppVersion,
  sanitizeCommitVersion,
  stringWithDefault,
  UpperCsvSchema,
} from '../env-coercion.js';
import {
  AutosuggestSourceSchema,
  ForceRemoteDeletionSchema,
  GpsTrackMaxPointsSchema,
  MapSourceSchema,
  MapStyleSchema,
  NavigationStyleSchema,
  NotebookListTypeSchema,
  SatelliteSourceSchema,
  SHARED_DEFAULTS,
  buildMapConfig,
  clampOfflineMaps,
  deriveNotebookNames,
  resolveMapTilerApiKey,
  validateMapAndAutosuggestKeys,
} from '../shared-schemas.js';

/** App `import.meta.env` schema. */
export const AppEnvSchema = z
  .object({
    /** One or more Conductor URLs (CSV). Required. */
    VITE_CONDUCTOR_URL: requiredUrlCsv('VITE_CONDUCTOR_URL'),
    VITE_APP_ID: requiredEnvString('VITE_APP_ID'),
    VITE_APP_LONG_TITLE: optionalEnvString(),
    VITE_APP_SHORT_TITLE: optionalEnvString(),
    VITE_APP_BROWSER_TITLE: optionalEnvString(),
    VITE_APP_SIGN_IN_TITLE: optionalEnvString(),
    VITE_APP_TITLE_BAR: optionalEnvString(),
    VITE_APP_ABOUT_NAME: optionalEnvString(),
    VITE_APP_SUPPORT_SUBJECT: optionalEnvString(),
    VITE_APP_MAP_ATTRIBUTION: optionalEnvString(),
    VITE_THEME: stringWithDefault('default'),
    VITE_CLUSTER_ADMIN_GROUP_NAME: stringWithDefault('cluster-admin'),
    /** Lowercase singular notebook noun. */
    VITE_NOTEBOOK_NAME: stringWithDefault('notebook'),
    VITE_NOTEBOOK_LIST_TYPE: enumWithDefault(NotebookListTypeSchema, 'tabs'),
    VITE_NAVIGATION: enumWithDefault(NavigationStyleSchema, 'none'),
    VITE_SUPPORT_EMAIL: stringWithDefault('support@fieldmark.au'),
    VITE_APP_PRIVACY_POLICY_URL: stringWithDefault(
      'https://fieldnote.au/privacy'
    ),
    VITE_APP_CONTACT_URL: optionalEnvString(),
    VITE_DIRECTORY_USERNAME: optionalEnvString(),
    VITE_DIRECTORY_PASSWORD: optionalEnvString(),
    VITE_MAP_SOURCE: enumWithDefault(MapSourceSchema, 'osm'),
    VITE_MAP_SOURCE_KEY: stringWithDefault(''),
    VITE_MAP_STYLE: enumWithDefault(MapStyleSchema, 'basic'),
    VITE_SATELLITE_SOURCE: optionalEnum(SatelliteSourceSchema),
    VITE_OFFLINE_MAPS: boolWithDefault(true),
    VITE_AUTOSUGGEST_SOURCE: enumWithDefault(AutosuggestSourceSchema, 'none'),
    VITE_AUTOSUGGEST_MAPBOX_KEY: optionalEnvString(),
    VITE_AUTOSUGGEST_MAPTILER_KEY: optionalEnvString(),
    /** ISO 3166-1 alpha-2 CSV. */
    VITE_MAPBOX_ADDRESS_COUNTRY: stringWithDefault('AU'),
    VITE_MAPTILER_ADDRESS_COUNTRY: stringWithDefault('AU'),
    VITE_POUCH_BATCH_SIZE: intWithDefault(SHARED_DEFAULTS.pouchBatchSize),
    VITE_POUCH_BATCHES_LIMIT: intWithDefault(SHARED_DEFAULTS.pouchBatchesLimit),
    VITE_SYNC_PUSH_ONLY_RECORD_THRESHOLD: intWithDefault(
      SHARED_DEFAULTS.syncPushOnlyRecordThreshold
    ),
    VITE_TOKEN_REFRESH_INTERVAL_MS: intWithDefault(
      SHARED_DEFAULTS.tokenRefreshIntervalMs
    ),
    VITE_TOKEN_REFRESH_WINDOW_MS: intWithDefault(
      SHARED_DEFAULTS.tokenRefreshWindowMs
    ),
    VITE_LOGIN_BANNER_GRACE_MS: intWithDefault(
      SHARED_DEFAULTS.loginBannerGraceMs
    ),
    VITE_IGNORE_TOKEN_EXP: boolWithDefault(false),
    /** `allow` destroys local DBs after archive; `never` only closes them. */
    VITE_FORCE_REMOTE_DELETION: enumWithDefault(
      ForceRemoteDeletionSchema,
      'never'
    ),
    /** Wipe local Pouch data on manual deactivate. */
    VITE_DELETE_ON_DEACTIVATION: boolWithDefault(false),
    /**
     * Clear local PouchDB pull checkpoints when a user's read visibility widens
     * (e.g. guest -> contributor under couch-auth-proxy). Default true.
     */
    VITE_RESTART_SYNC_CHECKPOINT_ON_AUTH_UPGRADE: boolWithDefault(true),
    VITE_ATTACHMENT_SERVICE_TYPE: stringWithDefault('COUCH'),
    VITE_ATTACHMENT_DOCUMENT_ID_PREFIX: optionalEnvString(),
    VITE_MIGRATE_OLD_DATABASES: boolWithDefault(false),
    VITE_SHOW_WIPE: boolWithDefault(true),
    VITE_SHOW_POUCHDB_BROWSER: boolWithDefault(true),
    /** About Build JSONL dump of on-device databases. Default true. */
    VITE_SHOW_ON_DEVICE_BACKUP: boolWithDefault(true),
    VITE_SHOW_NEW_NOTEBOOK: boolWithDefault(true),
    VITE_SHOW_RECORD_SUMMARY_COUNTS: boolWithDefault(true),
    VITE_SHOW_STATUS_TAB: boolWithDefault(true),
    /** Most points any GPS track can hold, whatever its field allows. */
    VITE_GPS_TRACK_MAX_POINTS: intWithDefault(
      SHARED_DEFAULTS.gpsTrackMaxPoints
    ).pipe(GpsTrackMaxPointsSchema),
    VITE_DEBUG_APP: boolWithDefault(false),
    VITE_DEBUG_POUCHDB: boolWithDefault(false),
    /**
     * iOS and Android WebView inspection (Safari / Chrome DevTools).
     * Production must stay false.
     */
    VITE_WEB_CONTENTS_DEBUGGING_ENABLED: boolWithDefault(false),
    /**
     * On Android, block screenshots, screen recording, and the app-switcher
     * preview. Default false: capture is allowed.
     */
    VITE_SCREEN_CAPTURE_BLOCKED: boolWithDefault(false),
    VITE_COMMIT_VERSION: optionalEnvString(),
    VITE_BUGSNAG_KEY: optionalEnvString(),
    /** Used only to detect `runningUnderTest` (`test`). */
    NODE_ENV: optionalEnvString(),
  })
  .strip()
  .superRefine((data, ctx) => {
    validateMapAndAutosuggestKeys(
      {
        mapSource: data.VITE_MAP_SOURCE,
        mapSourceKey: data.VITE_MAP_SOURCE_KEY,
        autosuggestSource: data.VITE_AUTOSUGGEST_SOURCE,
        autosuggestMapboxKey: data.VITE_AUTOSUGGEST_MAPBOX_KEY ?? '',
        autosuggestMapTilerKey: data.VITE_AUTOSUGGEST_MAPTILER_KEY ?? '',
      },
      ctx,
      {
        mapbox: ['VITE_AUTOSUGGEST_MAPBOX_KEY'],
        tiler: ['VITE_AUTOSUGGEST_MAPTILER_KEY'],
      }
    );
  });

/** Parsed mobile-app / PWA environment variables. */
export type AppEnv = z.infer<typeof AppEnvSchema>;

/** Options for {@link parseAppEnv}. */
export interface ParseAppEnvOptions {
  /** Vite `define` `__APP_VERSION__` (package.json version). */
  appVersion?: string;
  runningUnderTest?: boolean;
}

/**
 * Parse the mobile-app / PWA Vite environment into a typed runtime config.
 * Conductor URL and app id are required. Display names fall back to the
 * long or short title when a surface-specific variable is unset.
 */
export function parseAppEnv(
  raw: Record<string, unknown>,
  options: ParseAppEnvOptions = {}
) {
  const env = AppEnvSchema.parse(raw);
  const names = deriveNotebookNames(env.VITE_NOTEBOOK_NAME);
  const longTitle = env.VITE_APP_LONG_TITLE || 'FAIMS';
  const shortTitle = env.VITE_APP_SHORT_TITLE || longTitle;
  const maps = {
    mapSource: env.VITE_MAP_SOURCE,
    mapSourceKey: env.VITE_MAP_SOURCE_KEY,
    autosuggestSource: env.VITE_AUTOSUGGEST_SOURCE,
    autosuggestMapboxKey: env.VITE_AUTOSUGGEST_MAPBOX_KEY ?? '',
    autosuggestMapTilerKey: env.VITE_AUTOSUGGEST_MAPTILER_KEY ?? '',
  };

  let directoryAuth: {username: string; password: string} | undefined;
  if (env.VITE_DIRECTORY_USERNAME && env.VITE_DIRECTORY_PASSWORD) {
    directoryAuth = {
      username: env.VITE_DIRECTORY_USERNAME,
      password: env.VITE_DIRECTORY_PASSWORD,
    };
  }

  return {
    debugPouchdb: env.VITE_DEBUG_POUCHDB,
    debugApp: env.VITE_DEBUG_APP,
    webContentsDebuggingEnabled: env.VITE_WEB_CONTENTS_DEBUGGING_ENABLED,
    screenCaptureBlocked: env.VITE_SCREEN_CAPTURE_BLOCKED,
    showPouchdbBrowser: env.VITE_SHOW_POUCHDB_BROWSER,
    showWipe: env.VITE_SHOW_WIPE,
    showOnDeviceBackup: env.VITE_SHOW_ON_DEVICE_BACKUP,
    showNewNotebook: env.VITE_SHOW_NEW_NOTEBOOK,
    showRecordSummaryCounts: env.VITE_SHOW_RECORD_SUMMARY_COUNTS,
    showStatusTab: env.VITE_SHOW_STATUS_TAB,
    gpsTrackMaxPoints: env.VITE_GPS_TRACK_MAX_POINTS,
    pouchBatchSize: env.VITE_POUCH_BATCH_SIZE,
    pouchBatchesLimit: env.VITE_POUCH_BATCHES_LIMIT,
    syncPushOnlyRecordThreshold: env.VITE_SYNC_PUSH_ONLY_RECORD_THRESHOLD,
    notebookListType: env.VITE_NOTEBOOK_LIST_TYPE,
    ...names,
    appId: env.VITE_APP_ID,
    browserTitle: env.VITE_APP_BROWSER_TITLE || longTitle,
    signInTitle: env.VITE_APP_SIGN_IN_TITLE || longTitle,
    titleBar: env.VITE_APP_TITLE_BAR || shortTitle,
    aboutName: env.VITE_APP_ABOUT_NAME || longTitle,
    supportSubject: env.VITE_APP_SUPPORT_SUBJECT || `${longTitle} Support`,
    mapAttribution: env.VITE_APP_MAP_ATTRIBUTION || longTitle,
    privacyPolicyUrl: env.VITE_APP_PRIVACY_POLICY_URL,
    contactUrl: env.VITE_APP_CONTACT_URL ?? '',
    supportEmail: env.VITE_SUPPORT_EMAIL,
    theme: env.VITE_THEME,
    clusterAdminGroupName: env.VITE_CLUSTER_ADMIN_GROUP_NAME,
    tokenRefreshIntervalMs: env.VITE_TOKEN_REFRESH_INTERVAL_MS,
    tokenRefreshWindowMs: env.VITE_TOKEN_REFRESH_WINDOW_MS,
    loginBannerGraceMs: env.VITE_LOGIN_BANNER_GRACE_MS,
    ignoreTokenExp: env.VITE_IGNORE_TOKEN_EXP,
    mapSource: env.VITE_MAP_SOURCE,
    mapSourceKey: env.VITE_MAP_SOURCE_KEY,
    mapStyle: env.VITE_MAP_STYLE,
    satelliteSource: env.VITE_SATELLITE_SOURCE,
    navigationStyle: env.VITE_NAVIGATION,
    migrateOldDatabases: env.VITE_MIGRATE_OLD_DATABASES,
    forceRemoteDeletion: env.VITE_FORCE_REMOTE_DELETION,
    deleteOnDeactivation: env.VITE_DELETE_ON_DEACTIVATION,
    restartSyncCheckpointOnAuthUpgrade:
      env.VITE_RESTART_SYNC_CHECKPOINT_ON_AUTH_UPGRADE,
    attachmentServiceType: env.VITE_ATTACHMENT_SERVICE_TYPE,
    attachmentDocumentIdPrefix: env.VITE_ATTACHMENT_DOCUMENT_ID_PREFIX,
    bugsnagKey: parseBugsnagKey(env.VITE_BUGSNAG_KEY),
    mapboxAccessToken: env.VITE_AUTOSUGGEST_MAPBOX_KEY,
    mapboxAddressCountry: UpperCsvSchema.parse(env.VITE_MAPBOX_ADDRESS_COUNTRY),
    maptilerAddressCountry: UpperCsvSchema.parse(
      env.VITE_MAPTILER_ADDRESS_COUNTRY
    ),
    autosuggestSource: env.VITE_AUTOSUGGEST_SOURCE,
    conductorUrls: env.VITE_CONDUCTOR_URL,
    directoryAuth,
    runningUnderTest: options.runningUnderTest ?? env.NODE_ENV === 'test',
    maptilerApiKey: resolveMapTilerApiKey(maps),
    offlineMaps: clampOfflineMaps(env.VITE_MAP_SOURCE, env.VITE_OFFLINE_MAPS),
    appVersion: resolveInjectedAppVersion(options.appVersion),
    commitHash: sanitizeCommitVersion(env.VITE_COMMIT_VERSION),
    mapConfig: buildMapConfig({
      mapSource: env.VITE_MAP_SOURCE,
      mapSourceKey: env.VITE_MAP_SOURCE_KEY,
      mapStyle: env.VITE_MAP_STYLE,
      satelliteSource: env.VITE_SATELLITE_SOURCE,
    }),
  };
}

/** Typed app runtime config produced by {@link parseAppEnv}. */
export type AppRuntimeConfig = ReturnType<typeof parseAppEnv>;
/** Paired directory listing credentials; only set when both env values are present. */
export type AppDirectoryAuth = NonNullable<AppRuntimeConfig['directoryAuth']>;
