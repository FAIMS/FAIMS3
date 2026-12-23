// SPDX-License-Identifier: Apache-2.0
/**
 * Layer 1 — unified `core.json` schema.
 *
 * `parseBuildConfig` validates deployment JSON (plus merged secrets) into a
 * typed `RuntimeConfig`. Env generation (`buildEnvMapFromRuntime`) is the
 * transport out of this layer. Client ENV parsing lives in `src/client-env/`.
 */
import {z} from 'zod';
import {AuthProviderConfigMapSchema} from './auth-provider-config.js';
export {
  AuthProviderSchema,
  AuthProviderConfigMapSchema,
  readAuthProviderConfigFromEnv,
  buildAuthProviderEnvMap,
} from './auth-provider-config.js';
export {
  BoolEnvSchema,
  PositiveIntStringSchema,
  OptionalCsvSchema,
  UpperCsvSchema,
  parseMaxLongLivedDays,
  sanitizeCommitVersion,
  parseBugsnagKey,
  resolveInjectedAppVersion,
  NO_MAXIMUM_WORDS,
} from './env-coercion.js';
export {
  DEFAULT_LONG_LIVED_TOKEN_DURATION_HINTS,
  SHARED_DEFAULTS,
} from './shared-schemas.js';
import {
  AttachmentStorageTypeSchema,
  AutosuggestSourceSchema,
  CapacityProviderTypeSchema,
  CapacityScaleThresholdsArraySchema,
  DownloadCookieSameSiteSchema,
  EmailServiceTypeSchema,
  ForceRemoteDeletionSchema,
  GdalNumThreadsJsonSchema,
  KeySourceSchema,
  MapSourceSchema,
  MapStyleSchema,
  NavigationStyleSchema,
  NotebookListTypeSchema,
  ProvisionSsoUsersPolicySchema,
  SHARED_DEFAULTS,
  SatelliteSourceSchema,
  ThemeSchema,
  clampOfflineMaps,
  resolveLongLivedDurationHints,
  resolveStartupMigrationLockEnabled,
  validateMapAndAutosuggestKeys,
  validateMigrationLock,
} from './shared-schemas.js';

const EndpointsBuildConfigSchema = z
  .object({
    /** Control Centre base URL. Overridden when `domains` is set. */
    webUrl: z.string().default('http://localhost:3001'),
    /** Conductor API base URL. Overridden when `domains` is set. */
    apiUrl: z.string().default('http://localhost:8080'),
    /** Mobile app / PWA base URL. Overridden when `domains` is set. */
    appUrl: z.string().default('http://localhost:3000'),
    /**
     * Sphinx user-docs site. Derived from `domains.services.docs` when
     * `domains` is set (e.g. `https://docs.example.com`).
     */
    docsUrl: z.string().default(''),
    /**
     * One or more Conductor URLs the mobile app can authenticate against
     * (CSV in the generated env; each entry becomes a login option).
     * Always non-empty: the shared invariant falls back to `apiUrl`.
     */
    conductorUrls: z.array(z.string()).default([]),
    couchdbInternalUrl: z.string().default('http://localhost:5984'),
    couchdbPublicUrl: z.string().default('http://localhost:5984'),
    /**
     * Optional internal URL Conductor uses to warm `couch-auth-proxy`
     * (`COUCH_AUTH_PROXY_INTERNAL_URL`). When omitted, warming falls back to
     * `couchdbPublicUrl`. Set when Conductor runs in a container or VPC where
     * `couchdbPublicUrl` is browser-only (e.g. Docker Compose) or to avoid
     * hairpinning through a public load balancer.
     */
    couchAuthProxyInternalUrl: z.string().optional(),
    androidAppPublicUrl: z.string().default(''),
    iosAppPublicUrl: z.string().default(''),
    /** Allowed OAuth/local-login redirect origins. Derived from public URLs if omitted. */
    redirectWhitelist: z.array(z.string()).optional(),
  })
  .strict();

/** Allowed service names in `core.domains.services` / `localOverride`. */
export const DomainServiceName = z.enum([
  'conductor',
  'couch',
  'web',
  'app',
  'docs',
]);

const DomainHostMap = z
  .object({
    conductor: z.string().min(1).optional(),
    couch: z.string().min(1).optional(),
    web: z.string().min(1).optional(),
    app: z.string().min(1).optional(),
    docs: z.string().min(1).optional(),
  })
  .strict();

/**
 * The deployment's domain structure. Instead of storing concrete
 * endpoint URLs, the core names a base domain + per-service subdomains, and the
 * concrete `endpoints` are DERIVED from it (in the shared invariants transform).
 * A `localOverride` (optional) sets literal `host:port` hosts for one or more
 * services - its presence is the "local/dev" switch (protocol defaults to
 * http), so a production env omits it and a local/dev env sets it.
 *
 * This is optional so existing configs that still store concrete `endpoints`
 * keep working; when present it overrides the derived endpoints, and the app
 * build, web build and CDK all derive the same URLs from it (so they cannot
 * drift). `docs` becomes `endpoints.docsUrl` (the published Sphinx site).
 * The service-name set (conductor/couch/web/app/docs) is confirmed
 * against real deployments before the model is frozen.
 */
export const DomainsBuildConfigSchema = z
  .object({
    /** The base domain, e.g. `faims.example.com` (no protocol, no host:port). */
    base: z.string().min(1),
    protocol: z.enum(['http', 'https']).default('https'),
    /** Subdomain per service (e.g. conductor = `api` -> `api.faims.example.com`). */
    services: DomainHostMap.default({}),
    /** Optional literal `host:port` overrides for local/dev (protocol -> http). */
    localOverride: DomainHostMap.optional(),
  })
  .strict()
  .optional();

/** Non-empty display string. Blank and whitespace-only values are rejected. */
const BrandingNameSchema = z.string().trim().min(1);

const optionalBrandingName = BrandingNameSchema.optional();

/**
 * The only two names other labels may copy. Every other branding string is
 * optional and is filled from one of these during {@link applySharedInvariants}.
 */
const BrandingDefaultsSchema = z
  .object({
    /** Full product name. Long labels fall back to this. */
    longTitle: BrandingNameSchema.default('FAIMS'),
    /** Compact product name. Short labels fall back to this, then to `longTitle`. */
    shortTitle: optionalBrandingName,
  })
  .strict();

/** Labels rendered inside the data-collection app (browser and in-app UI). */
const BrandingAppNamesSchema = z
  .object({
    /** Browser tab `<title>` and meta description. Falls back to `longTitle`. */
    browserTitle: optionalBrandingName,
    /** Sign-in screen heading. Falls back to `longTitle`. */
    signInTitle: optionalBrandingName,
    /** Title bar in the app chrome. Falls back to `shortTitle`. */
    titleBar: optionalBrandingName,
    /** About Build "App name" row. Falls back to `longTitle`. */
    aboutName: optionalBrandingName,
    /** Full subject of the in-app support email. Falls back to `{longTitle} Support`. */
    supportSubject: optionalBrandingName,
    /** Attribution string passed into map and photo fields. Falls back to `longTitle`. */
    mapAttribution: optionalBrandingName,
    /** PWA manifest `name` (install dialog). Falls back to `longTitle`. */
    catalogueTitle: optionalBrandingName,
    /** PWA manifest `short_name` (browser home-screen label). Falls back to `shortTitle`. */
    catalogueShortTitle: optionalBrandingName,
  })
  .strict();

