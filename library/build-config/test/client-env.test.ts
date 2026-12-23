import test from 'node:test';
import assert from 'node:assert/strict';
import {generateEnv as generateEnvRaw} from '../src/generate-build-config';
import {parseApiEnv} from '../src/client-env/api-env';
import {parseAppEnv} from '../src/client-env/app-env';
import {parseDesignerEnv} from '../src/client-env/designer-env';
import {parseWebEnv} from '../src/client-env/web-env';
import type {PartialBuildConfig} from '../src/build-config';

const MINIMAL_APP = {
  VITE_CONDUCTOR_URL: 'http://localhost:8080',
  VITE_APP_LONG_TITLE: 'FAIMS',
  VITE_APP_ID: 'org.fedarch.faims3',
};

const MINIMAL_WEB = {
  VITE_WEB_URL: 'http://localhost:3001',
  VITE_API_URL: 'http://localhost:8080',
  VITE_APP_URL: 'http://localhost:3000',
  VITE_APP_LONG_TITLE: 'FAIMS',
};

const MINIMAL_API = {
  CONDUCTOR_SERVER_ID: 'test-issuer',
  CONDUCTOR_JWT_ISS: 'https://issuer.example',
  CONDUCTOR_PUBLIC_URL: 'http://localhost:8080',
  WEB_APP_PUBLIC_URL: 'http://localhost:3000',
  COUCHDB_INTERNAL_URL: 'http://localhost:5984',
  COUCHDB_PUBLIC_URL: 'http://localhost:5984',
  COUCHDB_USER: 'admin',
  COUCHDB_PASSWORD: 'aSecretPasswordThatCantBeGuessed',
  REDIRECT_WHITELIST: 'http://localhost:3000,http://localhost:3001',
  EMAIL_SERVICE_TYPE: 'MOCK',
  ATTACHMENT_STORAGE_TYPE: 'MOCK',
};

function generateEnv(
  args: Parameters<typeof generateEnvRaw>[0]
): ReturnType<typeof generateEnvRaw> {
  const config = (args.config ?? {}) as Record<string, unknown>;
  const auth = {...((config.auth ?? {}) as Record<string, unknown>)};
  const identity = {...((config.identity ?? {}) as Record<string, unknown>)};
  return generateEnvRaw({
    ...args,
    config: {
      ...config,
      auth: {jwtIss: 'https://issuer.example', ...auth},
      identity: {
        serverId: 'test-issuer',
        ...identity,
      },
    },
  });
}

function envMap(output: string): Record<string, unknown> {
  const raw: Record<string, unknown> = {};
  for (const line of output.split('\n')) {
    if (!line.includes('=')) continue;
    const idx = line.indexOf('=');
    raw[line.slice(0, idx)] = line.slice(idx + 1);
  }
  return raw;
}

test('parseAppEnv / parseWebEnv / parseApiEnv reject empty env', () => {
  assert.throws(() => parseAppEnv({}), /VITE_CONDUCTOR_URL|VITE_APP_ID/);
  assert.throws(
    () => parseWebEnv({}),
    /VITE_WEB_URL|VITE_API_URL|VITE_APP_URL/
  );
  assert.throws(
    () => parseApiEnv({}),
    /CONDUCTOR_PUBLIC_URL|WEB_APP_PUBLIC_URL|COUCHDB_|REDIRECT_WHITELIST/
  );
});

test('parseAppEnv requires conductor URL and app id', () => {
  assert.throws(
    () => parseAppEnv({VITE_APP_LONG_TITLE: 'FAIMS', VITE_APP_ID: 'org.x'}),
    /VITE_CONDUCTOR_URL/
  );
  assert.throws(
    () =>
      parseAppEnv({
        VITE_CONDUCTOR_URL: 'http://localhost:8080',
        VITE_APP_LONG_TITLE: 'FAIMS',
      }),
    /VITE_APP_ID/
  );
});

test('parseWebEnv requires web, api, and app URLs', () => {
  assert.throws(
    () =>
      parseWebEnv({
        VITE_API_URL: 'http://localhost:8080',
        VITE_APP_URL: 'http://localhost:3000',
        VITE_APP_LONG_TITLE: 'FAIMS',
      }),
    /VITE_WEB_URL/
  );
});

test('parseApiEnv requires couch credentials and redirect whitelist', () => {
  assert.throws(
    () =>
      parseApiEnv({
        CONDUCTOR_PUBLIC_URL: 'http://localhost:8080',
        WEB_APP_PUBLIC_URL: 'http://localhost:3000',
        COUCHDB_INTERNAL_URL: 'http://localhost:5984',
        COUCHDB_PUBLIC_URL: 'http://localhost:5984',
        COUCHDB_USER: 'admin',
        REDIRECT_WHITELIST: 'http://localhost:3000',
      }),
    /COUCHDB_PASSWORD/
  );
  assert.throws(
    () =>
      parseApiEnv({
        ...MINIMAL_API,
        REDIRECT_WHITELIST: '',
      }),
    /REDIRECT_WHITELIST/
  );
});

test('parseApiEnv requires SMTP credentials when EMAIL_SERVICE_TYPE is SMTP', () => {
  assert.throws(
    () =>
      parseApiEnv({
        ...MINIMAL_API,
        EMAIL_SERVICE_TYPE: 'SMTP',
      }),
    /SMTP/
  );
  const parsed = parseApiEnv({
    ...MINIMAL_API,
    EMAIL_SERVICE_TYPE: 'SMTP',
    SMTP_HOST: 'smtp.example.com',
    SMTP_USER: 'user',
    SMTP_PASSWORD: 'pass',
  });
  assert.equal(parsed.emailServiceType, 'SMTP');
  assert.equal(parsed.smtp?.host, 'smtp.example.com');
  assert.equal(parsed.smtp?.secure, false);
});

