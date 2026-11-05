// SPDX-License-Identifier: Apache-2.0

const inflight = new Map<string, Promise<unknown>>();

/** Coalesce concurrent calls that share a key onto one promise. */
export function singleFlight<T>(
  key: string,
  run: () => Promise<T>
): Promise<T> {
  const existing = inflight.get(key) as Promise<T> | undefined;
  if (existing) {
    return existing;
  }
  const promise = run().finally(() => {
    if (inflight.get(key) === promise) {
      inflight.delete(key);
    }
  });
  inflight.set(key, promise);
  return promise;
}

export function resetSingleFlight(): void {
  inflight.clear();
}