/** Labels written into the iOS and Android projects at prebuild. */
const BrandingNativeNamesSchema = z
  .object({
    /**
     * Name under the icon and in the app switcher.
     * iOS `CFBundleDisplayName` and `CFBundleName`; Android `app_name` and
     * `title_activity_main`. Falls back to `shortTitle`.
     */
    selectorTitle: optionalBrandingName,
    /** `appName` in `capacitor.config.json`. Not the launcher label. Falls back to `longTitle`. */
    capacitorName: optionalBrandingName,
  })
  .strict();

/** Labels rendered in the Control Centre. */
const BrandingWebNamesSchema = z
  .object({
    /** Control Centre browser-tab title. Falls back to `longTitle`. */
    documentTitle: optionalBrandingName,
    /** Primary line of the Control Centre logo. Falls back to `longTitle`. */
    logoTitle: optionalBrandingName,
    /** Secondary line of the Control Centre logo. Falls back to `shortTitle`. */
    logoSubtitle: optionalBrandingName,
    /** Header button that opens the data-collection app. Falls back to `{shortTitle} App`. */
    openAppLabel: optionalBrandingName,
    /**
     * Tooltip on that button. Falls back to
     * `Open the {longTitle} data collection app in a new window`.
     */
    openAppTooltip: optionalBrandingName,
  })
  .strict();

/** Conductor strings served by `GET /api/info`, plus invite and mail labels. */
const BrandingApiNamesSchema = z
  .object({
    /** Server display name in `GET /api/info` `name`. Falls back to `longTitle`. */
    serverName: optionalBrandingName,
    /** `GET /api/info` `description`. Falls back to `{longTitle} Conductor Server`. */
    serverDescription: optionalBrandingName,
    /** Invite id prefix `{prefix}-{code}`. Falls back to the alphanumeric characters of `shortTitle`. */
    inviteCodePrefix: optionalBrandingName,
    /** Display name in operational mail (SMTP test). Falls back to `longTitle`. */
    emailDisplayName: optionalBrandingName,
  })
  .strict();

const BrandingBuildConfigSchema = z
  .object({
    defaults: BrandingDefaultsSchema.default(() =>
      BrandingDefaultsSchema.parse({})
    ),
    app: BrandingAppNamesSchema.default(() => BrandingAppNamesSchema.parse({})),
    native: BrandingNativeNamesSchema.default(() =>
      BrandingNativeNamesSchema.parse({})
    ),
    web: BrandingWebNamesSchema.default(() => BrandingWebNamesSchema.parse({})),
    api: BrandingApiNamesSchema.default(() => BrandingApiNamesSchema.parse({})),
    theme: ThemeSchema.default('default'),
    /** Couch/directory cluster-admin group id baked into the app build. Not a display name. */
    clusterAdminGroupName: z.string().default('cluster-admin'),
  })
  .strict();

const SupportBuildConfigSchema = z
  .object({
    supportEmail: z.string().default('support@fieldmark.au'),
    /**
     * Destination for in-app feedback. When omitted, env generation falls
     * back to `supportEmail`.
     */
    feedbackEmail: z.string().optional(),
    /**
     * Subject line for in-app feedback mail. When omitted, env generation
     * uses {@link SHARED_DEFAULTS.feedbackSubject}.
     */
    feedbackSubject: z.string().min(1).default(SHARED_DEFAULTS.feedbackSubject),
    privacyPolicyUrl: z.string().default('https://fieldnote.au/privacy'),
    /** Empty hides the contact link. */
    appContactUrl: z.string().default(''),
    docsUrl: z.string().default(''),
  })
  .strict();

const NotebookAndRecordUxBuildConfigSchema = z
  .object({
    /** Lowercase singular notebook noun (`project`, `survey`, …). */
    notebookName: z.string().default('project'),
    notebookListType: NotebookListTypeSchema.default('tabs'),
    navigation: NavigationStyleSchema.default('none'),
    showStatusTab: z.boolean().default(true),
    showNewNotebook: z.boolean().default(true),
    showRecordSummaryCounts: z.boolean().default(true),
  })
  .strict();

const MapsBuildConfigSchema = z
  .object({
    mapSource: MapSourceSchema.default('osm'),
    /** Public/client tile key. */
    mapSourceKey: z.string().default(''),
    satelliteSource: SatelliteSourceSchema.optional(),
    mapStyle: MapStyleSchema.default('basic'),
    /** Clamped off when `mapSource` is `osm`. */
    offlineMaps: z.boolean().default(true),
    autosuggestSource: AutosuggestSourceSchema.default('none'),
    /** Required when `autosuggestSource` is `mapbox`. */
    autosuggestMapboxKey: z.string().default(''),
    autosuggestMapTilerKey: z.string().default(''),
    /** ISO 3166-1 alpha-2 codes (CSV in env). Defaults to Australia. */
    mapboxAddressCountry: z.array(z.string()).default(['AU']),
    /** ISO 3166-1 alpha-2 codes (CSV in env). Defaults to Australia. */
    maptilerAddressCountry: z.array(z.string()).default(['AU']),
  })
  .strict();

const SyncBuildConfigSchema = z
  .object({
    syncPushOnlyRecordThreshold: z
      .number()
      .int()
      .positive()
      .default(SHARED_DEFAULTS.syncPushOnlyRecordThreshold),
    forceRemoteDeletion: ForceRemoteDeletionSchema.default('never'),
    /** Wipe local Pouch data on manual deactivate. */
    deleteOnDeactivation: z.boolean().default(false),
    /**
     * Clear local PouchDB pull checkpoints when read visibility widens (e.g.
     * guest -> contributor under couch-auth-proxy) so historical records are
     * re-pulled from seq 0. Default true.
     */
    restartSyncCheckpointOnAuthUpgrade: z.boolean().default(true),
  })
  .strict();

const AttachmentsBuildConfigSchema = z
  .object({
    attachmentServiceType: z.string().default('COUCH'),
    attachmentDocumentIdPrefix: z.string().optional(),
  })
  .strict();

/**
 * Map-layer object storage (`ATTACHMENT_STORAGE_TYPE`, `ATTACHMENT_S3_*`).
 * On AWS ECS, the CDK creates the private S3 bucket and grants the task role,
 * overriding `bucket` and `region` and omitting `endpoint`/static credentials.
 */