test('parseApiEnv restores FILE-key and instance-name fallbacks when profile env is blank', () => {
  const omitted = parseApiEnv(MINIMAL_API);
  assert.equal(omitted.conductorKeyId, 'test');
  assert.equal(omitted.keyFileHost, 'conductor');
  assert.equal(omitted.serverName, 'test');
  assert.equal(omitted.serverId, 'test-issuer');
  assert.equal(omitted.emailDisplayName, 'test');

  const profileOnly = parseApiEnv({
    ...MINIMAL_API,
    PROFILE_NAME: 'prod',
  });
  assert.equal(profileOnly.conductorKeyId, 'prod');
  assert.equal(profileOnly.keyFileHost, 'prod');
  assert.equal(profileOnly.serverName, 'prod');
  assert.equal(profileOnly.serverId, 'test-issuer');

  const both = parseApiEnv({
    ...MINIMAL_API,
    PROFILE_NAME: 'prod',
    CONDUCTOR_SERVER_NAME: 'Example Server',
    CONDUCTOR_SERVER_ID: 'example-server',
  });
  assert.equal(both.conductorKeyId, 'prod');
  assert.equal(both.keyFileHost, 'prod');
  assert.equal(both.serverName, 'Example Server');
  assert.equal(both.serverId, 'example-server');
  assert.equal(both.jwtIss, 'https://issuer.example');
  assert.equal(both.emailDisplayName, 'Example Server');
});

test('parseApiEnv leaves testEmailAddress undefined outside test unless set', () => {
  const outsideTest = parseApiEnv(MINIMAL_API, {runningUnderTest: false});
  assert.equal(outsideTest.testEmailAddress, undefined);

  const underTest = parseApiEnv(MINIMAL_API, {runningUnderTest: true});
  assert.equal(underTest.testEmailAddress, 'fake@gmail.com');

  const explicit = parseApiEnv(
    {...MINIMAL_API, TEST_EMAIL_ADDRESS: 'ops@example.org'},
    {runningUnderTest: false}
  );
  assert.equal(explicit.testEmailAddress, 'ops@example.org');
});

test('generated api env without couchdb.password fails parseApiEnv', () => {
  const env = generateEnv({
    config: {
      endpoints: {
        apiUrl: 'https://api.example.org',
        appUrl: 'https://app.example.org',
        webUrl: 'https://web.example.org',
      },
      email: {emailServiceType: 'MOCK'},
    },
    platform: 'api',
  });
  assert.throws(() => parseApiEnv(envMap(env)), /COUCHDB_PASSWORD/);
});

test('parseApiEnv treats omitted SMTP_SECURE as STARTTLS and honours an explicit true', () => {
  const omitted = parseApiEnv({
    ...MINIMAL_API,
    EMAIL_SERVICE_TYPE: 'SMTP',
    SMTP_HOST: 'smtp.example.com',
    SMTP_USER: 'user',
    SMTP_PASSWORD: 'pass',
  });
  assert.equal(omitted.smtp?.secure, false);

  const implicitTls = parseApiEnv({
    ...MINIMAL_API,
    EMAIL_SERVICE_TYPE: 'SMTP',
    SMTP_HOST: 'smtp.example.com',
    SMTP_USER: 'user',
    SMTP_PASSWORD: 'pass',
    SMTP_SECURE: 'true',
  });
  assert.equal(implicitTls.smtp?.secure, true);
});

test('parseApiEnv forces MOCK email under test even when SMTP is configured', () => {
  const parsed = parseApiEnv(
    {
      ...MINIMAL_API,
      EMAIL_SERVICE_TYPE: 'SMTP',
    },
    {runningUnderTest: true}
  );
  assert.equal(parsed.emailServiceType, 'MOCK');
  assert.equal(parsed.smtp, undefined);
  assert.equal(parsed.exportRateLimiterEnabled, false);
  assert.equal(parsed.feedbackRateLimiterEnabled, false);
});

test('parseApiEnv defaults feedback destination and limiter, and honours overrides', () => {
  const defaults = parseApiEnv(MINIMAL_API, {runningUnderTest: false});
  assert.equal(defaults.feedbackEmail, 'support@fieldmark.au');
  assert.equal(defaults.feedbackSubject, 'In-app feedback');
  assert.equal(defaults.feedbackRateLimiterEnabled, true);
  assert.equal(defaults.feedbackRateLimiterWindowMs, 600000);
  assert.equal(defaults.feedbackRateLimiterPerWindow, 5);

  const overridden = parseApiEnv(
    {
      ...MINIMAL_API,
      FEEDBACK_EMAIL: 'product@example.org',
      FEEDBACK_SUBJECT: 'Fieldmark product feedback',
      FEEDBACK_RATE_LIMITER_ENABLED: 'false',
      FEEDBACK_RATE_LIMITER_WINDOW_MS: '120000',
      FEEDBACK_RATE_LIMITER_PER_WINDOW: '3',
    },
    {runningUnderTest: false}
  );
  assert.equal(overridden.feedbackEmail, 'product@example.org');
  assert.equal(overridden.feedbackSubject, 'Fieldmark product feedback');
  assert.equal(overridden.feedbackRateLimiterEnabled, false);
  assert.equal(overridden.feedbackRateLimiterWindowMs, 120000);
  assert.equal(overridden.feedbackRateLimiterPerWindow, 3);
});

