// SPDX-License-Identifier: Apache-2.0
/* eslint-disable n/no-process-exit */
/**
 * Validate (and optionally fix) couch-auth-proxy ACL overlays on every project
 * data DB.
 *
 * Normal migrate / Conductor startup already warms the proxy and patches
 * `dbacl` via `initialiseDataDb` → `ensureProjectDataDbAcl`. This script is an
 * ops **validation** tool: run `--check` first to confirm every `data-*` DB is
 * healthy. Use `--write` only when check reports drift (missing `_design/acl`,
 * mismatched `dbacl`) — e.g. after a permission-model token change, or after
 * enabling the proxy when prepare-migrate ran with the proxy off.
 *
 * Modes (exactly one required):
 *   --check   Inspect only. Exit 1 if any DB is missing `_design/acl` (when
 *             the proxy is enabled) or has mismatched `dbacl`.
 *   --write   Warm proxy (when enabled), patch FAIMS `dbacl`, ensure
 *             `_design/faims_acl_shape`.
 *
 * `--dry-run` is accepted as a deprecated alias for `--check`.
 *
 * Usage (from api/):
 *   pnpm run repair-data-db-acl --check
 *   pnpm run repair-data-db-acl --write
 */
import {
  buildDbAclOverlay,
  DATA_DB_NAME_PREFIX,
  dataDbNameForProject,
  dbAclListsEqual,
  isPouchNotFound,
  projectIdFromDataDbName,
} from '@faims3/data-model';
import path from 'node:path';
import {config} from '../buildconfig';
import {
  getDbById,
  listCouchDatabaseNames,
  verifyCouchDBConnection,
} from '../couchdb';
import {ensureProjectDataDbAcl} from '../couchdb/couchAuthProxyAcl';
import {getAllProjectsListing} from '../couchdb/notebooks';

export type Mode = 'check' | 'write';

const printUsage = (): void => {
  console.error(`Usage: pnpm run repair-data-db-acl --check | --write

  --check   Validate only (no writes). Exit 1 on missing/mismatched ACL.
  --write   Warm proxy + patch dbacl / faims_acl_shape where needed.

  --dry-run is a deprecated alias for --check.`);
};

export const parseMode = (argv: string[]): Mode | null => {
  const wantsCheck = argv.includes('--check') || argv.includes('--dry-run');
  const wantsWrite = argv.includes('--write');
  if (wantsCheck && wantsWrite) {
    console.error('Specify only one of --check or --write.');
    return null;
  }
  if (wantsCheck) {
    if (argv.includes('--dry-run') && !argv.includes('--check')) {
      console.warn(
        'Warning: --dry-run is deprecated; prefer --check (same behaviour).'
      );
    }
    return 'check';
  }
  if (wantsWrite) return 'write';
  return null;
};

export type RepairCandidate = {
  dbName: string;
  projectId: string;
  source: 'projects' | 'couch-list';
};

export const discoverDataDatabases = async (): Promise<RepairCandidate[]> => {
  const byName = new Map<string, RepairCandidate>();

  for (const dbName of await listCouchDatabaseNames()) {
    const projectId = projectIdFromDataDbName(dbName);
    if (!projectId) continue;
    byName.set(dbName, {dbName, projectId, source: 'couch-list'});
  }

  try {
    const projects = await getAllProjectsListing();
    for (const project of projects) {
      const projectId = project._id;
      if (!projectId) continue;
      const dbName = dataDbNameForProject({
        project,
        fallbackName: `${DATA_DB_NAME_PREFIX}${projectId}`,
      });
      if (!byName.has(dbName)) {
        byName.set(dbName, {dbName, projectId, source: 'projects'});
      } else {
        byName.set(dbName, {
          ...byName.get(dbName)!,
          source: 'projects',
        });
      }
    }
  } catch (err) {
    console.warn(
      'Warning: could not read projects directory; validating from Couch DB name list only.',
      err instanceof Error ? err.message : err
    );
  }

  return [...byName.values()].sort((a, b) => a.dbName.localeCompare(b.dbName));
};