export const AttachmentStorageBuildConfigSchema = z
  .object({
    /** Object-store backend for map-layer files (`S3` or `MOCK`). */
    serviceType: AttachmentStorageTypeSchema.default('S3'),
    /** Bucket that holds map-layer objects. */
    bucket: z.string().min(1).default(SHARED_DEFAULTS.attachmentS3Bucket),
    /** Key prefix inside the bucket (no leading/trailing slash), e.g. `map-assets`. */
    prefix: z.string().min(1).default(SHARED_DEFAULTS.attachmentS3Prefix),
    /** AWS region, or a dummy region for RustFS (`us-east-1`). */
    region: z.string().min(1).default(SHARED_DEFAULTS.attachmentS3Region),
    /** Custom S3 endpoint for RustFS / MinIO / Spaces. Omit for AWS S3. */
    endpoint: z.string().optional(),
    /** Host-visible S3 endpoint used when signing download URLs. */
    publicEndpoint: z.string().optional(),
    /** Path-style S3 URLs. Defaults to true when `endpoint` is set. */
    forcePathStyle: z.boolean().optional(),
    /** Secret slot: static access key (local RustFS / non-AWS S3). Omit on ECS. */
    accessKeyId: z.string().optional(),
    /** Secret slot: static secret key (local RustFS / non-AWS S3). Omit on ECS. */
    secretAccessKey: z.string().optional(),
  })
  .strict();

/**
 * Spatial worker pool & GDAL/tippecanoe runtime tuning.
 * On AWS ECS, Fargate sizing and worker/manager overrides live in `aws.spatialCapacity`.
 */
export const SpatialCapacityBuildConfigSchema = z
  .object({
    /** Capacity provider (`FIXED`, `ECS`, or `MOCK`). */
    provider: CapacityProviderTypeSchema.default('FIXED'),
    /** Max drain workers the capacity manager may ask for at once. */
    maxCapacity: z
      .number()
      .int()
      .positive()
      .default(SHARED_DEFAULTS.capacityMax),
    /**
     * Queue depths at which worker count increases from 1.
     * `[3, 8, 16, 32]` means 1→2 at 3 jobs, 2→3 at 8, 3→4 at 16, 4→5 at 32.
     */
    scaleThresholds: CapacityScaleThresholdsArraySchema.default([
      ...SHARED_DEFAULTS.capacityScaleThresholds,
    ]),
    /** How often the capacity manager reads the Couch queue (ms). */
    reconcileMs: z
      .number()
      .int()
      .positive()
      .default(SHARED_DEFAULTS.capacityReconcileMs),
    /**
     * How long the oldest unclaimed job may wait before the manager asks for
     * the first extra worker. `0` disables. Default 5 minutes.
     */
    starvationMs: z
      .number()
      .int()
      .nonnegative()
      .default(SHARED_DEFAULTS.capacityStarvationMs),
    /**
     * Cooldown before another extra worker from the same stale job (ms).
     * Omit to use `2 * starvationMs`. `0` keeps only the first extra.
     */
    scaleInCooldownMs: z.number().int().nonnegative().optional(),
    /** Replica count reported by the FIXED provider. */
    fixedReplicas: z
      .number()
      .int()
      .positive()
      .default(SHARED_DEFAULTS.capacityFixedReplicas),
    /** Worker exits after this many ms with no job (`0` never exits). */
    idleExitMs: z
      .number()
      .int()
      .nonnegative()
      .default(SHARED_DEFAULTS.spatialWorkerIdleExitMs),
    /** Delay between empty spatial-worker polls (ms). */
    pollMs: z
      .number()
      .int()
      .positive()
      .default(SHARED_DEFAULTS.spatialWorkerPollMs),
    /** GDAL worker threads (`ALL_CPUS` or a positive integer cap). */
    gdalNumThreads: GdalNumThreadsJsonSchema.default(
      SHARED_DEFAULTS.gdalNumThreads
    ),
    /** Raster block cache in megabytes (`GDAL_CACHEMAX`). */
    gdalCacheMaxMb: z
      .number()
      .int()
      .positive()
      .max(65536)
      .default(SHARED_DEFAULTS.gdalCacheMaxMb),
    /** `gdalwarp -wm` working buffer in megabytes. */
    gdalWarpMemoryMb: z
      .number()
      .int()
      .positive()
      .max(65536)
      .default(SHARED_DEFAULTS.gdalWarpMemoryMb),
    /** `gdalwarp -multi`: overlap I/O with compute. */
    gdalWarpMulti: z.boolean().default(SHARED_DEFAULTS.gdalWarpMulti),
    /** Cap tippecanoe threads (`TIPPECANOE_MAX_THREADS`). Omit for all CPUs. */
    tippecanoeMaxThreads: z.number().int().positive().max(256).optional(),
  })
  .strict();

const MigrationBuildConfigSchema = z
  .object({
    /** App-side migrate of legacy v1 Pouch databases. */
    migrateOldDatabases: z.boolean().default(false),
    /** Skip API-boot Couch migrate. */
    disableMigrateOnStartup: z.boolean().default(false),
    /**
     * Optional so omit vs explicit false stay distinct: local API treats
     * omit as off, AWS CDK treats omit as on (clustered default) and
     * honours an explicit false (single-task / debug).
     */
    startupMigrationLockEnabled: z.boolean().optional(),
    startupMigrationLockTimeoutMs: z
      .number()
      .int()
      .positive()
      .default(SHARED_DEFAULTS.startupMigrationLockTimeoutMs),
  })
  .strict()
  .superRefine((data, ctx) => {
    validateMigrationLock(data, ctx);
  })
  .transform(data => ({
    ...data,
    // Skip-migrate makes the lock unused. Otherwise keep omit as
    // undefined so AWS can default-on while still honouring false.
    startupMigrationLockEnabled: resolveStartupMigrationLockEnabled(
      data.disableMigrateOnStartup,
      data.startupMigrationLockEnabled
    ),
  }));

/**
 * OpenID Connect issuer identifier (Core 1.0): an https URL with a host,
 * optional port and path, and no userinfo, query, or fragment. The trimmed
 * string is kept unchanged so `iss` matches the configured value.
 * Returns an error message, or undefined when the value is valid.
 */
export function jwtIssuerError(value: string): string | undefined {
  if (value.includes('?') || value.includes('#')) {
    return 'jwtIss must be an https URL with no query or fragment';
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return 'jwtIss must be an https URL';
  }
  if (url.protocol !== 'https:') {
    return 'jwtIss must use the https scheme';
  }
  if (url.username || url.password) {
    return 'jwtIss must not include userinfo';
  }
  if (!url.hostname) {
    return 'jwtIss must include a host';
  }
  return undefined;
}

/** Required JWT `iss`. See {@link jwtIssuerError}. */
export const JwtIssuerSchema = z
  .string()
  .trim()
  .min(1, 'jwtIss is required')
  .superRefine((value, ctx) => {
    const message = jwtIssuerError(value);
    if (message) {
      ctx.addIssue({code: 'custom', message});
    }
  });

/**
 * Ids that `@faims3/data-model` `slugify` leaves unchanged.
 *
 * Slugify lowercases, maps spaces and `_` to `-`, and collapses repeated
 * hyphens. The published field-app id is already that result, for example
 * `my-field-server`. `serverId` must be written in that form.
 */