test('parseApiEnv defaults loginLockoutEnabled true outside test and forces false under test', () => {
  const unsetOutsideTest = parseApiEnv(MINIMAL_API, {runningUnderTest: false});
  assert.equal(unsetOutsideTest.loginLockoutEnabled, true);
  assert.equal(unsetOutsideTest.authAttemptLimiterEnabled, true);

  const envTrueOutsideTest = parseApiEnv(
    {...MINIMAL_API, LOGIN_LOCKOUT_ENABLED: 'true'},
    {runningUnderTest: false}
  );
  assert.equal(envTrueOutsideTest.loginLockoutEnabled, true);

  const envFalseOutsideTest = parseApiEnv(
    {...MINIMAL_API, LOGIN_LOCKOUT_ENABLED: 'false'},
    {runningUnderTest: false}
  );
  assert.equal(envFalseOutsideTest.loginLockoutEnabled, false);

  const forcedOffUnderTest = parseApiEnv(
    {...MINIMAL_API, LOGIN_LOCKOUT_ENABLED: 'true'},
    {runningUnderTest: true}
  );
  assert.equal(forcedOffUnderTest.loginLockoutEnabled, false);

  const independentOfAttemptLimiter = parseApiEnv(
    {
      ...MINIMAL_API,
      ATTEMPT_LIMITER_ENABLED: 'false',
    },
    {runningUnderTest: false}
  );
  assert.equal(independentOfAttemptLimiter.authAttemptLimiterEnabled, false);
  assert.equal(independentOfAttemptLimiter.loginLockoutEnabled, true);
});

test('parseApiEnv requires S3 bucket, prefix, and region when ATTACHMENT_STORAGE_TYPE is S3', () => {
  assert.throws(
    () =>
      parseApiEnv(
        {
          ...MINIMAL_API,
          ATTACHMENT_STORAGE_TYPE: 'S3',
        },
        {runningUnderTest: false}
      ),
    /ATTACHMENT_S3_BUCKET.*ATTACHMENT_S3_PREFIX.*ATTACHMENT_S3_REGION/
  );
  const parsed = parseApiEnv(
    {
      ...MINIMAL_API,
      ATTACHMENT_STORAGE_TYPE: 'S3',
      ATTACHMENT_S3_BUCKET: 'my-bucket',
      ATTACHMENT_S3_PREFIX: 'layers',
      ATTACHMENT_S3_REGION: 'ap-southeast-2',
      ATTACHMENT_S3_ENDPOINT: 'http://localhost:9000',
    },
    {runningUnderTest: false}
  );
  assert.equal(parsed.attachmentStorageType, 'S3');
  assert.equal(parsed.attachmentStorage.bucket, 'my-bucket');
  assert.equal(parsed.attachmentStorage.prefix, 'layers');
  assert.equal(parsed.attachmentStorage.region, 'ap-southeast-2');
  assert.equal(parsed.attachmentStorage.endpoint, 'http://localhost:9000');
  assert.equal(parsed.attachmentStorage.forcePathStyle, true);
});

test('parseApiEnv forces MOCK attachment storage and capacity provider under test', () => {
  const parsed = parseApiEnv(
    {
      ...MINIMAL_API,
      ATTACHMENT_STORAGE_TYPE: 'S3',
      CAPACITY_PROVIDER: 'ECS',
    },
    {runningUnderTest: true}
  );
  assert.equal(parsed.attachmentStorageType, 'MOCK');
  assert.equal(parsed.capacityProviderType, 'MOCK');
  assert.equal(parsed.capacityEcs, undefined);
});

test('parseApiEnv requires ECS capacity fields when CAPACITY_PROVIDER is ECS outside test', () => {
  assert.throws(
    () =>
      parseApiEnv(
        {
          ...MINIMAL_API,
          CAPACITY_PROVIDER: 'ECS',
        },
        {runningUnderTest: false}
      ),
    /CAPACITY_ECS_CLUSTER/
  );
  const parsed = parseApiEnv(
    {
      ...MINIMAL_API,
      CAPACITY_PROVIDER: 'ECS',
      CAPACITY_ECS_CLUSTER: 'cluster-1',
      CAPACITY_ECS_WORKER_TASK_DEFINITION: 'arn:task-def/worker:1',
      CAPACITY_ECS_WORKER_TASK_FAMILY: 'worker',
      CAPACITY_ECS_WORKER_CONTAINER: 'spatial-worker-container',
      CAPACITY_ECS_SUBNETS: 'subnet-1, subnet-2',
      CAPACITY_ECS_SECURITY_GROUPS: 'sg-1',
    },
    {runningUnderTest: false}
  );
  assert.equal(parsed.capacityProviderType, 'ECS');
  assert.deepEqual(parsed.capacityEcs, {
    cluster: 'cluster-1',
    taskDefinition: 'arn:task-def/worker:1',
    taskFamily: 'worker',
    containerName: 'spatial-worker-container',
    subnets: ['subnet-1', 'subnet-2'],
    securityGroups: ['sg-1'],
    assignPublicIp: 'ENABLED',
  });
});

