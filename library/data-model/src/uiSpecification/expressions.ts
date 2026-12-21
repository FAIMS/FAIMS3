// SPDX-License-Identifier: Apache-2.0

/*
 * Filename: expressions.ts
 * Description:
 *   Compiles typed arithmetic/string/boolean expressions used by the computed
 *   fields (ComputedNumber, ComputedText) into a callable evaluator, mirroring
 *   how conditionals.ts compiles conditions. An expression is parsed and type
 *   checked once at notebook load; evaluation is then a plain function call.
 *   Field references are written in braces, e.g. {Width} * {Height}. The braces
 *   delimit the exact field ID, so an ID containing characters that would
 *   otherwise be operators (e.g. the hyphens in {Wet-Soil-Mass-g}) is treated
 *   as a single reference rather than parsed as arithmetic.
 *   Named constants use the same syntax with the _CONSTANT. prefix, e.g.
 *   {_CONSTANT.PI}, and compile to number literals (see
 *   expressionConstants.ts).
 *   Typing is strict - there is no implicit coercion, and mismatches are
 *   rejected at compile time so the designer can surface them:
 *   - + - * / % ^ numbers only (^ is exponentiation, right-associative)
 *   - &           string concatenation only
 *   - && || !     booleans only
 *   - < > <= >=   two numbers or two strings
 *   - == !=       matching types only
 *   - a ? b : c   condition must be boolean; both branches the same type
 *   A blank reference blanks the result, except where the expression allows
 *   for it:
 *   - {Field-ID, 0}        a default, used when the field is blank
 *   - isBlank({Field-ID})  whether the field is blank
 *   - avg sum min max count  skip blank field references
 */

import jsep from 'jsep';
import ternary from '@jsep-plugin/ternary';
import {
  decodeConstantRef,
  EXPRESSION_CONSTANT_NAMES,
  EXPRESSION_CONSTANTS,
  isConstantRef,
} from './expressionConstants';

// Enable the ternary operator (x ? y : z). Comparison, logical and the '&'
// operator (used here for concatenation) are built into jsep already.
jsep.plugins.register(ternary);

// jsep ships ^ as bitwise XOR with lower precedence than +. Re-register it as
// exponentiation: binds tighter than * and is right-associative, so
// {a} ^ 2 ^ 3 is {a} ^ 8.
jsep.addBinaryOp('^', 11, true);

/** Thrown when an expression is malformed, ill-typed, or disallowed. */
export class ExpressionError extends Error {}

/** The value types an expression can produce or consume. */
export type ExprType = 'number' | 'string' | 'boolean';

/** A runtime expression value. */
export type ExprValue = number | string | boolean;

/**
 * Maps a field's declared type-returned onto an expression value type. Fields
 * whose type is not listed are not referenceable from expressions.
 */
export const FAIMS_TYPE_TO_EXPR_TYPE: {[faimsType: string]: ExprType} = {
  'faims-core::Number': 'number',
  'faims-core::Integer': 'number',
  'faims-core::String': 'string',
  'faims-core::Bool': 'boolean',
};

/** A parsed, type checked expression ready to evaluate. */
export interface CompiledExpression {
  /** Field IDs referenced by the expression. */
  references: string[];
  /**
   * References that may be blank without blanking the result: those with a
   * default, or passed to isBlank or a blank-skipping function.
   */
  optionalReferences: string[];
  /** The type the expression produces. */
  returnType: ExprType;
  /**
   * Evaluates against a scope of field ID -> value; a blank field has no
   * entry. Returns null when a value the expression needs is missing,
   * evaluation fails, or a numeric result is not finite.
   */
  evaluate: (scope: Map<string, ExprValue>) => ExprValue | null;
}

// A node compiled into a closure plus its inferred type. Type checking and
// operator dispatch happen once at compile time; evaluation is a function call.
type CompiledNode = {
  type: ExprType;
  ev: (scope: Map<string, ExprValue>) => ExprValue;
};

// Prefix for the safe placeholder identifiers that stand in for braced field
// references while jsep parses. Chosen to not collide with a real expression.
const PLACEHOLDER_PREFIX = '__faimsRef';

/** The contents of a braced reference: {ref} or {ref, default}. */
export type BracedReference = {
  /** The field ID or prefixed reference. */
  ref: string;
  /** Source of the default literal, when one is given. */
  defaultSource?: string;
};

