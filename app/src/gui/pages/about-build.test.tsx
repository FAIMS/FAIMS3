// SPDX-License-Identifier: Apache-2.0

/*
 * Filename: about-build.tsx
 * Description:
 *   Renders the about-build page and checks the configuration summary.
 */

import {fireEvent, render, screen, within} from '@testing-library/react';
import {BrowserRouter as Router} from 'react-router-dom';
import AboutBuild from './about-build';
import {progressiveSaveFiles} from '../../sync/data-dump';
import {config} from '../../buildconfig';
import {afterEach, expect, test, vi} from 'vitest';

const configOverrides = vi.hoisted(() => ({
  showOnDeviceBackup: undefined as boolean | undefined,
}));

vi.mock('../../buildconfig', async importOriginal => {
  const actual = await importOriginal<typeof import('../../buildconfig')>();
  return {
    ...actual,
    config: new Proxy(actual.config, {
      get(target, prop, receiver) {
        if (
          prop === 'showOnDeviceBackup' &&
          configOverrides.showOnDeviceBackup !== undefined
        ) {
          return configOverrides.showOnDeviceBackup;
        }
        return Reflect.get(target, prop, receiver);
      },
    }),
  };
});

vi.mock('../../sync/data-dump', () => ({
  progressiveSaveFiles: vi.fn(() => {}),
  doDumpDownload: vi.fn(() => {}),
}));

afterEach(() => {
  configOverrides.showOnDeviceBackup = undefined;
});

test('Check about-build component', async () => {
  render(
    <Router>
      <AboutBuild />
    </Router>
  );
  expect(screen.getByRole('heading', {name: 'Configuration'})).toBeTruthy();

  const configuration = screen.getByTestId('build-configuration');
  expect(configuration.querySelector('pre')).toBeNull();
  expect(configuration.querySelector('table')).toBeNull();

  const configList = within(configuration);
  expect(configList.getByText('App name')).toBeTruthy();
  expect(configList.getByText(config.headingAppName)).toBeTruthy();
  expect(configList.getByText('App ID')).toBeTruthy();
  expect(configList.getByText(config.appId)).toBeTruthy();
  const serverLabel = config.conductorUrls.length > 1 ? 'Servers' : 'Server';
  expect(configList.getByText(serverLabel)).toBeTruthy();
  for (const url of config.conductorUrls) {
    expect(configList.getByText(url)).toBeTruthy();
  }
  expect(configList.getByText('Version')).toBeTruthy();
  expect(configList.getByText(config.appVersion)).toBeTruthy();
  expect(configList.getByText('Commit')).toBeTruthy();
  expect(
    configList.getByText(config.commitHash ?? 'Not provided.')
  ).toBeTruthy();
  expect(configList.queryByText('Records called')).toBeNull();
  expect(configList.queryByText('Maps')).toBeNull();
  expect(configList.queryByText('Offline maps')).toBeNull();

  expect(screen.getByText(config.supportEmail)).toBeTruthy();
  expect(screen.getByText(config.privacyPolicyUrl)).toBeTruthy();
  if (config.contactUrl) {
    expect(screen.getByText(config.contactUrl)).toBeTruthy();
  }
  if (config.runningUnderTest) {
    expect(screen.getByText('Running under test')).toBeTruthy();
  }

  expect(screen.getByText('Refresh the app')).toBeTruthy();

  if (config.showOnDeviceBackup) {
    expect(screen.getByText('Backup from this device')).toBeTruthy();
    fireEvent.click(screen.getByText('Share local database contents'));
    expect(progressiveSaveFiles).toBeCalled();
  } else {
    expect(screen.queryByText('Backup from this device')).toBeNull();
    expect(screen.queryByText('Share local database contents')).toBeNull();
  }

  if (config.showWipe) {
    expect(screen.getByText('Wipe and reset everything')).toBeTruthy();
  }

  if (config.showPouchdbBrowser) {
    expect(screen.getByText('Open Raw Database Interface')).toBeTruthy();
  }
});

test('hides on-device backup when the config flag is off', () => {
  configOverrides.showOnDeviceBackup = false;
  render(
    <Router>
      <AboutBuild />
    </Router>
  );
  expect(screen.queryByText('Backup from this device')).toBeNull();
  expect(screen.queryByText('Share local database contents')).toBeNull();
});
