// SPDX-License-Identifier: Apache-2.0
import {MapComponent} from '@faims3/forms';
import {render} from '@testing-library/react';
import {expect, it, vi} from 'vitest';
import {MobileOfflineMapRegionSelector} from './MobileOfflineMapRegionSelector';

vi.mock('@faims3/forms', () => ({
  MapComponent: vi.fn(() => null),
}));

it('keeps the selection frame north-up before and after confirmation', () => {
  const config = {
    mapSource: 'osm',
    mapSourceKey: '',
    mapStyle: 'basic' as const,
  };
  const props = {config, onRegionChange: vi.fn()};
  const {rerender} = render(<MobileOfflineMapRegionSelector {...props} />);
  for (const locked of [false, true, false]) {
    rerender(<MobileOfflineMapRegionSelector {...props} locked={locked} />);
    expect(vi.mocked(MapComponent).mock.lastCall?.[0]).toMatchObject({
      enableRotation: false,
      lockNavigation: locked,
    });
  }
});