/**
 * Splits the contents of a braced reference at its first comma into the
 * reference and the source of its default.
 *
 * @param inner The text between the braces, e.g. "Depth, 0"
 */
export const parseBracedReference = (inner: string): BracedReference => {
  const comma = inner.indexOf(',');
  if (comma === -1) {
    return {ref: inner};
  }
  return {
    ref: inner.slice(0, comma).trim(),
    defaultSource: inner.slice(comma + 1).trim(),
  };
};

// References collected during compilation.
type RefCollector = {
  all: Set<string>;
  // Those used at least once where a blank is allowed.
  optional: Set<string>;
};

// A function argument. A bare field reference may be blank, which evaluates
// to undefined; any other argument compiles as usual.
type CompiledArg = {
  type: ExprType;
  bareRef: boolean;
  ev: (scope: Map<string, ExprValue>) => ExprValue | undefined;
};

// A function callable from an expression. Each one is self-contained: it
// checks its own arguments (how many, and their types) and returns the
// compiled call. A function that takes no arguments checks for none.
//
// Errors are handled in two places:
// - Compile time: throw ExpressionError for bad arguments. The Designer shows
//   the message under the expression. At notebook load it is logged and the
//   field is left blank.
// - Evaluation: a throw from ev is caught by the expression's evaluate, which
//   returns null, so the field shows blank. Nothing is shown to the user.
type ExpressionFunction = {
  /** How a call is written, e.g. "avg(value, ...)". Shown in the Designer. */
  signature: string;
  /** One-line description. Shown in the Designer. */
  description: string;
  /** Other words an author might search for, e.g. "average" for avg. */
  keywords: string[];
  /** Checks the arguments and returns the compiled call. */
  compile: (args: CompiledArg[]) => CompiledNode;
};

// Builds a function over the non-blank values of one or more number
// arguments. When every argument is blank there is nothing to reduce, so the
// call throws and the result is blank (see ExpressionFunction). reduce is
// therefore never given an empty list: avg cannot divide by zero, and min and
// max cannot return Infinity.
const numberReducer =
  (
    name: string,
    reduce: (values: number[]) => number
  ): ExpressionFunction['compile'] =>
  args => {
    if (args.length === 0) {
      throw new ExpressionError(`${name} needs at least one value`);
    }
    const mistyped = args.find(arg => arg.type !== 'number');
    if (mistyped) {
      throw new ExpressionError(
        `${name} requires numbers, got ${mistyped.type}`
      );
    }
    return {
      type: 'number',
      ev: s => {
        const present = args
          .map(arg => arg.ev(s))
          .filter((v): v is number => v !== undefined);
        if (present.length === 0) {
          throw new ExpressionError(`${name}: every value is blank`);
        }
        return reduce(present);
      },
    };
  };

const total = (values: number[]) => values.reduce((a, b) => a + b, 0);

// The functions an expression can call, by name. No other call is allowed.
// To add a function, add an entry here: its validation, evaluation and the
// text the Designer shows for it all live in the entry.
const EXPRESSION_FUNCTIONS = new Map<string, ExpressionFunction>([
  [
    'isBlank',
    {
      signature: 'isBlank(field)',
      description: 'True when the field is blank',
      keywords: ['blank', 'empty', 'missing', 'null'],
      compile: args => {
        if (args.length !== 1 || !args[0].bareRef) {
          throw new ExpressionError(
            'isBlank takes one field reference with no default, e.g. isBlank({Field-ID})'
          );
        }
        const arg = args[0];
        return {type: 'boolean', ev: s => arg.ev(s) === undefined};
      },
    },
  ],
  [
    'avg',
    {
      signature: 'avg(value, ...)',
      description: 'Average of the values that are not blank',
      keywords: ['average', 'mean'],
      compile: numberReducer('avg', v => total(v) / v.length),
    },
  ],
  [
    'sum',
    {
      signature: 'sum(value, ...)',
      description: 'Total of the values that are not blank',
      keywords: ['total', 'add'],
      compile: numberReducer('sum', total),
    },
  ],
  [
    'min',
    {
      signature: 'min(value, ...)',
      description: 'Smallest of the values that are not blank',
      keywords: ['minimum', 'smallest', 'lowest'],
      compile: numberReducer('min', v => Math.min(...v)),
    },
  ],
  [
    'max',
    {
      signature: 'max(value, ...)',
      description: 'Largest of the values that are not blank',
      keywords: ['maximum', 'largest', 'highest'],
      compile: numberReducer('max', v => Math.max(...v)),
    },
  ],
  [
    'count',
    {
      signature: 'count(value, ...)',
      description: 'How many of the values are not blank',
      keywords: ['number', 'tally'],
      compile: args => {
        if (args.length === 0) {
          throw new ExpressionError('count needs at least one value');
        }
        return {
          type: 'number',
          ev: s => args.filter(arg => arg.ev(s) !== undefined).length,
        };
      },
    },
  ],
]);

