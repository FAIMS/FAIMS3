// SPDX-License-Identifier: Apache-2.0
import {useLayoutEffect, useState} from 'react';

/**
 * Height in pixels of the app's fixed header, including any notch padding, or 0
 * if there isn't one. Anything that sticks to the top of the page needs this to
 * sit below the header rather than behind it.
 *
 * The 'app-bar' ID is set in app/src/gui/layout/appBar.tsx.
 */
export const useAppBarHeight = (): number => {
  const [height, setHeight] = useState(0);

  useLayoutEffect(() => {
    const appBar = document.getElementById('app-bar');
    if (!appBar) return;
    const measure = () => setHeight(appBar.offsetHeight);
    measure();
    // Not available in jsdom
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(appBar);
    return () => observer.disconnect();
  }, []);

  return height;
};
