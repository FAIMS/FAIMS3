// SPDX-License-Identifier: Apache-2.0
/* eslint-disable n/no-process-exit */
/**
 * Dump user email addresses from the people DB for maintenance notices.
 *
 * Usage (from api/, with .env pointing at the target Couch):
 *   pnpm run dump-user-emails
 *   pnpm run dump-user-emails --format=csv
 *   pnpm run dump-user-emails --format=bcc --include-disabled
 *   pnpm run dump-user-emails --skip=test,example\\.com
 *   pnpm run dump-user-emails --no-skip
 *
 * Formats:
 *   lines  one email per line (default) — paste into BCC / mailing tools
 *   bcc    comma-separated on one line — paste into a single BCC field
 *   csv    name,email,user_id,disabled,verified — for a spreadsheet
 *
 * Skip: emails matching any --skip regex are excluded (case-insensitive).
 * Default skip list: test, demo (anywhere), example\.com
 *
 * Progress / diagnostics go to stderr so stdout stays paste-ready.
 */
import {inspect} from 'node:util';
import {isPeopleUserAccountDisabled} from '@faims3/data-model';
import {config} from '../buildconfig';
import {verifyCouchDBConnection} from '../couchdb';
import {filterPeopleUsersForList, getUsers} from '../couchdb/users';

type Format = 'lines' | 'bcc' | 'csv';

/** Default patterns: "test"/"demo" anywhere in the address; example.com domain. */
const DEFAULT_SKIP_PATTERNS = ['test', 'demo', String.raw`example\.com`];

/** How long to wait for the initial HTTP probe / full user fetch before failing. */
const CONNECT_TIMEOUT_MS = 15_000;
const FETCH_USERS_TIMEOUT_MS = 60_000;

function log(...args: unknown[]): void {
  console.error('[dump-user-emails]', ...args);
}

/** Keys that must never be printed (Pouch/HTTP errors can include request opts). */
const SECRET_KEY =
  /^(pass(word|wd)?|secret|token|authorization|auth|cookie|set-cookie|credential|api[_-]?key)$/i;

function isSecretKey(key: string): boolean {
  return SECRET_KEY.test(key);
}

function httpStatusOf(error: object): number | undefined {
  const record = error as {status?: unknown; statusCode?: unknown};
  if (typeof record.status === 'number') return record.status;
  if (typeof record.statusCode === 'number') return record.statusCode;
  return undefined;
}

/** One-line summary of Couch/Pouch/Node error fields so the dump is scannable. */
function summarizeError(error: unknown): string | undefined {
  if (error instanceof Error) {
    const bits = [`${error.name}: ${error.message}`];
    const extra = error as Error & {
      code?: unknown;
      reason?: unknown;
      error?: unknown;
    };
    const status = httpStatusOf(error);
    if (status !== undefined) bits.push(`HTTP ${status}`);
    if (typeof extra.code === 'string' || typeof extra.code === 'number') {
      bits.push(`code=${extra.code}`);
    }
    if (typeof extra.reason === 'string' && extra.reason) {
      bits.push(`reason=${extra.reason}`);
    }
    if (typeof extra.error === 'string' && extra.error) {
      bits.push(`error=${extra.error}`);
    }
    return bits.join(' | ');
  }
  if (!error || typeof error !== 'object') return undefined;
  const record = error as Record<string, unknown>;
  const bits: string[] = [];
  if (typeof record.name === 'string' && record.name) bits.push(record.name);
  if (typeof record.error === 'string' && record.error) bits.push(record.error);
  if (typeof record.reason === 'string' && record.reason) {
    bits.push(record.reason);
  } else if (typeof record.message === 'string' && record.message) {
    bits.push(record.message);
  }
  const status = httpStatusOf(record);
  if (status !== undefined) bits.push(`HTTP ${status}`);
  if (typeof record.code === 'string' || typeof record.code === 'number') {
    bits.push(`code=${record.code}`);
  }
  return bits.length ? bits.join(' | ') : undefined;
}

