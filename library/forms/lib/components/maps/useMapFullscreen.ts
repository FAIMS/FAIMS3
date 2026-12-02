// SPDX-License-Identifier: Apache-2.0

import {useCallback, useEffect, useState} from 'react';

/**
 * Lightbox-style fullscreen for an already-mounted map.
 *
 * Expands the existing container rather than remounting the OpenLayers map,
 * so layers, view, and GPS state stay put. Escape and a body scroll lock
 * apply only while fullscreen is active.
 *
 * @param enabled Whether fullscreen is available.
 * @param canChangeFullscreen Optional guard that prevents fullscreen
 * transitions while a host overlay is active or closing.
 */
export function useMapFullscreen(
  enabled: boolean,
  canChangeFullscreen?: () => boolean
) {
  const [isFullscreen, setIsFullscreen] = useState(false);

  useEffect(() => {
    if (!enabled) {
      setIsFullscreen(false);
    }
  }, [enabled]);

  // Keep the body scroll lock independent of changes to the fullscreen guard.
  useEffect(() => {
    if (!enabled || !isFullscreen) {
      return;
    }

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [enabled, isFullscreen]);

  useEffect(() => {
    if (!enabled || !isFullscreen) {
      return;
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && canChangeFullscreen?.() !== false) {
        event.preventDefault();
        setIsFullscreen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);

    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [enabled, isFullscreen, canChangeFullscreen]);

  /** Toggle fullscreen when the host allows the transition. */
  const toggleFullscreen = useCallback(() => {
    if (!enabled || canChangeFullscreen?.() === false) {
      return;
    }
    setIsFullscreen(open => !open);
  }, [enabled, canChangeFullscreen]);

  return {isFullscreen, toggleFullscreen};
}
