/**
 * Dynamic spec discovery and balanced worker-group partitioning for WDIO.
 *
 * Grouping specs into `string[][]` lets each WDIO worker reuse a single Chrome
 * + ChromeDriver process across multiple specs (clearing state between specs
 * via `resetBrowserSession()`), while running groups concurrently up to
 * `maxInstances`.
 *
 * Specs that mutate shared seeded entities (e.g. `seed-user` password or the
 * `Blue` project document) are placed in `exclusiveGroups` so they always run
 * sequentially inside the same worker and never race across parallel workers.
 */
import {existsSync, readdirSync} from 'node:fs';
import os from 'node:os';
import {join, relative} from 'node:path';

export interface SpecGroupOptions {
  /** Base directory for relative spec paths (e.g. `e2e/`). */
  rootDir: string;
  /** Directories under `rootDir` to scan recursively for spec files. */
  specDirs: string[];
  /** Target number of parallel worker groups (>= 1). */
  workerCount: number;
  /**
   * Lists of spec paths (relative to `rootDir`, with or without leading `./`)
   * that must never execute concurrently. All existing specs in each exclusive
   * list are pinned into the same sequential worker group in the given order.
   */
  exclusiveGroups?: string[][];
  /**
   * Optional relative weight hints (e.g. approximate duration in seconds) used
   * by LPT bin-packing so heavy specs start first and workers finish evenly.
   * Specs not listed receive a default weight.
   */
  weights?: Record<string, number>;
}

const DEFAULT_WEIGHT = 3;

function normalizeRelPath(p: string): string {
  const cleaned = p.replace(/\\/g, '/').replace(/^\.\//, '');
  return `./${cleaned}`;
}

function discoverSpecsInDir(rootDir: string, relDir: string, out: string[]) {
  const absDir = join(rootDir, relDir);
  if (!existsSync(absDir)) return;
  const entries = readdirSync(absDir, {withFileTypes: true}).sort((a, b) =>
    a.name.localeCompare(b.name)
  );
  for (const ent of entries) {
    const absPath = join(absDir, ent.name);
    if (ent.isDirectory()) {
      discoverSpecsInDir(rootDir, relative(rootDir, absPath), out);
    } else if (ent.isFile() && ent.name.endsWith('.ts')) {
      out.push(normalizeRelPath(relative(rootDir, absPath)));
    }
  }
}

/**
 * Determine headless Chrome worker concurrency.
 * Honors `E2E_MAX_INSTANCES` when set (e.g. `E2E_MAX_INSTANCES=1` for serial
 * debugging); otherwise scales with CPU count up to `defaultMax` (default 4).
 */
export function getHeadlessMaxInstances(defaultMax = 4): number {
  const raw = process.env.E2E_MAX_INSTANCES;
  if (raw) {
    const parsed = Number.parseInt(raw, 10);
    if (Number.isFinite(parsed) && parsed >= 1) {
      return parsed;
    }
  }
  const cpus = Math.max(1, os.cpus().length);
  return Math.max(1, Math.min(defaultMax, cpus));
}

/**
 * Discover all spec files under `specDirs` and pack them into up to
 * `workerCount` sequential worker groups while keeping every `exclusiveGroup`
 * together inside a single worker.
 */
export function buildSpecGroups(options: SpecGroupOptions): string[][] {
  const {
    rootDir,
    specDirs,
    workerCount,
    exclusiveGroups = [],
    weights = {},
  } = options;

  const discovered: string[] = [];
  for (const dir of specDirs) {
    discoverSpecsInDir(rootDir, dir, discovered);
  }
  const uniqueSpecs = [...new Set(discovered)];
  if (uniqueSpecs.length === 0) return [];

  const normalizedWeights = new Map<string, number>();
  for (const [k, v] of Object.entries(weights)) {
    normalizedWeights.set(normalizeRelPath(k), v);
  }
  const weightOf = (spec: string) =>
    normalizedWeights.get(spec) ?? DEFAULT_WEIGHT;

  const available = new Set(uniqueSpecs);
  const units: {specs: string[]; weight: number}[] = [];

  for (const rawGroup of exclusiveGroups) {
    const groupSpecs: string[] = [];
    for (const entry of rawGroup) {
      const norm = normalizeRelPath(entry);
      if (available.has(norm)) {
        available.delete(norm);
        groupSpecs.push(norm);
      }
    }
    if (groupSpecs.length > 0) {
      units.push({
        specs: groupSpecs,
        weight: groupSpecs.reduce((sum, s) => sum + weightOf(s), 0),
      });
    }
  }

  for (const spec of available) {
    units.push({specs: [spec], weight: weightOf(spec)});
  }

  const binCount = Math.max(1, Math.min(workerCount, units.length));
  if (binCount === 1) {
    return [units.flatMap(u => u.specs)];
  }

  // LPT (Longest Processing Time first): assign heaviest units first to the
  // lightest bin so parallel workers finish close together.
  units.sort(
    (a, b) => b.weight - a.weight || a.specs[0].localeCompare(b.specs[0])
  );

  const bins: {specs: string[]; load: number}[] = Array.from(
    {length: binCount},
    () => ({specs: [], load: 0})
  );

  for (const unit of units) {
    let bestIdx = 0;
    for (let i = 1; i < bins.length; i += 1) {
      if (bins[i].load < bins[bestIdx].load) {
        bestIdx = i;
      }
    }
    bins[bestIdx].specs.push(...unit.specs);
    bins[bestIdx].load += unit.weight;
  }

  return bins.map(b => b.specs).filter(g => g.length > 0);
}
