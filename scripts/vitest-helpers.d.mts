// SPDX-License-Identifier: Apache-2.0

export interface VitestTransformPlugin {
  name: string;
  enforce?: 'pre' | 'post';
  transform(
    code: string,
    id: string
  ): {code: string; map: null} | null | undefined;
}

export function vitestMaxWorkers(options?: {
  turboDivisor?: number;
}): number | undefined;

export function muiSubpathPlugin(resolveFromDir: string): VitestTransformPlugin;

export function autoUnmockPlugin(): VitestTransformPlugin;

export function flushDefaultEmotionCache(
  loadEmotion: () => Promise<{CacheProvider?: unknown}>
): Promise<void>;
