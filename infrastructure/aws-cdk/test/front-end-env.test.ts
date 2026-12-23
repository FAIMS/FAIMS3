import fs from 'fs';
import path from 'path';
import {parseBuildConfig} from '@faims3/build-config';
import {
  buildFaimsAppBundlingEnv,
  overlayPublicServiceUrls,
} from '../lib/components/front-end';

describe('buildFaimsAppBundlingEnv', () => {
  const env = buildFaimsAppBundlingEnv({
    coreConfig: parseBuildConfig({
      identity: {serverId: 'test-issuer'},
      auth: {jwtIss: 'https://issuer.example'},
    }),
    conductorUrl: 'https://api.example.com',
    webUrl: 'https://web.example.com',
    appUrl: 'https://app.example.com',
    docsUrl: 'https://docs.example.com',
    debugMode: false,
  });

  it('emits contract defaults instead of a second hardcoded mapping', () => {
    expect(env.VITE_CLUSTER_ADMIN_GROUP_NAME).toBe('cluster-admin');
    expect(env.VITE_SHOW_NEW_NOTEBOOK).toBe('true');
    expect(env.VITE_SHOW_RECORD_SUMMARY_COUNTS).toBe('true');
    expect(env.VITE_GPS_TRACK_MAX_POINTS).toBe('17280');
    expect(env.VITE_SHOW_WIPE).toBe('true');
    expect(env.VITE_SHOW_POUCHDB_BROWSER).toBe('true');
    expect(env.VITE_SHOW_ON_DEVICE_BACKUP).toBe('true');
  });

  it('overlays CDK-resolved URLs, platform flags, and debug mode', () => {
    expect(env.VITE_CONDUCTOR_URL).toBe('https://api.example.com');
    expect(env.VITE_API_URL).toBe('https://api.example.com');
    expect(env.VITE_WEB_URL).toBe('https://web.example.com');
    expect(env.VITE_APP_URL).toBe('https://app.example.com');
    expect(env.VITE_DOCS_URL).toBe('https://docs.example.com');
    expect(env.platform).toBe('web');
    expect(env.serverprefix).toBe('fieldmark');
    expect(env.VITE_DEBUG_APP).toBe('false');
    expect(env.VITE_DEBUG_POUCHDB).toBe('false');
    expect(env.VITE_WEB_CONTENTS_DEBUGGING_ENABLED).toBe('false');
    expect(env.VITE_SCREEN_CAPTURE_BLOCKED).toBe('false');
  });
});

describe('deployment sample core', () => {
  it('keeps WebView debugging and screen-capture blocking off', () => {
    const raw = JSON.parse(
      fs.readFileSync(
        path.join(__dirname, '../configs/sample/core.json'),
        'utf8'
      )
    );
    const parsed = parseBuildConfig(raw);
    expect(Object.keys(raw.dev)).toEqual([
      'developerMode',
      'debugApp',
      'debugPouchDb',
    ]);
    expect(Object.keys(raw.app)).toEqual(['showWipe', 'security']);
    expect(parsed.app.showWipe).toBe(true);
    expect(Object.keys(raw.app.security)).toEqual([
      'showPouchDbBrowser',
      'showOnDeviceBackup',
      'webContentsDebuggingEnabled',
      'screenCaptureBlocked',
    ]);
    expect(parsed.app.security.webContentsDebuggingEnabled).toBe(false);
    expect(parsed.app.security.screenCaptureBlocked).toBe(false);
  });
});

describe('overlayPublicServiceUrls', () => {
  it('writes the public service URLs onto an existing env map', () => {
    const env = overlayPublicServiceUrls(
      {VITE_THEME: 'default'},
      {
        webUrl: 'https://web.example.com',
        apiUrl: 'https://api.example.com',
        appUrl: 'https://app.example.com',
        docsUrl: 'https://docs.example.com',
      }
    );
    expect(env.VITE_WEB_URL).toBe('https://web.example.com');
    expect(env.VITE_API_URL).toBe('https://api.example.com');
    expect(env.VITE_APP_URL).toBe('https://app.example.com');
    expect(env.VITE_DOCS_URL).toBe('https://docs.example.com');
    expect(env.VITE_THEME).toBe('default');
  });
});
