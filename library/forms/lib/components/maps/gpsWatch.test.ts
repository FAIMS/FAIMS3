// SPDX-License-Identifier: Apache-2.0

import {Geolocation, Position} from '@capacitor/geolocation';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {
  GPS_WATCH_RESTART_DELAY_MS,
  GPS_WATCH_TIMEOUT_CODE,
  startGpsWatch,
} from './gpsWatch';

vi.mock('@capacitor/geolocation', () => ({
  Geolocation: {watchPosition: vi.fn(), clearWatch: vi.fn()},
}));
vi.mock('../../logging', () => ({logWarn: vi.fn()}));

const POSITION = {timestamp: 1, coords: {}} as Position;
const TIMEOUT = {code: GPS_WATCH_TIMEOUT_CODE, message: 'too slow'};

const watchPosition = vi.mocked(Geolocation.watchPosition);
const clearWatch = vi.mocked(Geolocation.clearWatch);

/** The callback handed to the nth native watch. */
const nativeCallback = (n: number) => watchPosition.mock.calls[n][1];

/** Let a pending watchPosition promise settle. */
const settle = () => vi.advanceTimersByTimeAsync(0);

describe('startGpsWatch', () => {
  const handlers = {onPosition: vi.fn(), onError: vi.fn()};

  beforeEach(() => {
    vi.useFakeTimers();
    vi.resetAllMocks();
    let id = 0;
    watchPosition.mockImplementation(async () => `watch-${++id}`);
    clearWatch.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('asks for ~1 Hz fixes separately from the first-fix deadline', () => {
    const stop = startGpsWatch(handlers);
    const options = watchPosition.mock.calls[0][0];
    expect(options.interval).toBe(1000);
    expect(options.minimumUpdateInterval).toBe(1000);
    // A cold GPS start takes far longer than one update interval.
    expect(options.timeout).toBeGreaterThanOrEqual(10_000);
    stop();
  });

  it('replaces a watch that timed out, and keeps delivering fixes', async () => {
    const stop = startGpsWatch(handlers);
    await settle();

    nativeCallback(0)(null, TIMEOUT);
    expect(handlers.onError).toHaveBeenCalledWith(TIMEOUT);
    expect(watchPosition).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(GPS_WATCH_RESTART_DELAY_MS);
    expect(watchPosition).toHaveBeenCalledTimes(2);
    nativeCallback(1)(POSITION);
    expect(handlers.onPosition).toHaveBeenCalledWith(POSITION);

    stop();
    expect(clearWatch.mock.calls).toEqual([[{id: 'watch-2'}]]);
  });

  it('replaces a watch that timed out before its id was known', async () => {
    let resolveId!: (id: string) => void;
    watchPosition.mockImplementationOnce(
      () => new Promise(resolve => (resolveId = resolve))
    );
    const stop = startGpsWatch(handlers);
    nativeCallback(0)(null, TIMEOUT);
    resolveId('dead-watch');
    await vi.advanceTimersByTimeAsync(GPS_WATCH_RESTART_DELAY_MS);
    expect(watchPosition).toHaveBeenCalledTimes(2);

    stop();
    expect(clearWatch.mock.calls).toEqual([[{id: 'watch-1'}]]);
  });

  it.each([
    ['permission denied', {code: 'OS-PLUG-GLOC-0003'}],
    ['position unavailable', {code: 'OS-PLUG-GLOC-0002'}],
    ['browser timeout', {code: 3}],
  ])('reports %s without restarting', async (_name, error) => {
    const stop = startGpsWatch(handlers);
    await settle();
    nativeCallback(0)(null, error);
    await vi.advanceTimersByTimeAsync(GPS_WATCH_RESTART_DELAY_MS * 5);

    expect(handlers.onError).toHaveBeenCalledWith(error);
    expect(watchPosition).toHaveBeenCalledTimes(1);
    // The original watch is still live, so a later fix gets through.
    nativeCallback(0)(POSITION);
    expect(handlers.onPosition).toHaveBeenCalledTimes(1);
    stop();
  });

  it('does not restart, or call back, after being stopped', async () => {
    const stop = startGpsWatch(handlers);
    await settle();
    nativeCallback(0)(null, TIMEOUT);
    stop();
    await vi.advanceTimersByTimeAsync(GPS_WATCH_RESTART_DELAY_MS * 5);
    nativeCallback(0)(POSITION);

    expect(watchPosition).toHaveBeenCalledTimes(1);
    expect(handlers.onPosition).not.toHaveBeenCalled();
  });

  it('clears a watch whose id arrives after being stopped', async () => {
    const stop = startGpsWatch(handlers);
    stop();
    await settle();
    expect(clearWatch.mock.calls).toEqual([[{id: 'watch-1'}]]);
  });
});
