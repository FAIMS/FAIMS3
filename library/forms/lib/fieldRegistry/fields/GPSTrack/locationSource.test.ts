// SPDX-License-Identifier: Apache-2.0
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {LocationSource} from './locationSource';

const {getCurrentPosition} = vi.hoisted(() => ({
  getCurrentPosition: vi.fn(),
}));

vi.mock('@capacitor/geolocation', () => ({
  Geolocation: {getCurrentPosition},
}));

const high = {enableHighAccuracy: true, timeout: 10_000, maxAgeMs: 0};
const low = {...high, enableHighAccuracy: false};

describe('LocationSource', () => {
  let source: LocationSource;
  let requests: {
    resolve: (position: unknown) => void;
    reject: (error: Error) => void;
  }[];

  beforeEach(() => {
    vi.useFakeTimers();
    source = new LocationSource();
    requests = [];
    getCurrentPosition.mockReset().mockImplementation(
      () =>
        new Promise((resolve, reject) => {
          requests.push({resolve, reject});
        })
    );
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('shares a request under way, including its failure, then asks again', async () => {
    const both = Promise.allSettled([
      source.getPosition(high),
      source.getPosition(low),
    ]);
    expect(requests).toHaveLength(1);
    requests[0].reject(new Error('no signal'));
    expect((await both).map(r => r.status)).toEqual(['rejected', 'rejected']);

    const next = source.getPosition(high);
    expect(requests).toHaveLength(2);
    requests[1].resolve('fix');
    expect(await next).toBe('fix');
  });

  it('never gives a low accuracy fix to a track that wants high accuracy', async () => {
    const coarse = source.getPosition(low);
    const precise = source.getPosition(high);
    expect(requests).toHaveLength(2);
    requests[1].resolve('precise');
    requests[0].resolve('coarse');
    expect(await precise).toBe('precise');
    expect(await coarse).toBe('coarse');

    void source.getPosition({...high, maxAgeMs: 5000});
    expect(requests).toHaveLength(3);
  });

  it('reuses a fix only while it is recent enough', async () => {
    const first = source.getPosition(high);
    requests[0].resolve('fix');
    await first;

    vi.advanceTimersByTime(1000);
    expect(await source.getPosition({...high, maxAgeMs: 2500})).toBe('fix');
    expect(requests).toHaveLength(1);

    void source.getPosition({...high, maxAgeMs: 1000});
    expect(requests).toHaveLength(2);
  });

  it('ages a slow fix from when it was asked for', async () => {
    const first = source.getPosition(high);
    vi.advanceTimersByTime(3000);
    requests[0].resolve('slow fix');
    await first;

    void source.getPosition({...high, maxAgeMs: 2500});
    expect(requests).toHaveLength(2);
  });

  it('does not wait on a request that never came back', () => {
    void source.getPosition(high);
    vi.advanceTimersByTime(10_000);
    void source.getPosition(high);
    expect(requests).toHaveLength(2);
  });
});