/** Names of the functions callable from an expression. */
export const EXPRESSION_FUNCTION_NAMES = [...EXPRESSION_FUNCTIONS.keys()];

/** Name, signature, description and keywords of each function, for pickers. */
export const EXPRESSION_FUNCTION_INFO = [...EXPRESSION_FUNCTIONS].map(
  ([name, {signature, description, keywords}]) => ({
    name,
    signature,
    description,
    keywords,
  })
);

// Operator implementations, grouped by the types they accept. Selection and
// type checking happen at compile time.
const arithOps: {[op: string]: (l: number, r: number) => number} = {
  '+': (l, r) => l + r,
  '-': (l, r) => l - r,
  '*': (l, r) => l * r,
  '/': (l, r) => l / r,
  '%': (l, r) => l % r,
  '^': (l, r) => l ** r,
};
// The right side is evaluated only when needed, so a blank check can guard
// a reference: !isBlank({a}) && {a} > 0.
const boolOps: {[op: string]: (l: boolean, r: () => boolean) => boolean} = {
  '&&': (l, r) => l && r(),
  '||': (l, r) => l || r(),
};
const orderOps: {
  [op: string]: (l: number | string, r: number | string) => boolean;
} = {
  '<': (l, r) => l < r,
  '>': (l, r) => l > r,
  '<=': (l, r) => l <= r,
  '>=': (l, r) => l >= r,
};
const eqOps: {[op: string]: (l: ExprValue, r: ExprValue) => boolean} = {
  '==': (l, r) => l === r,
  '!=': (l, r) => l !== r,
};

// Replaces each {field id} span with a safe placeholder identifier so jsep can
// parse the surrounding expression without the field id's own characters (e.g.
// hyphens) being read as operators. Throws on malformed braces.
function substituteReferences(source: string): {
  processed: string;
  placeholders: Map<string, BracedReference>;
} {
  const placeholders = new Map<string, BracedReference>();
  let counter = 0;
  let out = '';
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    if (ch === '{') {
      const close = source.indexOf('}', i + 1);
      if (close === -1) {
        throw new ExpressionError('Unbalanced braces in expression');
      }
      const inner = source.slice(i + 1, close);
      if (inner.length === 0) {
        throw new ExpressionError('Empty field reference {}');
      }
      if (inner.includes('{')) {
        throw new ExpressionError('Nested braces are not allowed');
      }
      const reference = parseBracedReference(inner);
      if (reference.ref.length === 0) {
        throw new ExpressionError(`Missing field ID in {${inner}}`);
      }
      const placeholder = `${PLACEHOLDER_PREFIX}${counter++}`;
      placeholders.set(placeholder, reference);
      out += placeholder;
      i = close + 1;
    } else if (ch === '}') {
      throw new ExpressionError('Unbalanced braces in expression');
    } else {
      out += ch;
      i++;
    }
  }
  return {processed: out, placeholders};
}

/** A complete `{ref}` span in an expression source. `to` is exclusive. */
export type ExprRefSpan = {
  /** Inner id, e.g. `f_abc` or `_CONSTANT.PI`. */
  ref: string;
  /** Source of the default in `{ref, default}`, when one is given. */
  defaultSource?: string;
  /** Index of the opening `{`. */
  from: number;
  /** Index after the closing `}`. */
  to: number;
};

/** Complete `{[^{}]+}` spans, including braces. Incomplete `{foo` and empty
 * `{}` produce no span. Nested `{a{b}}` matches the inner `{b}` only — the
 * same scan `extractExpressionReferences` has always used. */
const EXPRESSION_REF_PATTERN = /\{([^{}]+)\}/g;

/**
 * Offset-aware scan of braced references in an expression source.
 * Tolerant of malformed or incomplete expressions — never throws.
 *
 * @param source The expression source, e.g. "{Width} * {Height}"
 * @returns Each complete brace span, in source order (duplicates kept)
 */