test('parseApiEnv allows API startup when DO capacity-manager fields are omitted', () => {
  const incomplete = parseApiEnv(
    {
      ...MINIMAL_API,
      CAPACITY_PROVIDER: 'DO_APP_PLATFORM',
    },
    {runningUnderTest: false}
  );
  assert.equal(incomplete.capacityProviderType, 'DO_APP_PLATFORM');
  assert.equal(incomplete.capacityDoApp, undefined);
  const parsed = parseApiEnv(
    {
      ...MINIMAL_API,
      CAPACITY_PROVIDER: 'DO_APP_PLATFORM',
      CAPACITY_DO_APP_ID: 'app-123',
      CAPACITY_DO_WORKER_APP_NAME: 'worker-app-123',
      CAPACITY_DO_WORKER_INSTANCE_SIZE: 'basic-s',
      CAPACITY_DO_WORKER_NAME: 'spatial-worker',
      CAPACITY_DO_API_TOKEN: 'do-token',
      CAPACITY_DO_API_BASE_URL: 'https://api.digitalocean.com/v2',
      CAPACITY_DO_RETRY_MAX_ATTEMPTS: '5',
      CAPACITY_DO_RETRY_BASE_DELAY_MS: '1000',
    },
    {runningUnderTest: false}
  );
  assert.equal(parsed.capacityProviderType, 'DO_APP_PLATFORM');
  assert.equal(parsed.capacityEcs, undefined);
  assert.deepEqual(parsed.capacityDoApp, {
    appId: 'app-123',
    workerAppName: 'worker-app-123',
    workerInstanceSize: 'basic-s',
    workerDeleteIdleBufferMs: undefined,
    workerName: 'spatial-worker',
    token: 'do-token',
    apiBaseUrl: 'https://api.digitalocean.com/v2',
    retryMaxAttempts: 5,
    retryBaseDelayMs: 1000,
  });

  const parsedByName = parseApiEnv(
    {
      ...MINIMAL_API,
      CAPACITY_PROVIDER: 'DO_APP_PLATFORM',
      CAPACITY_DO_APP_NAME: 'capacity-manager-example',
      CAPACITY_DO_WORKER_APP_NAME: 'worker-app-example',
      CAPACITY_DO_WORKER_INSTANCE_SIZE: 'basic-m',
      CAPACITY_DO_WORKER_NAME: 'spatial-worker',
      CAPACITY_DO_API_TOKEN: 'do-token',
    },
    {runningUnderTest: false}
  );
  assert.deepEqual(parsedByName.capacityDoApp, {
    appName: 'capacity-manager-example',
    workerAppName: 'worker-app-example',
    workerInstanceSize: 'basic-m',
    workerDeleteIdleBufferMs: undefined,
    workerName: 'spatial-worker',
    token: 'do-token',
    apiBaseUrl: undefined,
    retryMaxAttempts: undefined,
    retryBaseDelayMs: undefined,
  });
});

test('parseApiEnv parses spatial worker, GDAL, and observability flags', () => {
  const parsed = parseApiEnv(
    {
      ...MINIMAL_API,
      MEMORY_MONITOR_ENABLED: 'true',
      REQUEST_LOGGING_ENABLED: 'false',
      CAPACITY_MAX: '8',
      CAPACITY_SCALE_THRESHOLDS: '2,6,12',
      CAPACITY_STARVATION_MS: '0',
      CAPACITY_SCALE_IN_COOLDOWN_MS: '0',
      SPATIAL_WORKER_IDLE_EXIT_MS: '0',
      GDAL_NUM_THREADS: '4',
      GDAL_CACHEMAX: '1024',
      GDAL_WARP_MEMORY_MB: '512',
      GDAL_WARP_MULTI: 'false',
      TIPPECANOE_MAX_THREADS: '4',
    },
    {runningUnderTest: false}
  );
  assert.equal(parsed.memoryMonitorEnabled, true);
  assert.equal(parsed.requestLoggingEnabled, false);
  assert.equal(parsed.capacityMax, 8);
  assert.deepEqual(parsed.capacityScaleThresholds, [2, 6, 12]);
  assert.equal(parsed.capacityStarvationMs, 0);
  assert.equal(parsed.capacityScaleInCooldownMs, 0);
  assert.equal(parsed.spatialWorkerIdleExitMs, 0);
  assert.equal(parsed.gdalNumThreads, '4');
  assert.equal(parsed.gdalCacheMaxMb, 1024);
  assert.equal(parsed.gdalWarpMemoryMb, 512);
  assert.equal(parsed.gdalWarpMulti, false);
  assert.equal(parsed.tippecanoeMaxThreads, 4);
});

test('parseApiEnv defaults requestLoggingEnabled true outside test and forces false under test', () => {
  const unsetOutsideTest = parseApiEnv(MINIMAL_API, {runningUnderTest: false});
  assert.equal(unsetOutsideTest.requestLoggingEnabled, true);

  const envTrueOutsideTest = parseApiEnv(
    {...MINIMAL_API, REQUEST_LOGGING_ENABLED: 'true'},
    {runningUnderTest: false}
  );
  assert.equal(envTrueOutsideTest.requestLoggingEnabled, true);

  const envFalseOutsideTest = parseApiEnv(
    {...MINIMAL_API, REQUEST_LOGGING_ENABLED: 'false'},
    {runningUnderTest: false}
  );
  assert.equal(envFalseOutsideTest.requestLoggingEnabled, false);

  const forcedOffUnderTest = parseApiEnv(
    {...MINIMAL_API, REQUEST_LOGGING_ENABLED: 'true'},
    {runningUnderTest: true}
  );
  assert.equal(forcedOffUnderTest.requestLoggingEnabled, false);
});

