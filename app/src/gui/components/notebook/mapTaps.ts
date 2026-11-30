// SPDX-License-Identifier: Apache-2.0
/**
 * @file The tap handling the notebook's maps share: reading taps off the map
 * and the guards a popover opened by a tap needs. The OverviewMap (saved
 * record geometry) and the Map Collection plan's record map (planned
 * geometry) both open a popover on a tapped feature and must behave the same
 * under a finger.
 */
import Map from 'ol/Map';

/**
 * Short time which is used for various checks on a map, including guarding the
 * popover button, and for tap detection.
 */
export const SHORT_WAIT_CONSTANT = 400;

/** How far a pointer may travel and still be a tap rather than a pan. */
const TAP_MAX_MOVEMENT_PX = 15;

/**
 * Report quick taps on the map, in map pixels, and return the function that
 * stops listening. Taps are detected on pointerdown/pointerup rather than
 * click because on many Android browsers the map's pan interaction consumes
 * the gesture, so click often does not fire or only fires on long-press. A
 * quick pointerdown→pointerup with little movement is treated as a tap.
 */
export const listenForMapTaps = ({
  map,
  onTap,
}: {
  map: Map;
  onTap: (pixel: number[]) => void;
}): (() => void) => {
  let pointerDown: {pixel: number[]; time: number; id: number} | null = null;

  const handlePointerDown = (evt: PointerEvent) => {
    pointerDown = {
      pixel: map.getEventPixel(evt).slice(),
      time: Date.now(),
      id: evt.pointerId,
    };
  };

  const handlePointerUp = (evt: PointerEvent) => {
    const upPixel = map.getEventPixel(evt);
    if (!pointerDown || pointerDown.id !== evt.pointerId) return;
    const dt = Date.now() - pointerDown.time;
    const dx = Math.abs(upPixel[0] - pointerDown.pixel[0]);
    const dy = Math.abs(upPixel[1] - pointerDown.pixel[1]);
    const withinTime = dt <= SHORT_WAIT_CONSTANT;
    const withinMove = dx <= TAP_MAX_MOVEMENT_PX && dy <= TAP_MAX_MOVEMENT_PX;
    pointerDown = null;
    if (withinTime && withinMove) onTap(upPixel);
  };

  const mapEl = map.getTargetElement();
  mapEl.addEventListener('pointerdown', handlePointerDown);
  mapEl.addEventListener('pointerup', handlePointerUp);
  return () => {
    mapEl.removeEventListener('pointerdown', handlePointerDown);
    mapEl.removeEventListener('pointerup', handlePointerUp);
  };
};

/**
 * Where to anchor a popover for a map pixel, in viewport coordinates. Anchored
 * to the tap rather than to the map container, whose rect can be wrong before
 * layout has settled and so places the first popover badly.
 */
export const popoverAnchorForPixel = ({
  map,
  pixel,
}: {
  map: Map;
  pixel: number[];
}): {left: number; top: number} => {
  const rect = map.getTargetElement().getBoundingClientRect();
  return {left: rect.left + pixel[0], top: rect.top + pixel[1]};
};

/**
 * Whether a popover close should be ignored: on touch the same tap that opens
 * a popover is often reported as a backdrop click on it too, which would close
 * it immediately.
 */
export const isOpeningTapBackdropClick = ({
  reason,
  openedAt,
}: {
  reason: 'backdropClick' | 'escapeKeyDown';
  openedAt: number;
}): boolean =>
  reason === 'backdropClick' && Date.now() - openedAt < SHORT_WAIT_CONSTANT;
