// SPDX-License-Identifier: Apache-2.0
import {Capacitor} from '@capacitor/core';
import {Geolocation, Position, PositionOptions} from '@capacitor/geolocation';

/**
 * If any track samples more often than this, location runs continuously.
 * Starting and stopping it for each sample is unreliable at faster rates.
 */
export const CONTINUOUS_BELOW_MS = 15_000;

/** How long a watch can go without a fix before it is restarted. */
export const SILENCE_MS = 20_000;
/** Longest wait for a watch's first fix. Doubles up to this on each failure. */
const MAX_SILENCE_MS = 60_000;

/** Wait before trying again after an error. Doubles on each failure. */
export const RETRY_MS = 2_000;
const MAX_RETRY_MS = 30_000;

/** Lets the device report its own timeout before we give up on a request. */
export const DEADLINE_GRACE_MS = 2_000;

/** iOS can start by giving its last known fix. Older than this is not new. */
const MAX_FIX_AGE_MS = 3_000;

/** Most that a fix from a watch can be early for a track and still count. */
const MAX_EARLY_MS = 500;

/** Returning to the app does not restart location that only just started. */
const JUST_STARTED_MS = 2_000;

/** What one track needs, and where its fixes go. */
export interface LocationSubscriber {
  /** Time between samples (milliseconds). */
  intervalMs: number;
  enableHighAccuracy: boolean;
  /** How long to wait for a single fix, when not running continuously. */
  timeoutMs: number;
  /** Called with each fix that this track should sample. */
  onFix: (position: Position) => void;
  /** Called when a fix is due but cannot be had. Location keeps being tried. */
  onProblem: (error: unknown) => void;
}

interface Track extends LocationSubscriber {
  /** When the next sample is wanted */
  dueAt: number;
  /** Has just started or resumed, so its first fix sets the sample timing */
  isStarting: boolean;
}

interface Watch {
  /** Null until the device gives it */
  id: string | null;
  options: PositionOptions;
  startedAt: number;
  /** When to restart it if there is no fix */
  deadline: number;
  hasFix: boolean;
}

interface SingleRequest {
  highAccuracy: boolean;
  startedAt: number;
  /** When to give up on it. iOS can hold a request forever. */
  deadline: number;
}

interface Needs {
  intervalMs: number;
  highAccuracy: boolean;
  timeoutMs: number;
}

/**
 * Whether location access was refused. Also checks the message, because native
 * errors do not always have the browser's code.
 */
export function isPermissionDeniedError(err: unknown): boolean {
  if (!err) return false;
  const {code, message} = err as {code?: unknown; message?: unknown};
  if (code === 1) return true;
  const msg = String(message ?? err).toLowerCase();
  return (
    msg.includes('permission') ||
    msg.includes('denied') ||
    msg.includes('not authorized')
  );
}

function watchOptions({highAccuracy, intervalMs}: Needs): PositionOptions {
  // On Android a watch's `timeout` is its update interval. Elsewhere the device
  // sets the rate, so changing the interval there must not cause a restart. A
  // browser does use it as a timeout: it is long so that we time out first.
  const isAndroid = Capacitor.getPlatform() === 'android';
  return {
    enableHighAccuracy: highAccuracy,
    maximumAge: 0,
    timeout: isAndroid ? intervalMs : MAX_SILENCE_MS,
    // Android drops fixes sooner than this. Half the interval, because dropping
    // one that is slightly early would double the time between samples.
    minimumUpdateInterval: Math.round(intervalMs / 2),
  };
}

/** How long a watch can be quiet. Allows for a missed fix at slower rates. */
function silenceMs({intervalMs}: Needs): number {
  return Math.max(SILENCE_MS, intervalMs * 2);
}

/**
 * Whether this is an old fix that iOS had kept. Other platforms respect
 * `maximumAge`. Android must not be checked, as its fixes can have satellite
 * time, which won't match a device whose clock is wrong.
 */
function isKeptFix(position: Position, now: number): boolean {
  return (
    Capacitor.getPlatform() === 'ios' &&
    now - position.timestamp > MAX_FIX_AGE_MS
  );
}

/**
 * Whether Android is still asking the user for permission. Asking again while
 * it does counts as a refusal.
 */
async function isPermissionPromptOpen(): Promise<boolean> {
  if (Capacitor.getPlatform() !== 'android') return false;
  try {
    const {coarseLocation} = await Geolocation.checkPermissions();
    return coarseLocation.startsWith('prompt');
  } catch {
    // Location is turned off, so nothing is being asked
    return false;
  }
}

/**
 * Location fixes shared by every GPS track that is recording.
 *
 * Tracks can overlap, such as a whole survey and one fence line within it. Each
 * keeps its own filter and samples, but gets its fixes from here, so there is
 * only one user of the GPS and overlapping tracks get identical points.
 *
 * While any track samples often, one watch runs and every track samples from
 * it. When all are slow, single requests are made as samples fall due.
 *
 * Timers can be frozen while the app is suspended, so each one only leads to a
 * check of what is due by the clock.
 */