test('parseApiEnv forces disableMigrateOnStartup under test', () => {
  const omitted = parseApiEnv(MINIMAL_API, {runningUnderTest: false});
  assert.equal(omitted.disableMigrateOnStartup, false);

  const underTest = parseApiEnv(
    {
      ...MINIMAL_API,
      DISABLE_MIGRATE_ON_STARTUP: 'false',
      STARTUP_MIGRATION_LOCK_ENABLED: 'true',
    },
    {runningUnderTest: true}
  );
  assert.equal(underTest.disableMigrateOnStartup, true);
  assert.equal(underTest.startupMigrationLockEnabled, false);
});

test('parseApiEnv requires AWS_SECRET_KEY_ARN when KEY_SOURCE is AWS_SM', () => {
  assert.throws(
    () =>
      parseApiEnv({
        ...MINIMAL_API,
        KEY_SOURCE: 'AWS_SM',
      }),
    /AWS_SECRET_KEY_ARN/
  );
});

test('parseAppEnv maps a generated apps env into AppRuntimeConfig', () => {
  const config: PartialBuildConfig = {
    endpoints: {
      apiUrl: 'https://api.example.org',
      webUrl: 'https://web.example.org',
      appUrl: 'https://app.example.org',
      conductorUrls: ['https://api.example.org', 'https://api2.example.org'],
    },
    branding: {defaults: {longTitle: 'Fieldmark'}, theme: 'fieldmark'},
    notebookAndRecordUX: {notebookName: 'survey', navigation: 'breadcrumbs'},
    maps: {mapSource: 'maptiler', satelliteSource: 'esri', offlineMaps: false},
    android: {appId: 'org.example.app'},
  };
  const parsed = parseAppEnv(envMap(generateEnv({config, platform: 'apps'})));
  assert.equal(parsed.browserTitle, 'Fieldmark');
  assert.equal(parsed.titleBar, 'Fieldmark');
  assert.equal(parsed.supportSubject, 'Fieldmark Support');
  assert.equal(parsed.appId, 'org.example.app');
  assert.deepEqual(parsed.conductorUrls, [
    'https://api.example.org',
    'https://api2.example.org',
  ]);
  assert.equal(parsed.notebookName, 'survey');
  assert.equal(parsed.notebookNamePlural, 'surveys');
  assert.equal(parsed.navigationStyle, 'breadcrumbs');
  assert.equal(parsed.mapSource, 'maptiler');
  assert.equal(parsed.satelliteSource, 'esri');
  assert.equal(parsed.offlineMaps, false);
});

test('parseWebEnv maps a generated apps env into WebRuntimeConfig', () => {
  const config: PartialBuildConfig = {
    endpoints: {
      apiUrl: 'https://api.example.org',
      webUrl: 'https://web.example.org',
      appUrl: 'https://app.example.org',
    },
    branding: {
      defaults: {longTitle: 'Fieldmark'},
      web: {documentTitle: 'Centre', logoSubtitle: 'Centre'},
    },
    notebookAndRecordUX: {notebookName: 'project'},
  };
  const parsed = parseWebEnv(envMap(generateEnv({config, platform: 'apps'})));
  assert.equal(parsed.logoTitle, 'Fieldmark');
  assert.equal(parsed.documentTitle, 'Centre');
  assert.equal(parsed.logoSubtitle, 'Centre');
  assert.equal(parsed.openAppLabel, 'Fieldmark App');
  assert.equal(parsed.webUrl, 'https://web.example.org');
  assert.equal(parsed.apiUrl, 'https://api.example.org');
  assert.equal(parsed.appUrl, 'https://app.example.org');
  assert.equal(parsed.webHomeUrl, 'https://web.example.org/');
  assert.equal(
    parsed.signinPath,
    'https://api.example.org/login?redirect=https://web.example.org'
  );
  assert.equal(parsed.notebookNamePlural, 'projects');
  assert.equal(parsed.docsUrl, '');
});

test('parseWebEnv maps derived domains.docs onto docsUrl', () => {
  const parsed = parseWebEnv(
    envMap(
      generateEnv({
        config: {
          endpoints: {
            apiUrl: 'https://api.example.org',
            webUrl: 'https://web.example.org',
            appUrl: 'https://app.example.org',
          },
          domains: {
            base: 'bss.nbic.cloud',
            services: {docs: 'docs'},
          },
          branding: {defaults: {longTitle: 'BSS'}},
        },
        platform: 'apps',
      })
    )
  );
  assert.equal(parsed.docsUrl, 'https://docs.bss.nbic.cloud');
});