function redactSecrets(value: unknown, seen = new WeakSet<object>()): unknown {
  if (value === null || typeof value !== 'object') return value;
  if (seen.has(value)) return '[Circular]';
  seen.add(value);

  if (value instanceof Error) {
    const extra: Record<string, unknown> = {
      name: value.name,
      message: value.message,
      stack: value.stack,
    };
    for (const [key, nested] of Object.entries(value)) {
      extra[key] = isSecretKey(key)
        ? '[redacted]'
        : redactSecrets(nested, seen);
    }
    if ('cause' in value) {
      extra.cause = redactSecrets(
        (value as Error & {cause?: unknown}).cause,
        seen
      );
    }
    return extra;
  }

  if (Array.isArray(value)) {
    return value.map(item => redactSecrets(item, seen));
  }

  const out: Record<string, unknown> = {};
  for (const [key, nested] of Object.entries(
    value as Record<string, unknown>
  )) {
    out[key] = isSecretKey(key) ? '[redacted]' : redactSecrets(nested, seen);
  }
  return out;
}

function inspectError(error: unknown): string {
  const redacted = redactSecrets(error);
  try {
    return JSON.stringify(redacted, null, 2);
  } catch {
    return inspect(redacted, {
      depth: 8,
      colors: false,
      maxArrayLength: 50,
      maxStringLength: 2000,
      breakLength: 80,
    });
  }
}

function formatError(error: unknown): string {
  if (error === undefined) return 'undefined';
  if (error === null) return 'null';
  if (typeof error === 'string') return error;
  if (typeof error !== 'object') return String(error);

  const parts: string[] = [];
  const summary = summarizeError(error);
  if (summary) parts.push(summary);

  if (error instanceof Error) {
    const cause = (error as Error & {cause?: unknown}).cause;
    if (cause !== undefined) {
      parts.push(`cause:\n${indent(formatError(cause))}`);
    }
    if (error.stack) parts.push(error.stack);
    const extras = extraErrorProperties(error);
    if (extras) parts.push(extras);
    return parts.join('\n');
  }

  // Pouch/nano/Couch often reject with a plain object (not `instanceof Error`),
  // so String(error) would print "[object Object]".
  parts.push(inspectError(error));
  return parts.join('\n');
}

function extraErrorProperties(error: Error): string | undefined {
  const skip = new Set(['name', 'message', 'stack', 'cause']);
  const extras: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(error)) {
    if (skip.has(key)) continue;
    extras[key] = isSecretKey(key) ? '[redacted]' : redactSecrets(value);
  }
  if (Object.keys(extras).length === 0) return undefined;
  try {
    return JSON.stringify(extras, null, 2);
  } catch {
    return inspect(extras, {depth: 6, colors: false, maxStringLength: 2000});
  }
}

function indent(text: string): string {
  return text
    .split('\n')
    .map(line => `  ${line}`)
    .join('\n');
}

/** ES2018 lib has no `ErrorOptions`; Node still honours an assigned `cause`. */
function errorWithCause(message: string, cause: unknown): Error {
  const error = new Error(message) as Error & {cause: unknown};
  error.cause = cause;
  return error;
}

function logErrorDump(error: unknown): void {
  for (const line of formatError(error).split('\n')) {
    log(line);
  }
}