export class LocationSource {
  private readonly tracks = new Set<Track>();
  // At most one of these is set
  private watch: Watch | null = null;
  private request: SingleRequest | null = null;

  private timer: ReturnType<typeof setTimeout> | undefined;
  /** Failures since the last fix */
  private failures = 0;
  private retryAt = 0;
  private lastFixTimestamp: number | null = null;
  private lastClock = 0;
  private wasHidden = false;

  /**
   * Starts giving fixes to a track, beginning with a new one. The callbacks are
   * never called before this returns, or after the returned function is called.
   */
  subscribe(subscriber: LocationSubscriber): () => void {
    const track = {...subscriber, dueAt: this.readClock(), isStarting: true};
    this.tracks.add(track);
    // The user is waiting, so don't hold back because of earlier failures
    this.retryAt = 0;
    this.update();
    return () => {
      if (this.tracks.delete(track)) this.update();
    };
  }

  /** Call when the app goes out of sight. Repeated calls do no harm. */
  appHidden(): void {
    this.wasHidden = true;
  }

  /**
   * Call when the app is back in sight. Location may have silently stopped, so
   * starts it again. The browser and the device both report this, for each
   * track, so only the first call after `appHidden` counts.
   *
   * Closing Android's permission prompt also reports this, without the app
   * having been hidden. Restarting then could bring up the prompt again.
   */
  appVisible(): void {
    if (!this.wasHidden) return;
    this.wasHidden = false;
    this.failures = 0;

    const now = this.readClock();
    const current = this.watch ?? this.request;
    if (current && now - current.startedAt < JUST_STARTED_MS) return;
    this.stopWatch();
    this.request = null;
    this.retryAt = 0;
    this.restartTiming(now);
    this.update();
  }

  /** Forgets every track and fix. */
  reset(): void {
    this.tracks.clear();
    this.update();
    this.lastFixTimestamp = null;
    this.wasHidden = false;
  }

  /** Makes location run as the current tracks need, and sets the next check. */
  private update(): void {
    clearTimeout(this.timer);
    if (this.tracks.size === 0) {
      this.stopWatch();
      this.request = null;
      this.failures = 0;
      return;
    }
    const now = this.readClock();
    const needs = this.getNeeds();
    const nextCheck =
      needs.intervalMs < CONTINUOUS_BELOW_MS
        ? this.runWatch(needs, now)
        : this.runSingleRequests(needs, now);
    this.timer = setTimeout(
      () => void this.check(),
      Math.max(0, nextCheck - now)
    );
  }

  /** The fastest rate and highest accuracy that any track wants. */
  private getNeeds(): Needs {
    const tracks = [...this.tracks];
    return {
      intervalMs: Math.min(...tracks.map(t => t.intervalMs)),
      highAccuracy: tracks.some(t => t.enableHighAccuracy),
      timeoutMs: Math.max(...tracks.map(t => t.timeoutMs)),
    };
  }

  /** Keeps one watch running. Returns when to check on it. */
  private runWatch(needs: Needs, now: number): number {
    this.request = null;
    const options = watchOptions(needs);
    if (
      this.watch &&
      (this.watch.options.enableHighAccuracy !== options.enableHighAccuracy ||
        this.watch.options.timeout !== options.timeout)
    ) {
      this.stopWatch();
    }
    if (!this.watch) {
      if (now < this.retryAt) return this.retryAt;
      this.watch = {
        id: null,
        options,
        startedAt: now,
        deadline:
          now + Math.min(silenceMs(needs) * 2 ** this.failures, MAX_SILENCE_MS),
        hasFix: false,
      };
      void this.startWatch(this.watch);
    }
    return this.watch.deadline;
  }

  private async startWatch(watch: Watch): Promise<void> {
    try {
      watch.id = await Geolocation.watchPosition(
        watch.options,
        (position, err) => {
          if (this.watch !== watch) return;
          if (position) {
            this.takeWatchFix(watch, position);
          } else if (err) {
            // After an error iOS sends nothing more to this watch
            this.fail(err);
          }
        }
      );
      // Stopped before its ID came
      if (this.watch !== watch) this.clearWatch(watch.id);
    } catch (err) {
      if (this.watch === watch) this.fail(err);
    }
  }

  private stopWatch(): void {
    const id = this.watch?.id;
    this.watch = null;
    // Without an ID yet, `startWatch` clears it once it has one
    if (id) this.clearWatch(id);
  }

  private clearWatch(id: string): void {
    // Fails if the device has already dropped the watch, which is fine
    Geolocation.clearWatch({id}).catch(() => undefined);
  }