test('parseApiEnv maps a generated api env into ApiRuntimeConfig', () => {
  const config: PartialBuildConfig = {
    endpoints: {
      apiUrl: 'https://api.example.org',
      appUrl: 'https://app.example.org',
      webUrl: 'https://web.example.org',
      couchdbInternalUrl: 'https://couch.example.org',
      couchdbPublicUrl: 'https://couch.example.org',
      redirectWhitelist: ['https://web.example.org', 'https://app.example.org'],
    },
    branding: {
      api: {serverName: 'Example', inviteCodePrefix: 'EXM'},
    },
    identity: {
      serverId: 'example-issuer',
    },
    auth: {
      jwtIss: 'https://issuer.example/faims',
      profileName: 'prod',
      disableLocalLogin: true,
      provisionSsoUsersPolicy: 'own-team',
    },
    authTokens: {refreshTokenExpiryMinutes: 1440, accessTokenExpiryMinutes: 60},
    limits: {rateLimiterEnabled: false, jsonBodyLimit: '50mb'},
    email: {emailServiceType: 'MOCK'},
    couchdb: {user: 'admin', password: 'pw'},
    conductor: {internalPort: 8080},
  };
  const parsed = parseApiEnv(envMap(generateEnv({config, platform: 'api'})));
  assert.equal(parsed.conductorPublicUrl, 'https://api.example.org');
  assert.equal(parsed.webAppPublicUrl, 'https://app.example.org');
  assert.equal(parsed.conductorKeyId, 'prod');
  assert.equal(parsed.localLoginEnabled, false);
  assert.equal(parsed.provisionSSOUsersPolicy, 'own-team');
  assert.equal(parsed.accessTokenExpiryMinutes, 60);
  assert.equal(parsed.refreshTokenExpiryMinutes, 1440);
  assert.equal(parsed.emailServiceType, 'MOCK');
  assert.equal(parsed.conductorInternalPort, 8080);
  assert.equal(parsed.inviteCodePrefix, 'EXM');
  assert.equal(parsed.serverName, 'Example');
  assert.equal(parsed.serverId, 'example-issuer');
  assert.equal(parsed.jwtIss, 'https://issuer.example/faims');
  assert.equal(parsed.rateLimiterEnabled, false);
  assert.equal(parsed.jsonBodyLimit, '50mb');
  assert.deepEqual(parsed.redirectWhitelist, [
    'https://api.example.org',
    'https://app.example.org',
    'https://web.example.org',
    'org.fedarch.faims3://',
  ]);
  assert.equal(parsed.localCouchdbAuth.password, 'pw');
  assert.equal(parsed.couchAuthProxyEnabled, false);
});

test('parseApiEnv defaults couchAuthProxyEnabled true when omitted and honours overrides', () => {
  assert.equal(parseApiEnv(MINIMAL_API).couchAuthProxyEnabled, true);
  assert.equal(
    parseApiEnv({...MINIMAL_API, COUCH_AUTH_PROXY_ENABLED: 'false'})
      .couchAuthProxyEnabled,
    false
  );
  assert.equal(
    parseApiEnv({...MINIMAL_API, COUCH_AUTH_PROXY_ENABLED: 'true'})
      .couchAuthProxyEnabled,
    true
  );
});

test('parseApiEnv parses optional COUCH_AUTH_PROXY_INTERNAL_URL and round-trips through build-config', () => {
  assert.equal(parseApiEnv(MINIMAL_API).couchAuthProxyInternalUrl, undefined);
  assert.equal(
    parseApiEnv({...MINIMAL_API, COUCH_AUTH_PROXY_INTERNAL_URL: '   '})
      .couchAuthProxyInternalUrl,
    undefined
  );
  assert.equal(
    parseApiEnv({
      ...MINIMAL_API,
      COUCH_AUTH_PROXY_INTERNAL_URL: 'http://couch-auth-proxy:8000/',
    }).couchAuthProxyInternalUrl,
    'http://couch-auth-proxy:8000'
  );
  assert.throws(
    () =>
      parseApiEnv({
        ...MINIMAL_API,
        COUCH_AUTH_PROXY_INTERNAL_URL: 'not-a-url',
      }),
    /Invalid URL for COUCH_AUTH_PROXY_INTERNAL_URL/
  );

  const withoutInternal = envMap(generateEnv({config: {}, platform: 'api'}));
  assert.equal(withoutInternal.COUCH_AUTH_PROXY_INTERNAL_URL, undefined);

  const withInternal = envMap(
    generateEnv({
      config: {
        couchdb: {password: 'pw'},
        endpoints: {
          couchAuthProxyInternalUrl: 'http://couch-auth-proxy:8000',
        },
      },
      platform: 'api',
    })
  );
  assert.equal(
    withInternal.COUCH_AUTH_PROXY_INTERNAL_URL,
    'http://couch-auth-proxy:8000'
  );
  assert.equal(
    parseApiEnv(withInternal).couchAuthProxyInternalUrl,
    'http://couch-auth-proxy:8000'
  );
});

test('web contents debugging defaults off and round-trips', () => {
  assert.equal(parseAppEnv(MINIMAL_APP).webContentsDebuggingEnabled, false);
  assert.equal(
    parseAppEnv({
      ...MINIMAL_APP,
      VITE_WEB_CONTENTS_DEBUGGING_ENABLED: 'true',
    }).webContentsDebuggingEnabled,
    true
  );
  assert.throws(
    () =>
      parseAppEnv({
        ...MINIMAL_APP,
        VITE_WEB_CONTENTS_DEBUGGING_ENABLED: 'banana',
      }),
    /Invalid boolean/i
  );

  const enabledRaw = envMap(
    generateEnv({
      config: {app: {security: {webContentsDebuggingEnabled: true}}},
      platform: 'apps',
    })
  );
  assert.equal(enabledRaw.VITE_WEB_CONTENTS_DEBUGGING_ENABLED, 'true');
  assert.equal(
    parseAppEnv({...MINIMAL_APP, ...enabledRaw}).webContentsDebuggingEnabled,
    true
  );

  const disabledRaw = envMap(generateEnv({config: {}, platform: 'apps'}));
  assert.equal(disabledRaw.VITE_WEB_CONTENTS_DEBUGGING_ENABLED, 'false');
  assert.equal(
    parseAppEnv({...MINIMAL_APP, ...disabledRaw}).webContentsDebuggingEnabled,
    false
  );
});

