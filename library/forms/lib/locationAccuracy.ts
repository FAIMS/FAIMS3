// SPDX-License-Identifier: Apache-2.0
import {Capacitor} from '@capacitor/core';

/**
 * The accuracy to ask for when getting a single location.
 *
 * iOS has one accuracy setting for the whole app, and the latest request wins.
 * A low accuracy request there would also lower the accuracy of a GPS track
 * that is recording, so always ask for high.
 */
export function singleFixAccuracy(wantsHighAccuracy: boolean): boolean {
  return wantsHighAccuracy || Capacitor.getPlatform() === 'ios';
}