  private takeWatchFix(watch: Watch, position: Position): void {
    const now = this.readClock();
    if (!this.isNewFix(position, now)) return;
    watch.hasFix = true;
    watch.deadline = now + silenceMs(this.getNeeds());
    this.giveFix(position, now, ({intervalMs}) =>
      Math.min(intervalMs / 4, MAX_EARLY_MS)
    );
    this.update();
  }

  /** Makes a request if a sample is due. Returns when to check again. */
  private runSingleRequests(needs: Needs, now: number): number {
    this.stopWatch();
    if (needs.highAccuracy && this.request?.highAccuracy === false) {
      this.request = null;
    }
    if (!this.request) {
      const dueAt = Math.min(...[...this.tracks].map(t => t.dueAt));
      const requestAt = Math.max(dueAt, this.retryAt);
      if (now < requestAt) return requestAt;
      this.request = {
        highAccuracy: needs.highAccuracy,
        startedAt: now,
        deadline: now + needs.timeoutMs + DEADLINE_GRACE_MS,
      };
      void this.startRequest(this.request, needs.timeoutMs);
    }
    return this.request.deadline;
  }

  private async startRequest(
    request: SingleRequest,
    timeout: number
  ): Promise<void> {
    try {
      const position = await Geolocation.getCurrentPosition({
        enableHighAccuracy: request.highAccuracy,
        timeout,
        maximumAge: 0,
      });
      if (this.request !== request) return;
      const now = this.readClock();
      if (!this.isNewFix(position, now)) {
        this.fail(new Error('The device only gave an old location.'));
        return;
      }
      this.request = null;
      // A track nearly due shares this fix rather than soon asking for another
      this.giveFix(position, now, ({intervalMs}) => intervalMs / 2);
      this.update();
    } catch (err) {
      if (this.request === request) this.fail(err);
    }
  }

  private isNewFix(position: Position, now: number): boolean {
    return (
      position.timestamp !== this.lastFixTimestamp && !isKeptFix(position, now)
    );
  }

  /** Gives a fix to the tracks that are due one, or are within `earlyMs` of it. */
  private giveFix(
    position: Position,
    now: number,
    earlyMs: (track: Track) => number
  ): void {
    this.lastFixTimestamp = position.timestamp;
    this.failures = 0;
    this.retryAt = 0;
    for (const track of this.tracks) {
      if (now < track.dueAt - earlyMs(track)) continue;
      // Counted from when this one was due, so that lateness does not add up
      track.dueAt += track.intervalMs;
      if (track.isStarting || track.dueAt <= now) {
        track.dueAt = now + track.intervalMs;
      }
      track.isStarting = false;
      track.onFix(position);
    }
  }

  /** Gives up on a watch or request that has taken too long. */
  private async check(): Promise<void> {
    const now = this.readClock();
    const current = this.watch ?? this.request;
    if (!current || now < current.deadline) {
      this.update();
      return;
    }
    if (this.watch?.hasFix) {
      // It was working, so try a new one before troubling the user. Browsers
      // can also go quiet when the device is not moving.
      this.stopWatch();
      this.update();
      return;
    }
    // Checked again later if the user is still deciding
    current.deadline = now + SILENCE_MS;
    this.update();
    if (await isPermissionPromptOpen()) return;
    if (current === (this.watch ?? this.request)) {
      this.fail(new Error('No location was received in time.'));
    }
  }

  /** Stops what is running, tells the tracks that are waiting, and retries. */
  private fail(err: unknown): void {
    const wasRequest = this.request !== null;
    this.stopWatch();
    this.request = null;
    if (wasRequest && Capacitor.getPlatform() === 'ios') {
      // After an error iOS answers no more requests until a watch is cleared.
      // It accepts any ID, and leaves other watches such as the map's alone.
      this.clearWatch('none');
    }

    const now = this.readClock();
    const denied = isPermissionDeniedError(err);
    this.retryAt =
      now +
      (denied
        ? MAX_RETRY_MS
        : Math.min(RETRY_MS * 2 ** this.failures, MAX_RETRY_MS));
    this.failures += 1;
    for (const track of this.tracks) {
      // Being refused matters to every track, and will until its next fix
      if (denied) track.dueAt = Math.min(track.dueAt, now);
      if (track.dueAt <= now) track.onProblem(err);
    }
    this.update();
  }

  /** Has every track take the next fix, and time its samples from there. */
  private restartTiming(now: number): void {
    for (const track of this.tracks) {
      track.dueAt = now;
      track.isStarting = true;
    }
  }

  /** The time now. If the clock was put back, resets times now far ahead. */
  private readClock(): number {
    const now = Date.now();
    if (now < this.lastClock - 1000) {
      this.restartTiming(now);
      this.retryAt = 0;
      const current = this.watch ?? this.request;
      if (current) {
        current.startedAt = now;
        current.deadline = now + SILENCE_MS;
      }
    }
    this.lastClock = now;
    return now;
  }
}

/** The app's one location source: the device only has one GPS. */
export const locationSource = new LocationSource();
