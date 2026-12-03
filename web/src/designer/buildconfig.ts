// SPDX-License-Identifier: Apache-2.0

/*
 * Filename: buildconfig.ts
 * Description:
 *   Designer configuration (template protections and plan-authoring flags),
 *   parsed from Vite's `import.meta.env` by `@faims3/build-config`.
 */

import {parseDesignerEnv} from '@faims3/build-config';

const getMergedEnv = () => {
  const runtimeEnv =
    typeof window !== 'undefined' && (window as any).__ENV__
      ? (window as any).__ENV__
      : {};
  return {...import.meta.env, ...runtimeEnv};
};

/**
 * The singleton designer configuration object. Prefer reading values from here.
 */
export const config = parseDesignerEnv(getMergedEnv());

export type DesignerConfig = typeof config;
