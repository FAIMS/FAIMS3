// SPDX-License-Identifier: Apache-2.0

/*
 * Description:
 *   Continuous GPS watch for the live map cursor.
 *
 *   Wraps `Geolocation.watchPosition` because a watch can end by itself on
 *   iOS and Android. If no fix arrives within `timeout`, the plugin reports
 *   the timeout and drops the watch; it never calls back again. On iOS the
 *   timer is shared, so a timed-out `getCurrentPosition` elsewhere in the app
 *   ends the watch as well. Someone opening a map indoors would then have no
 *   live location even after walking outside.
 */

import {Geolocation, Position} from '@capacitor/geolocation';
import {logWarn} from '../../logging';

/** Native plugin code for "no fix within `timeout`" (iOS and Android). */
export const GPS_WATCH_TIMEOUT_CODE = 'OS-PLUG-GLOC-0010';

/** How long to wait for a first fix before the plugin gives up. */
const GPS_FIRST_FIX_TIMEOUT_MS = 30_000;

/** Target time between fixes. Android only; iOS and web choose their own. */
const GPS_UPDATE_INTERVAL_MS = 1000;

/** Pause before replacing a dropped watch, so a failing one cannot spin. */
export const GPS_WATCH_RESTART_DELAY_MS = 1000;

export interface GpsWatchHandlers {
  onPosition: (position: Position) => void;
  onError: (error: {code?: unknown; message?: string}) => void;
}

/**
 * Watch the device position until the returned function is called, replacing
 * the native watch whenever a timeout ends it.
 *
 * Web timeouts use a numeric code and leave the browser's watch running, so
 * they are only reported. So are permission and settings errors, which would
 * fail again straight away.
 *
 * @returns Stops the watch. Safe to call before the watch has started.
 */
export function startGpsWatch({
  onPosition,
  onError,
}: GpsWatchHandlers): () => void {
  let stopped = false;
  let watchId: string | null = null;
  let restartTimer: ReturnType<typeof setTimeout> | null = null;

  const clear = (id: string) => {
    Geolocation.clearWatch({id}).catch(error =>
      logWarn('Failed to clear GPS watch:', error)
    );
  };

  const start = () => {
    // Set if this watch times out before its id is known.
    let ended = false;

    Geolocation.watchPosition(
      {
        enableHighAccuracy: true,
        timeout: GPS_FIRST_FIX_TIMEOUT_MS,
        maximumAge: 0,
        // Without `interval` Android uses `timeout` as the interval. The
        // default `minimumUpdateInterval` is 5 s, which makes the marker lag.
        interval: GPS_UPDATE_INTERVAL_MS,
        minimumUpdateInterval: GPS_UPDATE_INTERVAL_MS,
      },
      (position, error) => {
        if (stopped || ended) {
          return;
        }
        if (error) {
          onError(error);
          if (error.code === GPS_WATCH_TIMEOUT_CODE) {
            // The plugin has already dropped this watch; nothing to clear.
            ended = true;
            watchId = null;
            restartTimer = setTimeout(start, GPS_WATCH_RESTART_DELAY_MS);
          }
          return;
        }
        if (position) {
          onPosition(position);
        }
      }
    )
      .then(id => {
        if (stopped) {
          clear(id);
        } else if (!ended) {
          watchId = id;
        }
      })
      .catch(error => logWarn('Failed to start GPS watch:', error));
  };

  start();

  return () => {
    stopped = true;
    if (restartTimer !== null) {
      clearTimeout(restartTimer);
      restartTimer = null;
    }
    if (watchId !== null) {
      clear(watchId);
      watchId = null;
    }
  };
}