export const scanExpressionReferences = (source: string): ExprRefSpan[] => {
  const spans: ExprRefSpan[] = [];
  const pattern = new RegExp(EXPRESSION_REF_PATTERN.source, 'g');
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(source)) !== null) {
    spans.push({
      ...parseBracedReference(match[1]),
      from: match.index,
      to: match.index + match[0].length,
    });
  }
  return spans;
};

/**
 * Extracts the field IDs referenced in braces in an expression source.
 * Tolerant of malformed or incomplete expressions - unlike
 * compileComputedExpression it never throws - so it is suitable for
 * dependency checking (e.g. blocking deletion of a referenced field) while
 * an expression is still being written.
 *
 * @param source The expression source, e.g. "{Width} * {Height}"
 * @returns The unique field IDs referenced
 */
export const extractExpressionReferences = (source: string): string[] => [
  ...new Set(scanExpressionReferences(source).map(span => span.ref)),
];

// Parses the default of {ref, default}. It must be a literal of the field's
// type; a negative number is allowed.
function compileDefault(
  fieldId: string,
  source: string,
  fieldType: ExprType
): ExprValue {
  const shown = `{${fieldId}, ${source}}`;
  let node: jsep.Expression;
  try {
    node = jsep(source);
  } catch (e) {
    throw new ExpressionError(`${shown}: ${(e as Error).message}`);
  }
  let value: unknown;
  if (node.type === 'Literal') {
    value = node.value;
  } else if (
    node.type === 'UnaryExpression' &&
    node.operator === '-' &&
    (node.argument as jsep.Expression).type === 'Literal' &&
    typeof (node.argument as jsep.Expression).value === 'number'
  ) {
    value = -((node.argument as jsep.Expression).value as number);
  }
  if (
    typeof value !== 'number' &&
    typeof value !== 'string' &&
    typeof value !== 'boolean'
  ) {
    throw new ExpressionError(
      `${shown}: the default must be a number, quoted text, or true/false`
    );
  }
  if (typeof value !== fieldType) {
    throw new ExpressionError(
      `${shown}: the default must be a ${fieldType} to match the field, got ${typeof value}`
    );
  }
  return value;
}

// Compiles a function argument (see CompiledArg).
function compileArg(
  node: jsep.Expression,
  refs: RefCollector,
  placeholders: Map<string, BracedReference>,
  fieldTypes: Map<string, ExprType>
): CompiledArg {
  const reference =
    node.type === 'Identifier'
      ? placeholders.get((node as unknown as {name: string}).name)
      : undefined;
  if (
    reference === undefined ||
    reference.defaultSource !== undefined ||
    isConstantRef(reference.ref)
  ) {
    return {
      ...compileNode(node, refs, placeholders, fieldTypes),
      bareRef: false,
    };
  }
  const fieldId = reference.ref;
  const fieldType = fieldTypes.get(fieldId);
  if (fieldType === undefined) {
    throw new ExpressionError(`Unknown field: ${fieldId}`);
  }
  refs.all.add(fieldId);
  refs.optional.add(fieldId);
  return {type: fieldType, bareRef: true, ev: scope => scope.get(fieldId)};
}

