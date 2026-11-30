// SPDX-License-Identifier: Apache-2.0
/**
 * @file Tests for the map tap handling the notebook's maps share: the tap
 * detection that stands in for click on touch devices, and the popover guards.
 */
import type Map from 'ol/Map';
import {describe, expect, it, vi} from 'vitest';
import {
  isOpeningTapBackdropClick,
  listenForMapTaps,
  popoverAnchorForPixel,
  SHORT_WAIT_CONSTANT,
} from './mapTaps';

/** A map stubbed down to what these helpers ask of it. */
const stubMap = (element: HTMLElement = document.createElement('div')) => ({
  element,
  map: {
    getTargetElement: () => element,
    // The pixel the pointer event carries, which the test sets per event
    getEventPixel: (evt: Event) =>
      (evt as unknown as {mapPixel: number[]}).mapPixel,
  } as unknown as Map,
});

/** A pointer event as the map element receives it, carrying its map pixel. */
const pointerEvent = (
  type: 'pointerdown' | 'pointerup',
  {pixel, pointerId = 1}: {pixel: number[]; pointerId?: number}
) => Object.assign(new MouseEvent(type), {pointerId, mapPixel: pixel});

describe('listenForMapTaps', () => {
  it('reports a quick tap at the pixel it ended on', () => {
    const {map, element} = stubMap();
    const onTap = vi.fn();
    listenForMapTaps({map, onTap});

    element.dispatchEvent(pointerEvent('pointerdown', {pixel: [10, 20]}));
    element.dispatchEvent(pointerEvent('pointerup', {pixel: [12, 21]}));

    expect(onTap).toHaveBeenCalledWith([12, 21]);
  });

  it('ignores a pan, which moves too far to be a tap', () => {
    const {map, element} = stubMap();
    const onTap = vi.fn();
    listenForMapTaps({map, onTap});

    element.dispatchEvent(pointerEvent('pointerdown', {pixel: [10, 20]}));
    element.dispatchEvent(pointerEvent('pointerup', {pixel: [90, 20]}));

    expect(onTap).not.toHaveBeenCalled();
  });

  it('ignores a slow press, and a second finger the press did not start with', () => {
    const {map, element} = stubMap();
    const onTap = vi.fn();
    const now = vi.spyOn(Date, 'now');
    listenForMapTaps({map, onTap});

    now.mockReturnValue(1000);
    element.dispatchEvent(pointerEvent('pointerdown', {pixel: [10, 20]}));
    now.mockReturnValue(1000 + SHORT_WAIT_CONSTANT + 1);
    element.dispatchEvent(pointerEvent('pointerup', {pixel: [10, 20]}));
    expect(onTap).not.toHaveBeenCalled();
    now.mockRestore();

    element.dispatchEvent(pointerEvent('pointerdown', {pixel: [10, 20]}));
    element.dispatchEvent(
      pointerEvent('pointerup', {pixel: [10, 20], pointerId: 2})
    );
    expect(onTap).not.toHaveBeenCalled();
  });

  it('stops listening once its cleanup runs', () => {
    const {map, element} = stubMap();
    const onTap = vi.fn();
    listenForMapTaps({map, onTap})();

    element.dispatchEvent(pointerEvent('pointerdown', {pixel: [10, 20]}));
    element.dispatchEvent(pointerEvent('pointerup', {pixel: [10, 20]}));

    expect(onTap).not.toHaveBeenCalled();
  });
});

describe('popoverAnchorForPixel', () => {
  it('anchors to the tap, offset by the map in the viewport', () => {
    const element = document.createElement('div');
    element.getBoundingClientRect = () => ({left: 40, top: 100}) as DOMRect;
    const {map} = stubMap(element);

    expect(popoverAnchorForPixel({map, pixel: [10, 20]})).toEqual({
      left: 50,
      top: 120,
    });
  });
});

describe('isOpeningTapBackdropClick', () => {
  it('ignores the backdrop click of the tap that just opened the popover', () => {
    expect(
      isOpeningTapBackdropClick({
        reason: 'backdropClick',
        openedAt: Date.now(),
      })
    ).toBe(true);
  });

  it('closes on a later backdrop click, and always on escape', () => {
    expect(
      isOpeningTapBackdropClick({
        reason: 'backdropClick',
        openedAt: Date.now() - SHORT_WAIT_CONSTANT - 1,
      })
    ).toBe(false);
    expect(
      isOpeningTapBackdropClick({
        reason: 'escapeKeyDown',
        openedAt: Date.now(),
      })
    ).toBe(false);
  });
});