async function withTimeout<T>(
  label: string,
  ms: number,
  work: Promise<T>
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(
        new Error(
          `${label} timed out after ${ms}ms. Check COUCHDB_INTERNAL_URL, network/VPN, and that Couch is reachable.`
        )
      );
    }, ms);
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function parseArgs(argv: string[]): {
  format: Format;
  includeDisabled: boolean;
  skipPatterns: string[];
} {
  let format: Format = 'lines';
  let includeDisabled = false;
  let skipPatterns: string[] | undefined;
  let noSkip = false;

  for (const arg of argv) {
    if (arg === '--include-disabled') {
      includeDisabled = true;
      continue;
    }
    if (arg === '--no-skip') {
      noSkip = true;
      continue;
    }
    if (arg.startsWith('--skip=')) {
      const raw = arg.slice('--skip='.length);
      skipPatterns = raw
        .split(',')
        .map(s => s.trim())
        .filter(Boolean);
      continue;
    }
    if (arg.startsWith('--format=')) {
      const value = arg.slice('--format='.length) as Format;
      if (value !== 'lines' && value !== 'bcc' && value !== 'csv') {
        throw new Error(`Unknown format '${value}'. Use lines, bcc, or csv.`);
      }
      format = value;
      continue;
    }
    if (arg === '-h' || arg === '--help') {
      console.log(`Usage: pnpm run dump-user-emails [options]

Options:
  --format=lines|bcc|csv   Output format (default: lines)
  --include-disabled       Include disabled accounts
  --skip=pat1,pat2         Comma-separated regexes; exclude matching emails
                           (default: test,demo,example\\.com)
  --no-skip                Do not exclude any emails by pattern
`);
      process.exit(0);
    }
    if (arg.startsWith('-')) {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (noSkip) {
    skipPatterns = [];
  } else if (skipPatterns === undefined) {
    skipPatterns = [...DEFAULT_SKIP_PATTERNS];
  }

  return {format, includeDisabled, skipPatterns};
}

function compileSkipMatchers(patterns: string[]): RegExp[] {
  return patterns.map(pattern => {
    try {
      return new RegExp(pattern, 'i');
    } catch {
      throw new Error(`Invalid --skip regex: ${pattern}`);
    }
  });
}

function shouldSkipEmail(email: string, matchers: RegExp[]): boolean {
  return matchers.some(re => re.test(email));
}

function csvEscape(value: string): string {
  if (/[",\n\r]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

function logConfigSummary(): void {
  const auth = config.localCouchdbAuth;
  log('Config:');
  log(`  COUCHDB_INTERNAL_URL=${config.couchdbInternalUrl}`);
  log(`  COUCHDB_PUBLIC_URL=${config.couchdbPublicUrl}`);
  log(
    `  auth=${auth ? `user=${auth.username} password=set` : 'missing (defaults may apply)'}`
  );
}

/** Quick HTTP reachability check with AbortSignal (PouchDB has no useful timeout). */
async function probeCouchHttp(timeoutMs: number): Promise<void> {
  const url = config.couchdbInternalUrl;
  const headers: Record<string, string> = {Accept: 'application/json'};
  const auth = config.localCouchdbAuth;
  if (auth) {
    headers.Authorization =
      'Basic ' +
      Buffer.from(`${auth.username}:${auth.password}`, 'utf8').toString(
        'base64'
      );
  }

  log(`Probing ${url} (GET /, timeout ${timeoutMs}ms)...`);
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      method: 'GET',
      headers,
      signal: controller.signal,
    });
    const bodyPreview = (await response.text()).slice(0, 200);
    log(
      `Probe OK in ${Date.now() - started}ms: HTTP ${response.status}` +
        (bodyPreview ? ` body=${JSON.stringify(bodyPreview)}` : '')
    );
    if (!response.ok && response.status !== 401) {
      // 401 still proves we reached Couch; other errors are useful to surface.
      log(`Warning: unexpected HTTP status ${response.status}`);
    }
  } catch (error) {
    const elapsed = Date.now() - started;
    if (
      error instanceof Error &&
      (error.name === 'AbortError' || error.message.includes('aborted'))
    ) {
      throw new Error(
        `Timed out after ${elapsed}ms connecting to ${url}. ` +
          'Check COUCHDB_INTERNAL_URL, DNS, VPN/firewall, and that the ALB/Couch target is healthy.'
      );
    }
    throw errorWithCause(
      `Failed to reach CouchDB at ${url} after ${elapsed}ms`,
      error
    );
  } finally {
    clearTimeout(timer);
  }
}

const main = async () => {
  try {
    const {format, includeDisabled, skipPatterns} = parseArgs(
      process.argv.slice(2)
    );
    const skipMatchers = compileSkipMatchers(skipPatterns);

    logConfigSummary();
    log(
      `Options: format=${format}` +
        (includeDisabled ? ' includeDisabled' : '') +
        (skipPatterns.length
          ? ` skip=${JSON.stringify(skipPatterns)}`
          : ' no-skip')
    );

    await probeCouchHttp(CONNECT_TIMEOUT_MS);

    log('Verifying required databases (people, projects, templates, auth)...');
    const verifyStarted = Date.now();
    const connection = await withTimeout(
      'verifyCouchDBConnection',
      CONNECT_TIMEOUT_MS * 2,
      verifyCouchDBConnection()
    );
    log(`verifyCouchDBConnection finished in ${Date.now() - verifyStarted}ms`);
    if (!connection.valid) {
      log('CouchDB validity check failed:');
      if (connection.server_msg) log(`  server: ${connection.server_msg}`);
      if (connection.validate_error) {
        log(`  validate: ${connection.validate_error}`);
      }
      for (const dbErr of connection.database_errors ?? []) {
        log(`  database: ${dbErr}`);
      }
      process.exit(1);
    }
    log('Required databases reachable.');

    log(`Fetching people docs (timeout ${FETCH_USERS_TIMEOUT_MS}ms)...`);
    const fetchStarted = Date.now();
    const allUsers = await withTimeout(
      'getUsers()',
      FETCH_USERS_TIMEOUT_MS,
      getUsers().catch(error => {
        throw errorWithCause(
          `getUsers() failed after ${Date.now() - fetchStarted}ms ` +
            '(people DB allDocs include_docs=true)',
          error
        );
      })
    );
    log(
      `Fetched ${allUsers.length} people docs in ${Date.now() - fetchStarted}ms`
    );

    const users = filterPeopleUsersForList(allUsers, includeDisabled);
    log(
      `After disabled filter: ${users.length} users` +
        (includeDisabled ? ' (including disabled)' : ' (active only)')
    );

    type Row = {
      email: string;
      name: string;
      userId: string;
      disabled: boolean;
      verified: boolean;
    };

    const rows: Row[] = [];
    const seen = new Set<string>();
    let skipped = 0;

    for (const user of users) {
      for (const entry of user.emails ?? []) {
        const email = (entry.email ?? '').trim().toLowerCase();
        if (!email || seen.has(email)) continue;
        if (shouldSkipEmail(email, skipMatchers)) {
          skipped += 1;
          continue;
        }
        seen.add(email);
        rows.push({
          email,
          name: user.name ?? '',
          userId: user.user_id ?? user._id,
          disabled: isPeopleUserAccountDisabled(user),
          verified: entry.verified === true,
        });
      }
    }

    rows.sort((a, b) => a.email.localeCompare(b.email));

    log(
      `users=${users.length} emails=${rows.length} skipped=${skipped} format=${format}`
    );

    if (format === 'lines') {
      for (const row of rows) {
        console.log(row.email);
      }
    } else if (format === 'bcc') {
      console.log(rows.map(r => r.email).join(', '));
    } else {
      console.log('name,email,user_id,disabled,verified');
      for (const row of rows) {
        console.log(
          [
            csvEscape(row.name),
            csvEscape(row.email),
            csvEscape(row.userId),
            row.disabled ? 'true' : 'false',
            row.verified ? 'true' : 'false',
          ].join(',')
        );
      }
    }

    log('Done.');
    process.exit(0);
  } catch (error) {
    log('Failed:');
    logErrorDump(error);
    process.exit(1);
  }
};

main();