// Recursively compiles an AST node into a typed closure, collecting referenced
// field ids and type checking as it goes. Disallowed node types (member access,
// arrays, calls to anything but the listed functions, etc.) are rejected here -
// the safety boundary, with no path to property access or arbitrary
// invocation. Note jsep emits && and || as LogicalExpression, not
// BinaryExpression.
function compileNode(
  node: jsep.Expression,
  refs: RefCollector,
  placeholders: Map<string, BracedReference>,
  fieldTypes: Map<string, ExprType>
): CompiledNode {
  switch (node.type) {
    case 'Literal': {
      const v = (node as unknown as {value: unknown}).value;
      if (typeof v === 'number') {
        const num = v;
        return {type: 'number', ev: () => num};
      }
      if (typeof v === 'string') {
        const str = v;
        return {type: 'string', ev: () => str};
      }
      if (typeof v === 'boolean') {
        const b = v;
        return {type: 'boolean', ev: () => b};
      }
      throw new ExpressionError('Unsupported literal type');
    }
    case 'Identifier': {
      const raw = (node as unknown as {name: string}).name;
      const reference = placeholders.get(raw);
      if (reference === undefined) {
        throw new ExpressionError(
          `Field references must be wrapped in braces, e.g. {${raw}}`
        );
      }
      const fieldId = reference.ref;
      const defaultSource = reference.defaultSource;
      // Named constants fold to number literals and are not references.
      if (isConstantRef(fieldId)) {
        if (defaultSource !== undefined) {
          throw new ExpressionError(
            `{${fieldId}}: a constant cannot take a default`
          );
        }
        const name = decodeConstantRef(fieldId);
        const value =
          name === null ? undefined : EXPRESSION_CONSTANTS.get(name);
        if (value === undefined) {
          throw new ExpressionError(
            `{${fieldId}}: unknown constant - available constants are ` +
              `${EXPRESSION_CONSTANT_NAMES.join(', ')} (case-sensitive)`
          );
        }
        return {type: 'number', ev: () => value};
      }
      const fieldType = fieldTypes.get(fieldId);
      if (fieldType === undefined) {
        throw new ExpressionError(`Unknown field: ${fieldId}`);
      }
      refs.all.add(fieldId);
      if (defaultSource !== undefined) {
        const fallback = compileDefault(fieldId, defaultSource, fieldType);
        refs.optional.add(fieldId);
        return {type: fieldType, ev: scope => scope.get(fieldId) ?? fallback};
      }
      return {
        type: fieldType,
        ev: scope => {
          const v = scope.get(fieldId);
          if (v === undefined) {
            throw new ExpressionError(`Missing value for field: ${fieldId}`);
          }
          return v;
        },
      };
    }
    case 'UnaryExpression': {
      const n = node as unknown as {
        operator: string;
        argument: jsep.Expression;
      };
      const arg = compileNode(n.argument, refs, placeholders, fieldTypes);
      if (n.operator === '-' || n.operator === '+') {
        if (arg.type !== 'number') {
          throw new ExpressionError(
            `Unary ${n.operator} requires a number, got ${arg.type}`
          );
        }
        const negate = n.operator === '-';
        return {
          type: 'number',
          ev: s => (negate ? -(arg.ev(s) as number) : (arg.ev(s) as number)),
        };
      }
      if (n.operator === '!') {
        if (arg.type !== 'boolean') {
          throw new ExpressionError(`! requires a boolean, got ${arg.type}`);
        }
        return {type: 'boolean', ev: s => !(arg.ev(s) as boolean)};
      }
      throw new ExpressionError(`Unsupported unary operator: ${n.operator}`);
    }
    // jsep emits && / || as LogicalExpression; everything else binary comes
    // through as BinaryExpression. Both are handled with the same type rules.
    case 'BinaryExpression':
    case 'LogicalExpression': {
      const n = node as unknown as {
        operator: string;
        left: jsep.Expression;
        right: jsep.Expression;
      };
      const op = n.operator;
      const left = compileNode(n.left, refs, placeholders, fieldTypes);
      const right = compileNode(n.right, refs, placeholders, fieldTypes);

      if (op in arithOps) {
        if (left.type !== 'number' || right.type !== 'number') {
          throw new ExpressionError(
            `${op} requires numbers, got ${left.type} and ${right.type}`
          );
        }
        const f = arithOps[op];
        return {
          type: 'number',
          ev: s => f(left.ev(s) as number, right.ev(s) as number),
        };
      }
      if (op === '&') {
        if (left.type !== 'string' || right.type !== 'string') {
          throw new ExpressionError(
            `& (concatenation) requires strings, got ${left.type} and ${right.type}`
          );
        }
        return {
          type: 'string',
          ev: s => (left.ev(s) as string) + (right.ev(s) as string),
        };
      }
      if (op in boolOps) {
        if (left.type !== 'boolean' || right.type !== 'boolean') {
          throw new ExpressionError(
            `${op} requires booleans, got ${left.type} and ${right.type}`
          );
        }
        const f = boolOps[op];
        return {
          type: 'boolean',
          ev: s => f(left.ev(s) as boolean, () => right.ev(s) as boolean),
        };
      }
      if (op in orderOps) {
        const bothNumbers = left.type === 'number' && right.type === 'number';
        const bothStrings = left.type === 'string' && right.type === 'string';
        if (!bothNumbers && !bothStrings) {
          throw new ExpressionError(
            `${op} requires two numbers or two strings, got ${left.type} and ${right.type}`
          );
        }
        const f = orderOps[op];
        return {
          type: 'boolean',
          ev: s =>
            f(left.ev(s) as number | string, right.ev(s) as number | string),
        };
      }
      if (op in eqOps) {
        if (left.type !== right.type) {
          throw new ExpressionError(
            `${op} requires matching types, got ${left.type} and ${right.type}`
          );
        }
        const f = eqOps[op];
        return {type: 'boolean', ev: s => f(left.ev(s), right.ev(s))};
      }
      throw new ExpressionError(`Unsupported operator: ${op}`);
    }
    case 'ConditionalExpression': {
      const n = node as unknown as {
        test: jsep.Expression;
        consequent: jsep.Expression;
        alternate: jsep.Expression;
      };
      const test = compileNode(n.test, refs, placeholders, fieldTypes);
      if (test.type !== 'boolean') {
        throw new ExpressionError(
          `Ternary condition must be boolean, got ${test.type}`
        );
      }
      const consequent = compileNode(
        n.consequent,
        refs,
        placeholders,
        fieldTypes
      );
      const alternate = compileNode(
        n.alternate,
        refs,
        placeholders,
        fieldTypes
      );
      if (consequent.type !== alternate.type) {
        throw new ExpressionError(
          `Ternary branches must have the same type, got ${consequent.type} and ${alternate.type}`
        );
      }
      return {
        type: consequent.type,
        ev: s => (test.ev(s) ? consequent.ev(s) : alternate.ev(s)),
      };
    }
    case 'CallExpression': {
      const n = node as unknown as {
        callee: jsep.Expression;
        arguments: jsep.Expression[];
      };
      // Only a bare name from the fixed list can be called.
      const name =
        n.callee.type === 'Identifier'
          ? (n.callee as unknown as {name: string}).name
          : undefined;
      const fn =
        name === undefined ? undefined : EXPRESSION_FUNCTIONS.get(name);
      if (!fn) {
        throw new ExpressionError(
          `Unknown function${name === undefined ? '' : `: ${name}`} - ` +
            `available functions are ${EXPRESSION_FUNCTION_NAMES.join(', ')}`
        );
      }
      // The function checks its own arguments.
      return fn.compile(
        n.arguments.map(arg => compileArg(arg, refs, placeholders, fieldTypes))
      );
    }
    default:
      throw new ExpressionError(`Unsupported expression element: ${node.type}`);
  }
}

