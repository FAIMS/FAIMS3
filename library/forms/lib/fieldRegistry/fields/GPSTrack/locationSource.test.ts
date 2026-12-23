// SPDX-License-Identifier: Apache-2.0
import type {Position} from '@capacitor/geolocation';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {
  CONTINUOUS_BELOW_MS,
  DEADLINE_GRACE_MS,
  isPermissionDeniedError,
  LocationSource,
  RETRY_MS,
  SILENCE_MS,
  type LocationSubscriber,
} from './locationSource';

const {geolocation, getPlatform} = vi.hoisted(() => ({
  geolocation: {
    getCurrentPosition: vi.fn(),
    watchPosition: vi.fn(),
    clearWatch: vi.fn(),
    checkPermissions: vi.fn(),
  },
  getPlatform: vi.fn(),
}));

vi.mock('@capacitor/geolocation', () => ({Geolocation: geolocation}));
vi.mock('@capacitor/core', () => ({Capacitor: {getPlatform}}));

const SLOW_MS = 60_000;
const TIMEOUT_MS = 10_000;

/** A fix taken `ageMs` ago. */
const makeFix = (ageMs = 0) =>
  ({
    timestamp: Date.now() - ageMs,
    coords: {longitude: 151.2, latitude: -33.86, accuracy: 4},
  }) as Position;

/** Moves time on, in seconds. */
const wait = (seconds: number) =>
  vi.advanceTimersByTimeAsync(Math.round(seconds * 1000));

