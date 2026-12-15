// SPDX-License-Identifier: Apache-2.0
/**
 * Test-only optimization for PouchDB 9's `pouchdb-mapreduce` `evalFunctionInVm`.
 *
 * PouchDB 9 calls `vm.runInNewContext(code)` on every single document during
 * every view index update, creating a fresh V8 `vm.Context` and compiling a
 * fresh `vm.Script` with the document JSON embedded in source text. That
 * dominates in-memory PouchDB test CPU time (~15-20% in API and data-model).
 *
 * This helper wraps `vm.runInNewContext` for PouchDB's exact map/reduce
 * wrapper string: each unique view function is compiled once inside a single
 * sandboxed `vm.Context` and invoked directly with parsed arguments. Any other
 * `vm.runInNewContext` call passes straight through to Node's original method.
 */

const vm = require('node:vm');

const PATCHED = Symbol.for('faims3.pouchdbVmCachePatched');

const START_PREFIX = '(function() {"use strict";var createBuiltInError = ';
const EMIT_MARKER =
  'var __emitteds__ = [];var emit = function (key, value) {__emitteds__.push([key, value]);};var __result__ = (';
const END_SUFFIX = ');return {result: __result__, emitteds: __emitteds__};})()';

/**
 * Find the index of the closing `)` matching the `(` right before `startIdx`.
 */
function findMatchingParen(src, startIdx) {
  let depth = 1;
  let i = startIdx;
  const len = src.length;
  while (i < len) {
    const ch = src.charCodeAt(i);
    if (ch === 39 || ch === 34 || ch === 96) {
      // ' " `
      const quote = ch;
      i++;
      while (i < len) {
        const c = src.charCodeAt(i);
        if (c === 92) {
          i += 2;
          continue;
        }
        if (c === quote) {
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    if (ch === 47 && i + 1 < len) {
      const next = src.charCodeAt(i + 1);
      if (next === 47) {
        // line comment
        i += 2;
        while (i < len && src.charCodeAt(i) !== 10) i++;
        continue;
      }
      if (next === 42) {
        // block comment
        i += 2;
        while (
          i + 1 < len &&
          !(src.charCodeAt(i) === 42 && src.charCodeAt(i + 1) === 47)
        ) {
          i++;
        }
        i += 2;
        continue;
      }
    }
    if (ch === 40) {
      depth++;
    } else if (ch === 41) {
      depth--;
      if (depth === 0) return i;
    }
    i++;
  }
  return -1;
}

function installPouchdbVmCache() {
  if (vm[PATCHED]) return;
  vm[PATCHED] = true;

  const origRunInNewContext = vm.runInNewContext.bind(vm);
  const sharedCtx = vm.createContext({});
  const compiledCache = new Map();

  vm.runInNewContext = function patchedRunInNewContext(code, ...rest) {
    if (
      rest.length === 0 &&
      typeof code === 'string' &&
      code.startsWith(START_PREFIX) &&
      code.endsWith(END_SUFFIX)
    ) {
      const markerIdx = code.indexOf(EMIT_MARKER);
      if (markerIdx !== -1) {
        const funcStart = markerIdx + EMIT_MARKER.length;
        const funcEnd = findMatchingParen(code, funcStart);
        if (
          funcEnd !== -1 &&
          code.charCodeAt(funcEnd + 1) === 40 // '('
        ) {
          const funcSrc = code.slice(funcStart, funcEnd);
          const argsSrc = code.slice(
            funcEnd + 2,
            code.length - END_SUFFIX.length
          );
          let runner = compiledCache.get(funcSrc);
          if (!runner) {
            const prelude = code.slice(
              '(function() {"use strict";'.length,
              markerIdx
            );
            const factorySrc =
              '(function() {"use strict";' +
              prelude +
              'var __emitteds__;' +
              'var emit = function (key, value) {__emitteds__.push([key, value]);};' +
              'var __fn__ = (' +
              funcSrc +
              ');' +
              'return function(a1, a2, a3) {' +
              '__emitteds__ = [];' +
              'var __result__ = __fn__(a1, a2, a3);' +
              'var __out__ = __emitteds__;' +
              '__emitteds__ = undefined;' +
              'return {result: __result__, emitteds: __out__};' +
              '};})()';
            runner = vm.runInContext(factorySrc, sharedCtx);
            compiledCache.set(funcSrc, runner);
          }

          if (argsSrc.endsWith(',undefined,undefined')) {
            const a1 = JSON.parse(argsSrc.slice(0, -20));
            return runner(a1, undefined, undefined);
          }
          const parsedArgs = vm.runInContext('[' + argsSrc + ']', sharedCtx);
          return runner(parsedArgs[0], parsedArgs[1], parsedArgs[2]);
        }
      }
    }
    return origRunInNewContext(code, ...rest);
  };
}

module.exports = {installPouchdbVmCache};