/**
 * Parses an expression source into a jsep AST plus the placeholder-to-reference
 * map produced by brace substitution. Throws {@link ExpressionError} on
 * malformed braces or invalid syntax.
 */
export const parseExpressionAst = (
  source: string
): {
  ast: jsep.Expression;
  placeholders: Map<string, BracedReference>;
} => {
  const {processed, placeholders} = substituteReferences(source);
  try {
    return {ast: jsep(processed), placeholders};
  } catch (e) {
    throw new ExpressionError((e as Error).message);
  }
};

/**
 * Parses and compiles a typed expression into a function that evaluates it
 * against a scope of field values. Field references are written in braces
 * ({Field ID}) and their types are supplied via fieldTypes; the expression is
 * type checked bottom-up at compile time with no implicit coercion. If
 * requiredType is given, the expression's type must match it. Throws
 * ExpressionError on malformed, ill-typed, or disallowed input.
 *
 * Compilation happens once when the notebook loads (see
 * compileUiSpecConditionals), so results are not cached here - the same source
 * can legitimately compile differently against different field types.
 *
 * @param source The expression source, e.g. "{Width} * {Height}"
 * @param fieldTypes Types of the fields the expression may reference
 * @param requiredType The type the expression must produce, if constrained
 * @returns The compiled expression: references, return type, and evaluator
 */
export const compileComputedExpression = (
  source: string,
  fieldTypes: Map<string, ExprType>,
  requiredType?: ExprType
): CompiledExpression => {
  const {ast, placeholders} = parseExpressionAst(source);

  const refs: RefCollector = {all: new Set(), optional: new Set()};
  const root = compileNode(ast, refs, placeholders, fieldTypes);

  if (requiredType && root.type !== requiredType) {
    throw new ExpressionError(
      `Expression must return ${requiredType}, but returns ${root.type}`
    );
  }

  const evaluate = (scope: Map<string, ExprValue>): ExprValue | null => {
    try {
      const result = root.ev(scope);
      if (root.type === 'number' && !Number.isFinite(result as number)) {
        return null;
      }
      return result;
    } catch {
      return null;
    }
  };

  return {
    references: [...refs.all],
    optionalReferences: [...refs.optional],
    returnType: root.type,
    evaluate,
  };
};