test('screen capture blocking defaults off and round-trips', () => {
  assert.equal(parseAppEnv(MINIMAL_APP).screenCaptureBlocked, false);
  assert.equal(
    parseAppEnv({
      ...MINIMAL_APP,
      VITE_SCREEN_CAPTURE_BLOCKED: 'true',
    }).screenCaptureBlocked,
    true
  );
  assert.throws(
    () =>
      parseAppEnv({
        ...MINIMAL_APP,
        VITE_SCREEN_CAPTURE_BLOCKED: 'banana',
      }),
    /Invalid boolean/i
  );

  const blockedRaw = envMap(
    generateEnv({
      config: {app: {security: {screenCaptureBlocked: true}}},
      platform: 'apps',
    })
  );
  assert.equal(blockedRaw.VITE_SCREEN_CAPTURE_BLOCKED, 'true');
  assert.equal(
    parseAppEnv({...MINIMAL_APP, ...blockedRaw}).screenCaptureBlocked,
    true
  );

  const allowedRaw = envMap(generateEnv({config: {}, platform: 'apps'}));
  assert.equal(allowedRaw.VITE_SCREEN_CAPTURE_BLOCKED, 'false');
  assert.equal(
    parseAppEnv({...MINIMAL_APP, ...allowedRaw}).screenCaptureBlocked,
    false
  );
});

test('on-device backup defaults on and round-trips', () => {
  assert.equal(parseAppEnv(MINIMAL_APP).showOnDeviceBackup, true);
  assert.equal(
    parseAppEnv({
      ...MINIMAL_APP,
      VITE_SHOW_ON_DEVICE_BACKUP: 'false',
    }).showOnDeviceBackup,
    false
  );
  assert.throws(
    () =>
      parseAppEnv({
        ...MINIMAL_APP,
        VITE_SHOW_ON_DEVICE_BACKUP: 'banana',
      }),
    /Invalid boolean/i
  );

  const enabledRaw = envMap(generateEnv({config: {}, platform: 'apps'}));
  assert.equal(enabledRaw.VITE_SHOW_ON_DEVICE_BACKUP, 'true');
  assert.equal(
    parseAppEnv({...MINIMAL_APP, ...enabledRaw}).showOnDeviceBackup,
    true
  );

  const disabledRaw = envMap(
    generateEnv({
      config: {app: {security: {showOnDeviceBackup: false}}},
      platform: 'apps',
    })
  );
  assert.equal(disabledRaw.VITE_SHOW_ON_DEVICE_BACKUP, 'false');
  assert.equal(
    parseAppEnv({...MINIMAL_APP, ...disabledRaw}).showOnDeviceBackup,
    false
  );
});

test('app env boolean vocabulary is strict', () => {
  for (const truthy of ['true', '1', 'on', 'yes']) {
    const parsed = parseAppEnv({...MINIMAL_APP, VITE_DEBUG_APP: truthy});
    assert.equal(parsed.debugApp, true, `expected ${truthy} -> true`);
  }
  for (const falsy of ['false', '0', 'off', 'no']) {
    const parsed = parseAppEnv({...MINIMAL_APP, VITE_DEBUG_APP: falsy});
    assert.equal(parsed.debugApp, false, `expected ${falsy} -> false`);
  }
  assert.throws(
    () => parseAppEnv({...MINIMAL_APP, VITE_DEBUG_APP: 'banana'}),
    /Invalid boolean/i
  );
});

test('non-numeric integer env values fail parse', () => {
  assert.throws(
    () => parseAppEnv({...MINIMAL_APP, VITE_POUCH_BATCH_SIZE: 'ten'}),
    /positive integer/i
  );
  assert.throws(
    () =>
      parseWebEnv({
        ...MINIMAL_WEB,
        VITE_MAXIMUM_LONG_LIVED_DURATION_DAYS: 'abc',
      }),
    /MAXIMUM_LONG_LIVED_DURATION_DAYS/
  );
});

test('parseAppEnv rejects blank conductor URL CSV', () => {
  assert.throws(
    () => parseAppEnv({...MINIMAL_APP, VITE_CONDUCTOR_URL: ''}),
    /VITE_CONDUCTOR_URL/
  );
  assert.throws(
    () => parseAppEnv({...MINIMAL_APP, VITE_CONDUCTOR_URL: ', ,,  ,'}),
    /VITE_CONDUCTOR_URL/
  );
  const trailing = parseAppEnv({
    ...MINIMAL_APP,
    VITE_CONDUCTOR_URL: 'https://api2.example.org,',
  });
  assert.deepEqual(trailing.conductorUrls, ['https://api2.example.org']);
});

test('commit version is sanitised on the app parser', () => {
  assert.equal(
    parseAppEnv({...MINIMAL_APP, VITE_COMMIT_VERSION: 'abcdef1'}).commitHash,
    'abcdef1'
  );
  assert.equal(
    parseAppEnv({
      ...MINIMAL_APP,
      VITE_COMMIT_VERSION: 'v1.2.3-ios-#abc1234',
    }).commitHash,
    'v1.2.3-ios-#abc1234'
  );
  assert.equal(
    parseAppEnv({
      ...MINIMAL_APP,
      VITE_COMMIT_VERSION: 'output of git rev-parse HEAD',
    }).commitHash,
    undefined
  );
});

