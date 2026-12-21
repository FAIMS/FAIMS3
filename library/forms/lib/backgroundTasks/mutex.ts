// SPDX-License-Identifier: Apache-2.0

/**
 * Promise-queue mutex that serializes overlapping async operations for a
 * single key (e.g. writes to the same record ID). A rejected predecessor never
 * stalls subsequent callers.
 */
export function createTaskMutex() {
  let queue = Promise.resolve();

  return async function runExclusive<T>(fn: () => Promise<T>): Promise<T> {
    const prev = queue;
    let release!: () => void;
    queue = new Promise<void>(resolve => {
      release = resolve;
    });
    await prev.catch(() => {});
    try {
      return await fn();
    } finally {
      release();
    }
  };
}

/**
 * Bounded concurrency semaphore shared across tasks in the same concurrency
 * group (e.g. parallel PouchDB attachment saves).
 */
export function createTaskSemaphore(max: number) {
  const limit = Math.max(1, Math.floor(max));
  let active = 0;
  const waiters: Array<() => void> = [];

  const acquire = async () => {
    if (active >= limit) {
      await new Promise<void>(resolve => {
        waiters.push(resolve);
      });
    }
    active += 1;
  };

  const release = () => {
    active = Math.max(0, active - 1);
    waiters.shift()?.();
  };

  return async function runLimited<T>(fn: () => Promise<T>): Promise<T> {
    await acquire();
    try {
      return await fn();
    } finally {
      release();
    }
  };
}