describe('LocationSource', () => {
  let source: LocationSource;
  let watches: {
    id: string;
    options: Record<string, unknown>;
    callback: (position: Position | null, err?: unknown) => void;
  }[];
  let requests: {
    options: Record<string, unknown>;
    resolve: (position: Position) => void;
    reject: (error: unknown) => void;
  }[];
  let startedAt: number;

  beforeEach(() => {
    vi.useFakeTimers();
    startedAt = Date.now();
    source = new LocationSource();
    watches = [];
    requests = [];
    getPlatform.mockReset().mockReturnValue('web');
    geolocation.watchPosition
      .mockReset()
      .mockImplementation(async (options, callback) => {
        const id = `watch-${watches.length}`;
        watches.push({id, options, callback});
        return id;
      });
    geolocation.clearWatch.mockReset().mockResolvedValue(undefined);
    geolocation.checkPermissions.mockReset();
    geolocation.getCurrentPosition.mockReset().mockImplementation(
      options =>
        new Promise((resolve, reject) => {
          requests.push({options, resolve, reject});
        })
    );
  });

  afterEach(() => {
    source.reset();
    vi.useRealTimers();
  });

  /** Adds a track that notes its fixes, as seconds since the test began. */
  const addTrack = (
    intervalMs: number,
    options: Partial<LocationSubscriber> = {}
  ) => {
    const seconds: number[] = [];
    const fixes: Position[] = [];
    const onProblem = vi.fn();
    const stop = source.subscribe({
      intervalMs,
      enableHighAccuracy: true,
      timeoutMs: TIMEOUT_MS,
      onFix: position => {
        fixes.push(position);
        seconds.push((Date.now() - startedAt) / 1000);
      },
      onProblem,
      ...options,
    });
    return {seconds, fixes, onProblem, stop};
  };

  const lastWatch = () => watches[watches.length - 1];
  const giveFix = (fix = makeFix()) => lastWatch().callback(fix);
  /** Gives the current watch a fix every `everySeconds`. */
  const stream = async (count: number, everySeconds: number) => {
    for (let i = 0; i < count; i++) {
      await wait(everySeconds);
      giveFix();
    }
  };
  const clearedIds = () => geolocation.clearWatch.mock.calls.map(c => c[0].id);

  describe('running continuously', () => {
    it('shares one watch between tracks, each at its own rate', async () => {
      const fast = addTrack(2000);
      await wait(0);
      giveFix();
      await stream(1, 1);
      const slow = addTrack(SLOW_MS);
      await stream(61, 1);

      expect(watches).toHaveLength(1);
      expect(requests).toHaveLength(0);
      expect(fast.seconds.slice(0, 4)).toEqual([0, 2, 4, 6]);
      expect(slow.seconds).toEqual([2, 62]);
      // The same fix, so overlapping tracks have identical points
      expect(fast.fixes).toContain(slow.fixes[1]);

      fast.stop();
      slow.stop();
      expect(clearedIds()).toEqual(['watch-0']);
    });

    it('takes every fix when they come at about the sample rate', async () => {
      const track = addTrack(5000);
      await wait(0);
      giveFix();
      for (const gap of [4.8, 5.2, 4.7, 5.3, 4.9, 5.1, 5]) await stream(1, gap);
      expect(track.fixes).toHaveLength(8);
    });

    it('does not drift when fixes do not line up with the sample rate', async () => {
      const track = addTrack(5000);
      await wait(0);
      giveFix();
      // 100 seconds, which has 20 samples after the first
      await stream(50, 2);
      expect(track.fixes).toHaveLength(21);
    });

    it('starts a track from a new fix, never one already given', async () => {
      addTrack(2000);
      await wait(0);
      const fix = makeFix();
      giveFix(fix);
      const late = addTrack(2000);
      await wait(0.5);
      giveFix(fix);
      expect(late.fixes).toHaveLength(0);
      giveFix();
      expect(late.seconds).toEqual([0.5]);
    });

    it('ignores an old fix that iOS kept, but trusts Android satellite time', async () => {
      getPlatform.mockReturnValue('ios');
      const track = addTrack(2000);
      await wait(0);
      giveFix(makeFix(60_000));
      expect(track.fixes).toHaveLength(0);
      giveFix(makeFix(500));
      expect(track.fixes).toHaveLength(1);

      getPlatform.mockReturnValue('android');
      await wait(2);
      giveFix(makeFix(60_000));
      expect(track.fixes).toHaveLength(2);
    });

    it('sets the Android update rate, and restarts only when the needs change', async () => {
      getPlatform.mockReturnValue('android');
      addTrack(10_000, {enableHighAccuracy: false});
      await wait(0);
      expect(lastWatch().options).toMatchObject({
        enableHighAccuracy: false,
        timeout: 10_000,
        minimumUpdateInterval: 5000,
      });

      const fast = addTrack(2000);
      await wait(0);
      expect(lastWatch().options).toMatchObject({
        enableHighAccuracy: true,
        timeout: 2000,
      });
      addTrack(5000).stop();
      await wait(0);
      expect(watches).toHaveLength(2);

      fast.stop();
      await wait(0);
      expect(lastWatch().options).toMatchObject({
        enableHighAccuracy: false,
        timeout: 10_000,
      });
      expect(clearedIds()).toEqual(['watch-0', 'watch-1']);
    });

    it('keeps the watch when only the rate changes, where the device sets the rate', async () => {
      addTrack(10_000);
      addTrack(2000).stop();
      await wait(0);
      expect(watches).toHaveLength(1);
    });

    it('clears a watch that was stopped before its ID came', async () => {
      let giveId!: (id: string) => void;
      geolocation.watchPosition.mockImplementation((options, callback) => {
        watches.push({id: 'late', options, callback});
        return new Promise(resolve => {
          giveId = resolve;
        });
      });
      const track = addTrack(2000);
      track.stop();
      expect(clearedIds()).toEqual([]);
      giveId('late');
      await wait(0);
      expect(clearedIds()).toEqual(['late']);
      giveFix();
      expect(track.fixes).toHaveLength(0);
    });
  });

  describe('single requests', () => {
    it('is used only when every track is slow, and shared between them', async () => {
      const first = addTrack(CONTINUOUS_BELOW_MS);
      const second = addTrack(CONTINUOUS_BELOW_MS);
      await wait(0);
      requests[0].resolve(makeFix());
      await wait(5);
      const third = addTrack(CONTINUOUS_BELOW_MS);
      await wait(0);
      expect(requests).toHaveLength(2);
      requests[1].resolve(makeFix());
      await wait(10);
      requests[2].resolve(makeFix());
      await wait(5);

      expect(watches).toHaveLength(0);
      expect(first.seconds).toEqual([0, 15]);
      expect(second.fixes).toEqual(first.fixes);
      // Due at 20 seconds, but the fix at 15 is near enough
      expect(third.seconds).toEqual([5, 15]);
      expect(requests).toHaveLength(3);
    });

    it('asks again for a track that needs better accuracy', async () => {
      const coarse = addTrack(SLOW_MS, {enableHighAccuracy: false});
      const precise = addTrack(SLOW_MS);
      expect(requests.map(r => r.options.enableHighAccuracy)).toEqual([
        false,
        true,
      ]);
      requests[0].resolve(makeFix());
      await wait(1);
      expect(precise.fixes).toHaveLength(0);
      requests[1].resolve(makeFix());
      await wait(0);
      expect(precise.fixes).toHaveLength(1);
      expect(coarse.fixes).toEqual(precise.fixes);
    });

    it('gives up on a request that never comes back', async () => {
      const track = addTrack(SLOW_MS);
      await vi.advanceTimersByTimeAsync(TIMEOUT_MS + DEADLINE_GRACE_MS);
      expect(track.onProblem).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(RETRY_MS);
      expect(requests).toHaveLength(2);

      // The first one is no longer wanted
      requests[0].resolve(makeFix());
      await wait(0);
      expect(track.fixes).toHaveLength(0);
      requests[1].resolve(makeFix(1));
      await wait(0);
      expect(track.fixes).toHaveLength(1);
    });

    it('resets iOS after a failure, as it would answer nothing more', async () => {
      getPlatform.mockReturnValue('ios');
      addTrack(SLOW_MS);
      requests[0].reject(new Error('unavailable'));
      await wait(0);
      expect(geolocation.clearWatch).toHaveBeenCalledTimes(1);
    });

    it('switches to a watch for a fast track, and back again', async () => {
      const slow = addTrack(SLOW_MS);
      const fast = addTrack(2000);
      await wait(0);
      expect(watches).toHaveLength(1);

      // The request under way is dropped, and the watch serves both
      requests[0].resolve(makeFix());
      await wait(0);
      expect(slow.fixes).toHaveLength(0);
      giveFix();
      expect(slow.fixes).toHaveLength(1);
      await stream(5, 2);

      fast.stop();
      expect(clearedIds()).toEqual(['watch-0']);
      expect(requests).toHaveLength(1);
      // Still due a minute after its last sample
      await wait(49);
      expect(requests).toHaveLength(1);
      await wait(1);
      expect(requests).toHaveLength(2);
      expect(watches).toHaveLength(1);
    });
  });

  describe('recovering', () => {
    it('restarts a silent watch, less often each time', async () => {
      const track = addTrack(2000);
      const starts: number[] = [];
      geolocation.watchPosition.mockImplementation(async () => {
        starts.push((Date.now() - startedAt) / 1000);
        return 'silent';
      });
      await wait(600);
      const gaps = starts.map((s, i) => s - (starts[i - 1] ?? 0));
      expect(gaps.slice(0, 3)).toEqual([22, 44, 68]);
      expect(Math.max(...gaps)).toBeLessThanOrEqual(90);
      expect(track.onProblem).toHaveBeenCalled();
      // One start for each stop
      expect(geolocation.clearWatch).toHaveBeenCalledTimes(starts.length);
    });

    it('first restarts a watch that was working without telling the user', async () => {
      const track = addTrack(2000);
      await wait(0);
      giveFix();
      await vi.advanceTimersByTimeAsync(SILENCE_MS);
      expect(watches).toHaveLength(2);
      expect(track.onProblem).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(SILENCE_MS);
      expect(track.onProblem).toHaveBeenCalledTimes(1);
    });

    it('replaces a watch after an error, and carries on', async () => {
      const track = addTrack(2000);
      const slow = addTrack(SLOW_MS);
      await wait(0);
      giveFix();
      await wait(2);
      lastWatch().callback(null, {message: 'unavailable'});
      expect(track.onProblem).toHaveBeenCalledTimes(1);
      // Not waiting for a fix, so nothing is wrong for it
      expect(slow.onProblem).not.toHaveBeenCalled();
      expect(clearedIds()).toEqual(['watch-0']);

      await vi.advanceTimersByTimeAsync(RETRY_MS);
      expect(watches).toHaveLength(2);
      giveFix();
      expect(track.fixes).toHaveLength(2);
    });

    it('retries when a watch cannot be started', async () => {
      geolocation.watchPosition.mockRejectedValueOnce(new Error('no'));
      const track = addTrack(2000);
      await wait(0);
      expect(track.onProblem).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(RETRY_MS);
      expect(watches).toHaveLength(1);
    });

    it('tells every track when permission is refused', async () => {
      const fast = addTrack(2000);
      const slow = addTrack(SLOW_MS);
      await wait(0);
      giveFix();
      const refusal = {message: 'Location permission request was denied.'};
      expect(isPermissionDeniedError(refusal)).toBe(true);
      lastWatch().callback(null, refusal);
      expect(fast.onProblem).toHaveBeenCalledWith(refusal);
      expect(slow.onProblem).toHaveBeenCalledWith(refusal);
    });

    it('does not ask again while Android waits for permission', async () => {
      getPlatform.mockReturnValue('android');
      geolocation.checkPermissions.mockResolvedValue({
        location: 'prompt',
        coarseLocation: 'prompt',
      });
      const track = addTrack(2000);
      await wait(120);
      expect(watches).toHaveLength(1);
      expect(track.onProblem).not.toHaveBeenCalled();
      giveFix();
      expect(track.fixes).toHaveLength(1);
    });

    it('carries on if the clock is put back', async () => {
      const track = addTrack(5000);
      await wait(0);
      giveFix();
      vi.setSystemTime(startedAt - 3_600_000);
      giveFix();
      await stream(1, 5);
      expect(track.fixes).toHaveLength(3);
    });
  });

  describe('returning to the app', () => {
    it('restarts a watch once, however many times it is told', async () => {
      const track = addTrack(10_000);
      await wait(0);
      giveFix();
      await wait(3);
      source.appHidden();
      source.appHidden();
      source.appVisible();
      source.appVisible();
      await wait(0.1);
      // The device's own events, arriving late
      source.appHidden();
      source.appVisible();
      await wait(0);
      expect(watches).toHaveLength(2);
      expect(clearedIds()).toEqual(['watch-0']);

      // Samples at once, and times the next from there
      await wait(0.9);
      giveFix();
      await stream(10, 1);
      expect(track.seconds).toEqual([0, 4, 14]);
    });

    it('does nothing if the app was never hidden', async () => {
      addTrack(2000);
      await wait(5);
      source.appVisible();
      await wait(0);
      expect(watches).toHaveLength(1);
    });

    it('replaces a request left hanging', async () => {
      const track = addTrack(SLOW_MS);
      source.appHidden();
      // The app is suspended: time passes but timers do not run
      vi.setSystemTime(startedAt + 5000);
      source.appVisible();
      expect(requests).toHaveLength(2);
      requests[1].resolve(makeFix());
      await wait(0);
      expect(track.fixes).toHaveLength(1);
    });

    it('stays off when no track is recording', async () => {
      addTrack(2000).stop();
      source.appHidden();
      await wait(5);
      source.appVisible();
      await wait(60);
      expect(watches).toHaveLength(1);
      expect(vi.getTimerCount()).toBe(0);
    });
  });
});