export const SERVER_ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Required `identity.serverId`. See {@link SERVER_ID_PATTERN}. */
export const ServerIdSchema = z
  .string()
  .trim()
  .min(1, 'serverId is required')
  .regex(
    SERVER_ID_PATTERN,
    'serverId must be lowercase letters, digits, and single hyphens, for example my-field-server'
  );

/**
 * Same transform as `@faims3/data-model` `slugify`. Legacy display names are
 * converted with this when writing `identity.serverId`. The API still
 * slugifies with the data-model function and warns if the two differ.
 */
export function slugifyServerId(value: string): string {
  let str = value.trim().toLowerCase();
  const from = 'ãàáäâáº½èéëêìíïîõòóöôùúüûñç·/_,:;';
  const to = 'aaaaaeeeeeiiiiooooouuuunc------';
  for (let i = 0, l = from.length; i < l; i++) {
    str = str.replace(new RegExp(from.charAt(i), 'g'), to.charAt(i));
  }
  return str
    .replace(/[^a-z0-9 -]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-');
}

/**
 * Persistent identity of this Conductor. Required, with no default.
 * `serverId` is the storage key, not a display name.
 */
const IdentityBuildConfigSchema = z
  .object({
    /**
     * Persistent id of this Conductor. Required, with no default.
     * Lowercase letters, digits, and single hyphens, for example
     * `my-field-server`. This is `id` on `GET /api/info`, the
     * login-redirect `serverId`, and the field app's storage key for
     * servers, users, and notebooks. On an existing server copy the id
     * already published (the slug of the old conductor instance name).
     * Changing it makes installed apps treat this as a different server.
     */
    serverId: ServerIdSchema,
  })
  .strict();

const AuthBuildConfigSchema = z
  .object({
    /**
     * JWT `iss` and the signing key's instance name. Required https URL.
     * No default and no fallback. Changing it rejects existing access JWTs.
     * Refresh tokens, long-lived API tokens, and invites do not store it.
     */
    jwtIss: JwtIssuerSchema,
    /** Auth profile / JWT key id. */
    profileName: z.string().default('local-dev'),
    keyFilePath: z.string().default('.'),
    keySource: KeySourceSchema.default('FILE'),
    /** Required when `keySource` is `AWS_SM`. */
    awsSecretKeyArn: z.string().optional(),
    /** Secret slot; empty in committed core. */
    cookieSecret: z.string().default(''),
    disableLocalLogin: z.boolean().default(false),
    provisionSsoUsersPolicy: ProvisionSsoUsersPolicySchema.default('reject'),
  })
  .strict();

const AuthTokensBuildConfigSchema = z
  .object({
    tokenRefreshIntervalMs: z
      .number()
      .int()
      .positive()
      .default(SHARED_DEFAULTS.tokenRefreshIntervalMs),
    tokenRefreshWindowMs: z
      .number()
      .int()
      .positive()
      .default(SHARED_DEFAULTS.tokenRefreshWindowMs),
    loginBannerGraceMs: z
      .number()
      .int()
      .positive()
      .default(SHARED_DEFAULTS.loginBannerGraceMs),
    ignoreTokenExp: z.boolean().default(false),
    /** Duration chips (days); clamped to `maximumLongLivedDurationDays`. */
    longLivedTokenDurationHints: z
      .array(z.number().int().positive())
      .optional(),
    refreshTokenExpiryMinutes: z
      .number()
      .int()
      .positive()
      .default(SHARED_DEFAULTS.refreshTokenExpiryMinutes),
    accessTokenExpiryMinutes: z
      .number()
      .int()
      .positive()
      .default(SHARED_DEFAULTS.accessTokenExpiryMinutes),
    impersonationSessionExpiryMinutes: z
      .number()
      .int()
      .positive()
      .default(SHARED_DEFAULTS.impersonationSessionExpiryMinutes),
    emailCodeExpiryMinutes: z
      .number()
      .int()
      .positive()
      .default(SHARED_DEFAULTS.emailCodeExpiryMinutes),
    /** Cap on long-lived tokens; `'unlimited'` disables the cap. */
    maximumLongLivedDurationDays: z
      .union([z.number().int().positive(), z.literal('unlimited')])
      .default(SHARED_DEFAULTS.maximumLongLivedDurationDays),
  })
  .strict();

const LimitsBuildConfigSchema = z
  .object({
    rateLimiterEnabled: z.boolean().default(true),
    rateLimiterWindowMs: z
      .number()
      .int()
      .positive()
      .default(SHARED_DEFAULTS.rateLimiterWindowMs),
    rateLimiterPerWindow: z
      .number()
      .int()
      .positive()
      .default(SHARED_DEFAULTS.rateLimiterPerWindow),
    exportRateLimiterEnabled: z.boolean().default(true),
    exportRateLimiterWindowMs: z
      .number()
      .int()
      .positive()
      .default(SHARED_DEFAULTS.exportRateLimiterWindowMs),
    exportRateLimiterPerWindow: z
      .number()
      .int()
      .positive()
      .default(SHARED_DEFAULTS.exportRateLimiterPerWindow),
    feedbackRateLimiterEnabled: z.boolean().default(true),
    feedbackRateLimiterWindowMs: z
      .number()
      .int()
      .positive()
      .default(SHARED_DEFAULTS.feedbackRateLimiterWindowMs),
    feedbackRateLimiterPerWindow: z
      .number()
      .int()
      .positive()
      .default(SHARED_DEFAULTS.feedbackRateLimiterPerWindow),
    /** Email-code / verification attempt limiter. */
    attemptLimiterEnabled: z.boolean().default(true),
    /**
     * Couch-backed local-password lockout (LOGIN_LOCKOUT_ENABLED). Independent
     * of attemptLimiterEnabled.
     */
    loginLockoutEnabled: z.boolean().default(true),
    jsonBodyLimit: z.string().default(SHARED_DEFAULTS.jsonBodyLimit),
    urlencodedBodyLimit: z
      .string()
      .default(SHARED_DEFAULTS.urlencodedBodyLimit),
    restoreUploadMaxBytes: z
      .number()
      .int()
      .positive()
      .default(SHARED_DEFAULTS.restoreUploadMaxBytes),
    downloadCookieSameSite: DownloadCookieSameSiteSchema.default('lax'),
    recordsHydratedPageLimit: z
      .number()
      .int()
      .positive()
      .default(SHARED_DEFAULTS.recordsHydratedPageLimit),
    /** Admin stats snapshot cache TTL in milliseconds (default 2 minutes). */
    adminStatsCacheTtlMs: z
      .number()
      .int()
      .positive()
      .default(SHARED_DEFAULTS.adminStatsCacheTtlMs),
  })
  .strict();

const EmailBuildConfigSchema = z
  .object({
    emailServiceType: EmailServiceTypeSchema.default('MOCK'),
    emailFromAddress: z.string().default('notifications@example.com'),
    emailFromName: z.string().default('FAIMS Notification'),
    emailReplyTo: z.string().default('support@example.com'),
    /** Required in API ENV when `emailServiceType` is SMTP (not under test). */
    smtpHost: z.string().optional(),
    smtpPort: z.number().int().positive().default(SHARED_DEFAULTS.smtpPort),
    smtpSecure: z.boolean().default(false),
    /** Secret slot. */
    smtpUser: z.string().optional(),
    smtpPassword: z.string().optional(),
    smtpCacheExpirySeconds: z
      .number()
      .int()
      .positive()
      .default(SHARED_DEFAULTS.smtpCacheExpirySeconds),
    testEmailAddress: z.string().optional(),
  })
  .strict();

const ObservabilityBuildConfigSchema = z
  .object({
    /**
     * Sanitised commit hash / release stamp. `undefined` means "no valid
     * commit" (blank, placeholder or garbage). The generator resolves the
     * `git rev-parse HEAD` placeholder at emit time.
     */
    commitVersion: z.string().optional(),
    /** Public/client Bugsnag key; blank or `false` disables reporting. */
    bugsnagApiKey: z.string().optional(),
    /** Start the 1 Hz API stdout memory sampler for leak hunts. */
    memoryMonitorEnabled: z.boolean().default(false),
    /** Write Morgan combined-format HTTP access lines on the API server. */
    requestLoggingEnabled: z.boolean().default(true),
  })
  .strict();

const TeamAndRolePolicyBuildConfigSchema = z
  .object({
    /** TEAM role ids hidden from Control Centre dropdowns. */
    excludedTeamRoles: z.array(z.string()).default([]),
  })
  .strict();

const WebDesignerLimitsBuildConfigSchema = z
  .object({
    maxDesignFileSizeMb: z
      .number()
      .int()
      .positive()
      .default(SHARED_DEFAULTS.maxDesignFileSizeMb),
    /** Enables template edit protections in the designer. */
    templateProtections: z.boolean().default(false),
    /**
     * Enables adding a plan in the designer for templates that do not already
     * have one. When false, existing plans can still be reconfigured.
     */
    enablePlansInDesigner: z.boolean().default(true),
  })
  .strict();

const AndroidBuildConfigSchema = z
  .object({
    /** Package id / Play Store application id. */
    appId: z.string().default('org.fedarch.faims3'),
    /** Fastlane track: `draft` or `production`. */
    releaseStatus: z.string().default('draft'),
    /** Secret slot — keystore, base64. */
    keystoreFileBase64: z.string().optional(),
    /** Secret slot — Play service-account JSON, base64. */
    serviceAccountKeyJsonBase64: z.string().optional(),
    keystorePassword: z.string().optional(),
    keyAlias: z.string().optional(),
    keyPassword: z.string().optional(),
  })
  .strict();

const IosBuildConfigSchema = z
  .object({
    /** Falls back to `android.appId` when omitted. */
    bundleIdentifier: z.string().optional(),
    developerPortalTeamId: z.string().optional(),
    appStoreConnectTeamId: z.string().optional(),
    appleId: z.string().optional(),
    appleApplicationSpecificPassword: z.string().optional(),
    matchPassword: z.string().optional(),
    matchGitUrl: z.string().optional(),
    gitAuthorization: z.string().optional(),
    provisioningProfileSpecifier: z.string().optional(),
    /** Team-key id; individual-key flows use this or `appleIndividualKeyId`. */
    appleKeyId: z.string().optional(),
    /** Team-key issuer; omit for individual-key flows. */
    appleIssuerId: z.string().optional(),
    appleKeyContent: z.string().optional(),
    appleIndividualKeyId: z.string().optional(),
    appleIndividualKeyContent: z.string().optional(),
  })
  .strict();

const CouchdbBuildConfigSchema = z
  .object({
    user: z.string().default('admin'),
    /** Secret slot; required in API ENV. */
    password: z.string().optional(),
    externalPort: z
      .number()
      .int()
      .positive()
      .default(SHARED_DEFAULTS.couchdbExternalPort),
    /**
     * When true, Conductor warms couch-auth-proxy via
     * `COUCH_AUTH_PROXY_INTERNAL_URL` (falling back to `COUCHDB_PUBLIC_URL`)
     * before patching `dbacl` on per-project data DBs. On AWS CDK this is
     * overlaid from `aws.couchAuthProxy.enabled`.
     */
    authProxyEnabled: z.boolean().default(false),
  })
  .strict();

/** Conductor (API server) port topology: the published/external surface
 * port and the port the process binds. On AWS the CDK pins both to the
 * deployed values (ALB 443 / container 8000) regardless of core. */
const ConductorBuildConfigSchema = z
  .object({
    externalPort: z
      .number()
      .int()
      .positive()
      .default(SHARED_DEFAULTS.conductorExternalPort),
    internalPort: z
      .number()
      .int()
      .positive()
      .default(SHARED_DEFAULTS.conductorInternalPort),
  })
  .strict();

const DevBuildConfigSchema = z
  .object({
    developerMode: z.boolean().default(false),
    debugApp: z.boolean().default(false),
    debugPouchDb: z.boolean().default(false),
  })
  .strict();

/**
 * Mobile-app controls for exposing or exporting data on the device, and for
 * native inspection and screen capture. These are deployment security posture,
 * separate from `dev` diagnostics.
 */
const AppSecurityBuildConfigSchema = z
  .object({
    showPouchDbBrowser: z.boolean().default(true),
    /**
     * Show the About Build "Backup from this device" action that dumps
     * local databases to a JSONL file and offers it via the share sheet.
     * Shown by default. Set false to hide the action.
     */
    showOnDeviceBackup: z.boolean().default(true),
    /**
     * Allow Safari Web Inspector and Chrome DevTools to attach to the iOS
     * and Android WebViews. Written to `ios.webContentsDebuggingEnabled` and
     * `android.webContentsDebuggingEnabled` in the generated Capacitor config.
     *
     * Development builds set this true. Production must leave it false: an
     * inspector can read tokens and records and call the native bridge.
     */
    webContentsDebuggingEnabled: z.boolean().default(false),
    /**
     * Android only: set FLAG_SECURE to protect screenshots, recording, the
     * recents thumbnail, and non-secure displays. Defaults to false.
     */
    screenCaptureBlocked: z.boolean().default(false),
  })
  .strict();

/** Installed-app behaviour. Security posture is nested under `security`. */
const AppBuildConfigSchema = z
  .object({
    /** Show the "wipe data" action on About Build. */
    showWipe: z.boolean().default(true),
    security: AppSecurityBuildConfigSchema.default(() =>
      AppSecurityBuildConfigSchema.parse({})
    ),
  })
  .strict();

const PouchdbBuildConfigSchema = z
  .object({
    pouchBatchSize: z
      .number()
      .int()
      .positive()
      .default(SHARED_DEFAULTS.pouchBatchSize),
    pouchBatchesLimit: z
      .number()
      .int()
      .positive()
      .default(SHARED_DEFAULTS.pouchBatchesLimit),
  })
  .strict();

/**
 * Optional `secrets` section retained for structural compatibility.
 *
 * In the canonical overlay flow, `secrets.json` / `secrets.enc.json` is a
 * partial `core.json` (see `config/secrets.sample.json`) that deep-merges
 * directly into the top-level groups (`auth`, `authProviders`, `email`,
 * `couchdb`, `maps`, `observability`, `android`, `ios`). On AWS, secret values
 * are injected from Secrets Manager via the ARNs in `aws.json`.
 *
 * All slots here are optional/empty so configs that include or omit `secrets`
 * remain valid.
 */
const SecretsBuildConfigSchema = z
  .object({
    /** Server-side auth secrets. */
    auth: z
      .object({
        cookieSecret: z.string().optional(),
        /**
         * Per-provider secrets, keyed by provider id (google, someOidc, …).
         * The fields match the optional secret fields on the provider config
         * (clientID/clientSecret for google+oidc; privateKey/publicKey/idpPublicKey
         * for saml). Empty in the committed core; filled per platform (SOPS for
         * mobile/local, AWS Secrets Manager for the CDK).
         */
        authProviders: z
          .record(
            z.string(),
            z
              .object({
                clientID: z.string().optional(),
                clientSecret: z.string().optional(),
                privateKey: z.string().optional(),
                publicKey: z.string().optional(),
                idpPublicKey: z.string().optional(),
              })
              .strict()
          )
          .optional(),
      })
      .strict()
      .optional(),
    /** SMTP credentials. */
    email: z
      .object({
        smtpUser: z.string().optional(),
        smtpPassword: z.string().optional(),
      })
      .strict()
      .optional(),
    /** Bugsnag API key (mobile builds). */
    observability: z
      .object({
        bugsnagApiKey: z.string().optional(),
      })
      .strict()
      .optional(),
    /** CouchDB admin password. */
    couchdb: z
      .object({
        password: z.string().optional(),
      })
      .strict()
      .optional(),
    /** Map-layer object-store static credentials (local RustFS / non-AWS S3). */
    attachmentStorage: z
      .object({
        accessKeyId: z.string().optional(),
        secretAccessKey: z.string().optional(),
      })
      .strict()
      .optional(),
    /** Map / address-autosuggest provider keys (mobile builds). */
    maps: z
      .object({
        mapSourceKey: z.string().optional(),
        autosuggestMapboxKey: z.string().optional(),
        autosuggestMapTilerKey: z.string().optional(),
      })
      .strict()
      .optional(),
    /** Mobile platform secrets (keystore / match / Apple keys). */
    mobile: z
      .object({
        android: z
          .object({
            keystoreFileBase64: z.string().optional(),
            serviceAccountKeyJsonBase64: z.string().optional(),
            keystorePassword: z.string().optional(),
            keyAlias: z.string().optional(),
            keyPassword: z.string().optional(),
          })
          .strict()
          .optional(),
        ios: z
          .object({
            appleApplicationSpecificPassword: z.string().optional(),
            matchPassword: z.string().optional(),
            matchGitUrl: z.string().optional(),
            gitAuthorization: z.string().optional(),
            appleKeyId: z.string().optional(),
            appleIssuerId: z.string().optional(),
            appleKeyContent: z.string().optional(),
            appleIndividualKeyId: z.string().optional(),
            appleIndividualKeyContent: z.string().optional(),
          })
          .strict()
          .optional(),
      })
      .strict()
      .optional(),
  })
  .strict()
  .default({});

/**
 * The canonical config as produced by the schema (after defaults + invariants
 * are applied). Defined independently of the schema so that the top-level
 * `.transform()` does not create a circular type (zod 4 + tsc).
 */
export type SharedBuildConfig = {
  endpoints: z.infer<typeof EndpointsBuildConfigSchema>;
  /** Optional domain structure; when set, `endpoints` are derived from it. */
  domains?: z.infer<typeof DomainsBuildConfigSchema>;
  branding: z.infer<typeof BrandingBuildConfigSchema>;
  support: z.infer<typeof SupportBuildConfigSchema>;
  notebookAndRecordUX: z.infer<typeof NotebookAndRecordUxBuildConfigSchema>;
  maps: z.infer<typeof MapsBuildConfigSchema>;
  sync: z.infer<typeof SyncBuildConfigSchema>;
  attachments: z.infer<typeof AttachmentsBuildConfigSchema>;
  attachmentStorage: z.infer<typeof AttachmentStorageBuildConfigSchema>;
  spatialCapacity: z.infer<typeof SpatialCapacityBuildConfigSchema>;
  migration: z.infer<typeof MigrationBuildConfigSchema>;
  identity: z.infer<typeof IdentityBuildConfigSchema>;
  auth: z.infer<typeof AuthBuildConfigSchema>;
  authProviders: z.infer<typeof AuthProviderConfigMapSchema>;
  authTokens: z.infer<typeof AuthTokensBuildConfigSchema>;
  limits: z.infer<typeof LimitsBuildConfigSchema>;
  email: z.infer<typeof EmailBuildConfigSchema>;
  observability: z.infer<typeof ObservabilityBuildConfigSchema>;
  teamAndRolePolicy: z.infer<typeof TeamAndRolePolicyBuildConfigSchema>;
  webDesignerLimits: z.infer<typeof WebDesignerLimitsBuildConfigSchema>;
  android: z.infer<typeof AndroidBuildConfigSchema>;
  ios: z.infer<typeof IosBuildConfigSchema>;
  couchdb: z.infer<typeof CouchdbBuildConfigSchema>;
  conductor: z.infer<typeof ConductorBuildConfigSchema>;
  dev: z.infer<typeof DevBuildConfigSchema>;
  app: z.infer<typeof AppBuildConfigSchema>;
  pouchdb: z.infer<typeof PouchdbBuildConfigSchema>;
  /** Dedicated, optional secret slots; empty in committed core. */
  secrets: z.infer<typeof SecretsBuildConfigSchema>;
};

/**
 * Derive the concrete endpoint URLs from the domain structure.
 * A `localOverride` host is used verbatim with http; otherwise each service is
 * `${protocol}://${services[service]}.${base}`. Only the fields the model names
 * are set; the rest of `endpoints` (couchdbInternalUrl, the app public URLs,
 * redirectWhitelist) keep their own defaults / input.
 */
function deriveEndpointsFromDomains(
  domains: NonNullable<z.infer<typeof DomainsBuildConfigSchema>>
): Partial<z.infer<typeof EndpointsBuildConfigSchema>> {
  const {base, protocol, services, localOverride} = domains;
  const resolve = (service: z.infer<typeof DomainServiceName>): string => {
    const override = localOverride?.[service];
    if (override) return `http://${override}`;
    const subdomain = services[service];
    if (!subdomain) return '';
    return `${protocol}://${subdomain}.${base}`;
  };
  const conductorUrl = resolve('conductor');
  const webUrl = resolve('web');
  const appUrl = resolve('app');
  const couchUrl = resolve('couch');
  const docsUrl = resolve('docs');
  const derived: Partial<z.infer<typeof EndpointsBuildConfigSchema>> = {};
  if (conductorUrl) {
    derived.apiUrl = conductorUrl;
    derived.conductorUrls = [conductorUrl];
  }
  if (webUrl) derived.webUrl = webUrl;
  if (appUrl) derived.appUrl = appUrl;
  if (couchUrl) derived.couchdbPublicUrl = couchUrl;
  if (docsUrl) derived.docsUrl = docsUrl;
  return derived;
}

/**
 * Overlay non-empty values from `c.secrets` into their corresponding top-level
 * config groups so configs that populate `core.secrets.*` (instead of or in
 * addition to top-level group fields) flow into the runtime config and env contract.
 */
function applySecretsOverlay(c: SharedBuildConfig): void {
  const s = c.secrets;
  if (!s) return;

  if (s.auth) {
    if (s.auth.cookieSecret) c.auth.cookieSecret = s.auth.cookieSecret;
    if (s.auth.authProviders) {
      for (const [providerId, sec] of Object.entries(s.auth.authProviders)) {
        const target = c.authProviders[providerId] as
          | Record<string, unknown>
          | undefined;
        if (!target) continue;
        for (const [key, val] of Object.entries(sec)) {
          if (val !== undefined && val !== '') {
            target[key] = val;
          }
        }
      }
    }
  }
  if (s.email) {
    if (s.email.smtpUser) c.email.smtpUser = s.email.smtpUser;
    if (s.email.smtpPassword) c.email.smtpPassword = s.email.smtpPassword;
  }
  if (s.observability?.bugsnagApiKey) {
    c.observability.bugsnagApiKey = s.observability.bugsnagApiKey;
  }
  if (s.couchdb?.password) {
    c.couchdb.password = s.couchdb.password;
  }
  if (s.attachmentStorage) {
    if (s.attachmentStorage.accessKeyId) {
      c.attachmentStorage.accessKeyId = s.attachmentStorage.accessKeyId;
    }
    if (s.attachmentStorage.secretAccessKey) {
      c.attachmentStorage.secretAccessKey = s.attachmentStorage.secretAccessKey;
    }
  }
  if (s.maps) {
    if (s.maps.mapSourceKey) c.maps.mapSourceKey = s.maps.mapSourceKey;
    if (s.maps.autosuggestMapboxKey) {
      c.maps.autosuggestMapboxKey = s.maps.autosuggestMapboxKey;
    }
    if (s.maps.autosuggestMapTilerKey) {
      c.maps.autosuggestMapTilerKey = s.maps.autosuggestMapTilerKey;
    }
  }
  if (s.mobile?.android) {
    const target = c.android as Record<string, unknown>;
    for (const [key, val] of Object.entries(s.mobile.android)) {
      if (val !== undefined && val !== '') {
        target[key] = val;
      }
    }
  }
  if (s.mobile?.ios) {
    const target = c.ios as Record<string, unknown>;
    for (const [key, val] of Object.entries(s.mobile.ios)) {
      if (val !== undefined && val !== '') {
        target[key] = val;
      }
    }
  }
}

export type RedirectWhitelistOptions = {
  apiUrl?: string;
  appUrl?: string;
  webUrl?: string;
  appId: string;
  additionalUrls?: readonly string[];
  includeLocalhost?: boolean;
};

const LOCALHOST_REDIRECT_URLS = [
  'http://localhost:3000',
  'http://localhost:3001',
  'http://localhost:8080',
  'http://localhost:8000',
] as const;

export function buildRedirectWhitelist({
  apiUrl,
  appUrl,
  webUrl,
  appId,
  additionalUrls = [],
  includeLocalhost = false,
}: RedirectWhitelistOptions): string[] {
  return [
    ...new Set(
      [
        apiUrl,
        appUrl,
        webUrl,
        `${appId}://`,
        ...(includeLocalhost ? LOCALHOST_REDIRECT_URLS : []),
        ...additionalUrls,
      ].filter((url): url is string => !!url)
    ),
  ];
}

/**
 * Applies the shared cross-field invariants so that every
 * JSON entry point yields the same canonical semantics:
 *  - non-empty `secrets.*` slots overlay onto their target groups
 *  - endpoints are derived from the domain structure when `domains` is set
 *  - conductorUrls falls back to apiUrl when empty (login needs at least one)
 *  - branding labels fall back to defaults.longTitle or defaults.shortTitle
 *  - ios.bundleIdentifier falls back to android.appId
 *  - offline maps are forced off for OSM (no bulk download)
 *  - long-lived token hints default to the shared chip list, then are clamped
 *    to the max duration, deduped, sorted
 *  - redirectWhitelist falls back to the derived public endpoints
 */
/** Alphanumeric characters of `shortTitle`, used as the invite-code prefix. */
function invitePrefixFromShortTitle(shortTitle: string): string {
  const compact = shortTitle.replace(/[^A-Za-z0-9]/g, '');
  return compact || 'FAIMS';
}

/**
 * Fill every branding label from `defaults.longTitle` or `defaults.shortTitle`.
 * An explicit value is kept. Composed strings (support subject, open-app
 * label and tooltip, server description) are whole-string overrides.
 */
function resolveBrandingNames(branding: SharedBuildConfig['branding']): void {
  const longTitle = branding.defaults.longTitle;
  const shortTitle = branding.defaults.shortTitle || longTitle;
  branding.defaults.shortTitle = shortTitle;

  const long = (value: string | undefined) => value || longTitle;
  const short = (value: string | undefined) => value || shortTitle;

  const app = branding.app;
  app.browserTitle = long(app.browserTitle);
  app.signInTitle = long(app.signInTitle);
  app.titleBar = short(app.titleBar);
  app.aboutName = long(app.aboutName);
  app.supportSubject = app.supportSubject || `${longTitle} Support`;
  app.mapAttribution = long(app.mapAttribution);
  app.catalogueTitle = long(app.catalogueTitle);
  app.catalogueShortTitle = short(app.catalogueShortTitle);

  const native = branding.native;
  native.selectorTitle = short(native.selectorTitle);
  native.capacitorName = long(native.capacitorName);

  const web = branding.web;
  web.documentTitle = long(web.documentTitle);
  web.logoTitle = long(web.logoTitle);
  web.logoSubtitle = short(web.logoSubtitle);
  web.openAppLabel = web.openAppLabel || `${shortTitle} App`;
  web.openAppTooltip =
    web.openAppTooltip ||
    `Open the ${longTitle} data collection app in a new window`;

  const api = branding.api;
  api.serverName = long(api.serverName);
  api.serverDescription =
    api.serverDescription || `${longTitle} Conductor Server`;
  api.inviteCodePrefix =
    api.inviteCodePrefix || invitePrefixFromShortTitle(shortTitle);
  api.emailDisplayName = long(api.emailDisplayName);
}

function applySharedInvariants(c: SharedBuildConfig): SharedBuildConfig {
  applySecretsOverlay(c);
  // Derive the concrete endpoints from the domain structure (when present),
  // overriding the endpoint defaults. Shared by the app build, web build and
  // the CDK so the same core.domains cannot yield drifting URLs.
  if (c.domains) {
    const derived = deriveEndpointsFromDomains(c.domains);
    const ep = c.endpoints as Record<string, unknown>;
    for (const [key, value] of Object.entries(derived)) {
      if (value !== undefined) ep[key] = value;
    }
  }
  // The app authenticates against conductorUrls. An omitted / empty list
  // (a core that only set apiUrl) must still yield a server — fall back
  // to the Conductor / API URL.
  if (!c.endpoints.conductorUrls.length && c.endpoints.apiUrl) {
    c.endpoints.conductorUrls = [c.endpoints.apiUrl];
  }
  resolveBrandingNames(c.branding);
  if (!c.ios.bundleIdentifier) c.ios.bundleIdentifier = c.android.appId;
  c.maps.offlineMaps = clampOfflineMaps(c.maps.mapSource, c.maps.offlineMaps);
  c.authTokens.longLivedTokenDurationHints = resolveLongLivedDurationHints(
    c.authTokens.longLivedTokenDurationHints,
    c.authTokens.maximumLongLivedDurationDays
  );
  c.endpoints.redirectWhitelist = buildRedirectWhitelist({
    apiUrl: c.endpoints.apiUrl,
    appUrl: c.endpoints.appUrl,
    webUrl: c.endpoints.webUrl,
    appId: c.android.appId,
    additionalUrls: c.endpoints.redirectWhitelist,
  });
  return c;
}

/**
 * The core shared config object: every top-level group, each defaulted and
 * `.strict()`, but WITHOUT the shared invariants transform. Exported so
 * deployment tooling (e.g. the aws-cdk `config.core` slot) can
 * compose it into a nested schema without re-declaring the groups.
 */
export const BuildConfigCoreObjectSchema = z
  .object({
    endpoints: EndpointsBuildConfigSchema.default(() =>
      EndpointsBuildConfigSchema.parse({})
    ),
    domains: DomainsBuildConfigSchema,
    branding: BrandingBuildConfigSchema.default(() =>
      BrandingBuildConfigSchema.parse({})
    ),
    support: SupportBuildConfigSchema.default(() =>
      SupportBuildConfigSchema.parse({})
    ),
    notebookAndRecordUX: NotebookAndRecordUxBuildConfigSchema.default(() =>
      NotebookAndRecordUxBuildConfigSchema.parse({})
    ),
    maps: MapsBuildConfigSchema.default(() => MapsBuildConfigSchema.parse({})),
    sync: SyncBuildConfigSchema.default(() => SyncBuildConfigSchema.parse({})),
    attachments: AttachmentsBuildConfigSchema.default(() =>
      AttachmentsBuildConfigSchema.parse({})
    ),
    attachmentStorage: AttachmentStorageBuildConfigSchema.default(() =>
      AttachmentStorageBuildConfigSchema.parse({})
    ),
    spatialCapacity: SpatialCapacityBuildConfigSchema.default(() =>
      SpatialCapacityBuildConfigSchema.parse({})
    ),
    migration: MigrationBuildConfigSchema.default(() =>
      MigrationBuildConfigSchema.parse({})
    ),
    identity: IdentityBuildConfigSchema,
    auth: AuthBuildConfigSchema,
    authProviders: AuthProviderConfigMapSchema.default(() =>
      AuthProviderConfigMapSchema.parse({})
    ),
    authTokens: AuthTokensBuildConfigSchema.default(() =>
      AuthTokensBuildConfigSchema.parse({})
    ),
    limits: LimitsBuildConfigSchema.default(() =>
      LimitsBuildConfigSchema.parse({})
    ),
    email: EmailBuildConfigSchema.default(() =>
      EmailBuildConfigSchema.parse({})
    ),
    observability: ObservabilityBuildConfigSchema.default(() =>
      ObservabilityBuildConfigSchema.parse({})
    ),
    teamAndRolePolicy: TeamAndRolePolicyBuildConfigSchema.default(() =>
      TeamAndRolePolicyBuildConfigSchema.parse({})
    ),
    webDesignerLimits: WebDesignerLimitsBuildConfigSchema.default(() =>
      WebDesignerLimitsBuildConfigSchema.parse({})
    ),
    android: AndroidBuildConfigSchema.default(() =>
      AndroidBuildConfigSchema.parse({})
    ),
    ios: IosBuildConfigSchema.default(() => IosBuildConfigSchema.parse({})),
    couchdb: CouchdbBuildConfigSchema.default(() =>
      CouchdbBuildConfigSchema.parse({})
    ),
    conductor: ConductorBuildConfigSchema.default(() =>
      ConductorBuildConfigSchema.parse({})
    ),
    dev: DevBuildConfigSchema.default(() => DevBuildConfigSchema.parse({})),
    app: AppBuildConfigSchema.default(() => AppBuildConfigSchema.parse({})),
    pouchdb: PouchdbBuildConfigSchema.default(() =>
      PouchdbBuildConfigSchema.parse({})
    ),
    secrets: SecretsBuildConfigSchema,
  })
  .strict();

/**
 * The full shared config: the core object + the shared invariants transform.
 * This is what `core.json` (and the merged secrets overlay) is validated
 * against before env generation.
 */
export const BuildConfigSchema = BuildConfigCoreObjectSchema.transform(
  applySharedInvariants
).superRefine((c, ctx) => {
  validateMapAndAutosuggestKeys(c.maps, ctx, {
    mapbox: ['maps', 'autosuggestMapboxKey'],
    tiler: ['maps', 'autosuggestMapTilerKey'],
  });
});

/**
 * Same shape as SharedBuildConfig. Kept as an alias so generator, contract
 * and parser share one canonical type name going forward.
 */
export const RuntimeConfigSchema = BuildConfigSchema;

/** Alias for {@link SharedBuildConfig} after defaults and shared invariants are applied. */
export type RuntimeConfig = SharedBuildConfig;

/**
 * A config where groups and their fields may be absent, including one level
 * of nesting such as `app.security`. Arrays stay intact. Consumed by
 * toRuntimeConfig, whose schema fills the remaining defaults.
 */
type DeepPartial<T> = T extends readonly (infer U)[]
  ? readonly U[]
  : T extends object
    ? {[K in keyof T]?: DeepPartial<T[K]>}
    : T;

export type PartialBuildConfig = DeepPartial<SharedBuildConfig>;

/** Parse and validate source JSON config into the canonical config. */
export function parseBuildConfig(raw: unknown): SharedBuildConfig {
  return BuildConfigSchema.parse(raw);
}

/** Fill defaults/invariants in a partial config to produce the runtime config. */
export function toRuntimeConfig(parsed: PartialBuildConfig): RuntimeConfig {
  return RuntimeConfigSchema.parse(parsed);
}
