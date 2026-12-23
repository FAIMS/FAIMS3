// SPDX-License-Identifier: Apache-2.0
import {Geolocation, Position} from '@capacitor/geolocation';

/** What one track needs from a location fix. */
export interface LocationRequest {
  enableHighAccuracy: boolean;
  /** How long to wait for a new fix (milliseconds). */
  timeout: number;
  /** Oldest fix worth reusing (milliseconds). 0 always takes a new one. */
  maxAgeMs: number;
}

interface PendingFix {
  highAccuracy: boolean;
  startedAt: number;
  promise: Promise<Position>;
}

interface LastFix {
  highAccuracy: boolean;
  /** When it was asked for, so a slow fix does not count as newer than it is */
  requestedAt: number;
  position: Position;
}

/**
 * Location fixes shared by every GPS track that is recording.
 *
 * Tracks can overlap, such as a whole survey and one fence line within it. Each
 * keeps its own timer, filter and samples, but asks here for its fixes, so
 * overlapping tracks share requests to the device and get identical points.
 * Nothing runs between requests, so there is nothing to stop when tracks end.
 */
export class LocationSource {
  private pending: PendingFix | null = null;
  private last: LastFix | null = null;

  async getPosition({
    enableHighAccuracy,
    timeout,
    maxAgeMs,
  }: LocationRequest): Promise<Position> {
    const now = Date.now();
    const isAccurateEnough = (fix: {highAccuracy: boolean}) =>
      fix.highAccuracy || !enableHighAccuracy;

    if (this.last && isAccurateEnough(this.last)) {
      const age = now - this.last.requestedAt;
      // Age is negative if the device clock has been put back
      if (age >= 0 && age < maxAgeMs) return this.last.position;
    }

    // Don't join a request that should have timed out by now
    if (
      this.pending &&
      isAccurateEnough(this.pending) &&
      now - this.pending.startedAt < timeout
    ) {
      return this.pending.promise;
    }

    const request: PendingFix = {
      highAccuracy: enableHighAccuracy,
      startedAt: now,
      promise: Geolocation.getCurrentPosition({
        enableHighAccuracy,
        timeout,
        maximumAge: 0,
      }),
    };
    this.pending = request;
    try {
      const position = await request.promise;
      this.last = {
        highAccuracy: enableHighAccuracy,
        requestedAt: request.startedAt,
        position,
      };
      return position;
    } finally {
      if (this.pending === request) this.pending = null;
    }
  }

  /** Forgets the last fix and any request under way. */
  reset(): void {
    this.pending = null;
    this.last = null;
  }
}

/** The app's one location source: the device only has one GPS. */
export const locationSource = new LocationSource();