export const runRepairDataDbAcl = async ({
  mode,
  candidates,
  proxyEnabled,
}: {
  mode: Mode;
  candidates: RepairCandidate[];
  proxyEnabled: boolean;
}): Promise<{ok: number; failed: number}> => {
  console.log(
    `Found ${candidates.length} data DB(s) to ${
      mode === 'check' ? 'check' : 'repair'
    } (proxy ${proxyEnabled ? 'enabled' : 'disabled'}).`
  );

  let ok = 0;
  let failed = 0;

  for (const {dbName, projectId, source} of candidates) {
    const expected = buildDbAclOverlay(projectId);
    try {
      const db = await getDbById({id: dbName});
      if (mode === 'check') {
        try {
          const existing = await db.get<{
            dbacl?: {_r?: string[]; _w?: string[]; _d?: string[]};
            version?: string;
          }>('_design/acl');
          if (dbAclListsEqual(existing.dbacl, expected)) {
            console.log(
              `[check] ${dbName} (${source}): OK _design/acl version=${
                existing.version ?? '?'
              }, dbacl._r=${existing.dbacl?._r?.length ?? 0}`
            );
            ok += 1;
          } else {
            console.error(
              `[check] ${dbName} (${source}): DBACL_MISMATCH _design/acl version=${
                existing.version ?? '?'
              }, dbacl._r=${existing.dbacl?._r?.length ?? 0} (expected ${
                expected._r.length
              }) — re-run with --write to patch`
            );
            failed += 1;
          }
        } catch (err) {
          if (!isPouchNotFound(err)) {
            throw err;
          }
          if (proxyEnabled) {
            console.error(
              `[check] ${dbName} (${source}): MISSING _design/acl ` +
                `(expected dbacl._r=${expected._r.length}) — ` +
                `re-run with --write to warm proxy + patch`
            );
            failed += 1;
          } else {
            console.log(
              `[check] ${dbName} (${source}): MISSING _design/acl ` +
                `(OK while COUCH_AUTH_PROXY_ENABLED=false; ` +
                `expected dbacl._r=${expected._r.length} after enable + --write)`
            );
            ok += 1;
          }
        }
        continue;
      }

      // requireProxyDdoc defaults from COUCH_AUTH_PROXY_ENABLED
      const result = await ensureProjectDataDbAcl({
        projectId,
        dbName,
        db,
      });
      console.log(`Wrote ${dbName} (${source}): ${result.status}`);
      ok += 1;
    } catch (err) {
      failed += 1;
      console.error(
        `Failed ${dbName}:`,
        err instanceof Error ? err.message : err
      );
    }
  }

  console.log(
    `Done. ok=${ok} failed=${failed}${mode === 'check' ? ' (check only)' : ' (write)'}`
  );
  return {ok, failed};
};

const main = async () => {
  const mode = parseMode(process.argv);
  if (!mode) {
    printUsage();
    process.exit(2);
  }

  const connection = await verifyCouchDBConnection();
  if (!connection.canReachServer) {
    console.error(
      'Unable to reach CouchDB:',
      connection.server_msg || 'connection failed'
    );
    process.exit(1);
  }
  const candidates = await discoverDataDatabases();
  const {failed} = await runRepairDataDbAcl({
    mode,
    candidates,
    proxyEnabled: config.couchAuthProxyEnabled,
  });
  process.exit(failed > 0 ? 1 : 0);
};

const invokedDirectly =
  process.argv[1] !== undefined &&
  /^repairDataDbAcl(\.[cm]?js|\.ts)?$/.test(path.basename(process.argv[1]));

if (invokedDirectly) {
  main().catch(err => {
    console.error('repair-data-db-acl failed:', err);
    process.exit(1);
  });
}