test('bugsnag key: blank and literal false resolve to undefined', () => {
  assert.equal(
    parseAppEnv({...MINIMAL_APP, VITE_BUGSNAG_KEY: 'false'}).bugsnagKey,
    undefined
  );
  assert.equal(
    parseAppEnv({...MINIMAL_APP, VITE_BUGSNAG_KEY: ''}).bugsnagKey,
    undefined
  );
  assert.equal(
    parseAppEnv({...MINIMAL_APP, VITE_BUGSNAG_KEY: 'abc'}).bugsnagKey,
    'abc'
  );
});

test('app env enums accept historical uppercase values', () => {
  const parsed = parseAppEnv({
    ...MINIMAL_APP,
    VITE_AUTOSUGGEST_SOURCE: 'MAPBOX',
    VITE_AUTOSUGGEST_MAPBOX_KEY: 'pk',
    VITE_FORCE_REMOTE_DELETION: 'NEVER',
    VITE_MAP_SOURCE: 'OSM',
  });
  assert.equal(parsed.autosuggestSource, 'mapbox');
  assert.equal(parsed.forceRemoteDeletion, 'never');
  assert.equal(parsed.mapSource, 'osm');
});

test('blank VITE_MAP_SOURCE disables maps and survives generate→parse', () => {
  assert.equal(parseAppEnv(MINIMAL_APP).mapSource, 'osm');
  assert.equal(parseWebEnv(MINIMAL_WEB).mapSource, 'osm');
  assert.equal(
    parseAppEnv({...MINIMAL_APP, VITE_MAP_SOURCE: ''}).mapSource,
    ''
  );
  assert.equal(
    parseWebEnv({...MINIMAL_WEB, VITE_MAP_SOURCE: ''}).mapSource,
    ''
  );

  const raw = envMap(
    generateEnv({config: {maps: {mapSource: ''}}, platform: 'apps'})
  );
  assert.equal(raw.VITE_MAP_SOURCE, '');
  assert.equal(parseAppEnv({...MINIMAL_APP, ...raw}).mapSource, '');
  assert.equal(parseWebEnv({...MINIMAL_WEB, ...raw}).mapSource, '');
});

test('mapbox autosuggest requires a key on the app parser', () => {
  assert.throws(
    () => parseAppEnv({...MINIMAL_APP, VITE_AUTOSUGGEST_SOURCE: 'mapbox'}),
    /autosuggestMapboxKey|VITE_AUTOSUGGEST_MAPBOX_KEY/
  );
  const parsed = parseAppEnv({
    ...MINIMAL_APP,
    VITE_AUTOSUGGEST_SOURCE: 'mapbox',
    VITE_AUTOSUGGEST_MAPBOX_KEY: 'pk',
  });
  assert.equal(parsed.autosuggestSource, 'mapbox');
  assert.equal(parsed.mapboxAccessToken, 'pk');
});

test('country codes parse as uppercase arrays', () => {
  const parsed = parseAppEnv({
    ...MINIMAL_APP,
    VITE_MAPBOX_ADDRESS_COUNTRY: 'au,nz',
    VITE_MAPTILER_ADDRESS_COUNTRY: 'AU',
  });
  assert.deepEqual(parsed.mapboxAddressCountry, ['AU', 'NZ']);
  assert.deepEqual(parsed.maptilerAddressCountry, ['AU']);
});

test('parseDesignerEnv defaults and round-trips generated flags', () => {
  const defaults = parseDesignerEnv({});
  assert.equal(defaults.templateProtections, false);
  assert.equal(defaults.enablePlansInDesigner, true);

  const env = generateEnv({
    config: {
      webDesignerLimits: {
        templateProtections: true,
        enablePlansInDesigner: false,
      },
    },
    platform: 'apps',
  });
  const parsed = parseDesignerEnv(envMap(env));
  assert.equal(parsed.templateProtections, true);
  assert.equal(parsed.enablePlansInDesigner, false);
});

test('parseWebEnv unlimited duration maps to undefined', () => {
  const parsed = parseWebEnv({
    ...MINIMAL_WEB,
    VITE_MAXIMUM_LONG_LIVED_DURATION_DAYS: 'infinite',
  });
  assert.equal(parsed.maximumLongLivedDurationDays, undefined);
});

test('parseWebEnv parses VITE_EXCLUDED_TEAM_ROLES CSV and defaults to empty array', () => {
  const defaults = parseWebEnv(MINIMAL_WEB);
  assert.deepEqual(defaults.excludedTeamRoles, []);

  const parsed = parseWebEnv({
    ...MINIMAL_WEB,
    VITE_EXCLUDED_TEAM_ROLES: ' TEAM_MEMBER_CREATOR , TEAM_ADMIN , ',
  });
  assert.deepEqual(parsed.excludedTeamRoles, [
    'TEAM_MEMBER_CREATOR',
    'TEAM_ADMIN',
  ]);
});

test('parseAppEnv VITE_RESTART_SYNC_CHECKPOINT_ON_AUTH_UPGRADE defaults true and round-trips false', () => {
  assert.equal(
    parseAppEnv(MINIMAL_APP).restartSyncCheckpointOnAuthUpgrade,
    true
  );
  assert.equal(
    parseAppEnv({
      ...MINIMAL_APP,
      VITE_RESTART_SYNC_CHECKPOINT_ON_AUTH_UPGRADE: 'false',
    }).restartSyncCheckpointOnAuthUpgrade,
    false
  );

  const env = generateEnv({
    config: {
      sync: {
        restartSyncCheckpointOnAuthUpgrade: false,
      },
    },
    platform: 'apps',
  });
  assert.equal(
    parseAppEnv(envMap(env)).restartSyncCheckpointOnAuthUpgrade,
    false
  );
});
