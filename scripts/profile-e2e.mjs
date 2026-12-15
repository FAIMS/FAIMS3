#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0

/**
 * Repeatable E2E benchmark and profiling harness for FAIMS3.
 *
 * Runs the headless WebdriverIO suites under CI-equivalent env settings
 * (`WDIO_LOG_LEVEL=warn`, `SCREENSHOT_MODE=all`), then parses WDIO JUnit XML
 * and `manifest.jsonl` artifacts to decompose wall time into:
 *   - Test body execution time (`manifest.jsonl` `kind: "result"`)
 *   - Spec hooks / setup time (`junit <testsuite time>` minus test body time)
 *   - Browser / ChromeDriver / worker / report lifecycle overhead (or effective
 *     parallel speedup when `maxInstances > 1`)
 *   - Screenshot counts and WebDriver command counts
 *
 * Usage:
 *   node scripts/profile-e2e.mjs [options]
 *
 * Options:
 *   --suite=ci|smoke|web|app     Suite to run (default: ci)
 *   --runs=N                     Number of iterations (default: 1)
 *   --screenshot-mode=<mode>     SCREENSHOT_MODE env (default: all)
 *   --wdio-log-level=<level>     WDIO_LOG_LEVEL env (default: warn)
 *   --spec=<path>                Run a single spec (requires --suite=smoke|web|app)
 *   --label=<name>               Label for saved JSON result
 *   --out-dir=<path>             Output dir (default: /tmp/faims3-e2e-bench)
 *   --compare=<path>             Compare current run against a baseline JSON file
 *   --top=N                      Number of slowest specs/tests to show (default: 20)
 *   --skip-health-check          Skip HTTP health checks for couchdb/api/app/web
 *   --quiet                      Suppress child WDIO stdout (still prints summary)
 */

import {spawn} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {performance} from 'node:perf_hooks';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const E2E_DIR = path.join(REPO_ROOT, 'e2e');
const ARTIFACTS_DIR = path.join(E2E_DIR, 'artifacts');

const SUITE_CONFIGS = {
  smoke: {
    script: 'test:e2e:headless:smoke',
    conf: 'wdio.headless.smoke.conf.ts',
  },
  web: {
    script: 'test:e2e:headless:web',
    conf: 'wdio.headless.web.conf.ts',
  },
  app: {
    script: 'test:e2e:headless:app',
    conf: 'wdio.headless.conf.ts',
  },
  ci: {
    script: 'test:e2e:headless:ci',
    conf: null,
  },
};

function parseArgs(argv) {
  const opts = {
    suite: 'ci',
    runs: 1,
    screenshotMode: process.env.SCREENSHOT_MODE || 'all',
    wdioLogLevel: process.env.WDIO_LOG_LEVEL || 'warn',
    spec: null,
    label: null,
    outDir: '/tmp/faims3-e2e-bench',
    compare: null,
    top: 20,
    skipHealthCheck: false,
    quiet: false,
  };

  for (const arg of argv) {
    if (arg === '--quiet') opts.quiet = true;
    else if (arg === '--skip-health-check') opts.skipHealthCheck = true;
    else if (arg.startsWith('--suite=')) opts.suite = arg.slice(8);
    else if (arg.startsWith('--runs='))
      opts.runs = Math.max(1, Number(arg.slice(7)));
    else if (arg.startsWith('--screenshot-mode='))
      opts.screenshotMode = arg.slice(18);
    else if (arg.startsWith('--wdio-log-level='))
      opts.wdioLogLevel = arg.slice(17);
    else if (arg.startsWith('--spec=')) opts.spec = arg.slice(7);
    else if (arg.startsWith('--label=')) opts.label = arg.slice(8);
    else if (arg.startsWith('--out-dir=')) opts.outDir = arg.slice(10);
    else if (arg.startsWith('--compare=')) opts.compare = arg.slice(10);
    else if (arg.startsWith('--top='))
      opts.top = Math.max(1, Number(arg.slice(6)));
    else if (arg === '--help' || arg === '-h') {
      console.log(
        'Usage: node scripts/profile-e2e.mjs [--suite=ci|smoke|web|app] [--runs=N] [--screenshot-mode=all|docs|fail|off] [--spec=path] [--label=name] [--compare=baseline.json] [--top=N] [--quiet]'
      );
      process.exit(0);
    } else {
      console.error(`Unknown argument: ${arg}`);
      process.exit(1);
    }
  }

  if (!SUITE_CONFIGS[opts.suite]) {
    console.error(
      `Invalid --suite=${opts.suite}. Expected one of: ${Object.keys(SUITE_CONFIGS).join(', ')}`
    );
    process.exit(1);
  }
  if (opts.spec && opts.suite === 'ci') {
    console.error('--spec requires --suite=smoke, web, or app (not ci).');
    process.exit(1);
  }
  return opts;
}

function fmtSec(ms) {
  if (ms === null || ms === undefined || Number.isNaN(ms)) return 'n/a';
  return `${(ms / 1000).toFixed(2)}s`;
}

function fmtDelta(baseMs, currMs) {
  if (!baseMs || !currMs) return 'n/a';
  const diffMs = currMs - baseMs;
  const pct = (diffMs / baseMs) * 100;
  const speedup = baseMs / currMs;
  const sign = diffMs > 0 ? '+' : '';
  return `${sign}${(diffMs / 1000).toFixed(2)}s (${sign}${pct.toFixed(1)}%, ${speedup.toFixed(2)}x)`;
}

function median(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[mid - 1] + sorted[mid]) / 2
    : sorted[mid];
}

async function checkStackHealth() {
  const endpoints = [
    {name: 'couchdb', url: 'http://localhost:5984/_up'},
    {name: 'api', url: 'http://localhost:8080/login'},
    {name: 'app', url: 'http://localhost:3000'},
    {name: 'web', url: 'http://localhost:3001'},
  ];
  const failures = [];
  for (const ep of endpoints) {
    try {
      const res = await fetch(ep.url, {signal: AbortSignal.timeout(4000)});
      if (!res.ok) {
        failures.push(`${ep.name} (${ep.url}) returned HTTP ${res.status}`);
      }
    } catch (err) {
      failures.push(`${ep.name} (${ep.url}) unreachable: ${err.message}`);
    }
  }
  if (failures.length > 0) {
    console.error('E2E stack health check failed:');
    for (const f of failures) console.error(`  - ${f}`);
    process.exit(1);
  }
}

function snapshotArtifactRunDirs() {
  if (!fs.existsSync(ARTIFACTS_DIR)) return new Set();
  return new Set(
    fs
      .readdirSync(ARTIFACTS_DIR, {withFileTypes: true})
      .filter(d => d.isDirectory() && !d.name.startsWith('_pending-'))
      .map(d => d.name)
  );
}

function normalizeSpecPath(raw) {
  if (!raw) return 'unknown';
  const cleaned = raw.replace(/^file:\/\//, '').replace(/\\/g, '/');
  const idx = cleaned.indexOf('test/specs/');
  return idx >= 0 ? cleaned.slice(idx + 'test/specs/'.length) : cleaned;
}

function parseJunitXmlFile(xmlPath) {
  const xml = fs.readFileSync(xmlPath, 'utf8');
  const suites = [];

  const suiteRe = /<testsuite\b([^>]*)>([\s\S]*?)<\/testsuite>/g;
  let match;
  while ((match = suiteRe.exec(xml)) !== null) {
    const attrs = match[1];
    const body = match[2];
    const getAttr = name => {
      const m = attrs.match(new RegExp(`\\b${name}="([^"]*)"`));
      return m ? m[1] : null;
    };
    const fileProp = body.match(/<property\s+name="file"\s+value="([^"]*)"/);
    const suiteNameProp = body.match(
      /<property\s+name="suiteName"\s+value="([^"]*)"/
    );
    const timeSec = Number(getAttr('time') || 0);
    const tests = Number(getAttr('tests') || 0);
    const failures = Number(getAttr('failures') || 0);
    const errors = Number(getAttr('errors') || 0);
    const skipped = Number(getAttr('skipped') || 0);

    // Count WebDriver commands recorded in system-out CDATA blocks.
    let commandsTotal = 0;
    let commandsScreenshot = 0;
    let commandsElement = 0;
    let commandsExecute = 0;
    let commandsUrl = 0;
    const cmdRe = /^COMMAND:\s+(GET|POST|DELETE)\s+(\S+)/gm;
    let cmdMatch;
    while ((cmdMatch = cmdRe.exec(body)) !== null) {
      commandsTotal += 1;
      const endpoint = cmdMatch[2];
      if (endpoint.endsWith('/screenshot')) commandsScreenshot += 1;
      else if (endpoint.endsWith('/element') || endpoint.endsWith('/elements'))
        commandsElement += 1;
      else if (endpoint.includes('/execute/')) commandsExecute += 1;
      else if (endpoint.endsWith('/url')) commandsUrl += 1;
    }

    suites.push({
      file: normalizeSpecPath(fileProp ? fileProp[1] : getAttr('name')),
      suiteName: suiteNameProp ? suiteNameProp[1] : getAttr('name') || '',
      timeMs: Math.round(timeSec * 1000),
      tests,
      failures,
      errors,
      skipped,
      commands: {
        total: commandsTotal,
        screenshot: commandsScreenshot,
        element: commandsElement,
        execute: commandsExecute,
        url: commandsUrl,
      },
    });
  }

  return suites;
}

function parseArtifactRunDir(runId) {
  const runDir = path.join(ARTIFACTS_DIR, runId);
  // Run ID format: YYYYMMDDTHHMMSSZ-<suite>-<hex>
  const suiteMatch = runId.match(/^\d{8}T\d{6}Z-([a-z0-9_-]+)-[0-9a-f]+$/i);
  const suite = suiteMatch ? suiteMatch[1] : 'unknown';

  const manifestPath = path.join(runDir, 'manifest.jsonl');
  const testResults = [];
  const screenshotsBySpec = new Map();
  const screenshotsByTest = new Map();
  let screenshotCounts = {step: 0, docs: 0, failure: 0, total: 0};
  let firstEntryTs = null;
  let lastEntryTs = null;

  if (fs.existsSync(manifestPath)) {
    const lines = fs
      .readFileSync(manifestPath, 'utf8')
      .split('\n')
      .filter(Boolean);
    for (const line of lines) {
      let entry;
      try {
        entry = JSON.parse(line);
      } catch {
        continue;
      }
      if (entry.timestamp) {
        const ts = Date.parse(entry.timestamp);
        if (!Number.isNaN(ts)) {
          if (firstEntryTs === null || ts < firstEntryTs) firstEntryTs = ts;
          if (lastEntryTs === null || ts > lastEntryTs) lastEntryTs = ts;
        }
      }
      const spec = normalizeSpecPath(entry.spec);
      if (entry.kind === 'result') {
        testResults.push({
          suite,
          spec,
          test: entry.test || '',
          passed: Boolean(entry.passed),
          durationMs:
            typeof entry.durationMs === 'number' ? entry.durationMs : 0,
          error: entry.error || undefined,
        });
      } else if (
        entry.kind === 'step' ||
        entry.kind === 'docs' ||
        entry.kind === 'failure'
      ) {
        screenshotCounts[entry.kind] += 1;
        screenshotCounts.total += 1;
        screenshotsBySpec.set(spec, (screenshotsBySpec.get(spec) || 0) + 1);
        const testKey = `${spec}::${entry.test || ''}`;
        screenshotsByTest.set(
          testKey,
          (screenshotsByTest.get(testKey) || 0) + 1
        );
      }
    }
  }

  // Parse all JUnit XML files for per-spec timing (includes before/after hooks)
  const junitDir = path.join(runDir, 'junit');
  const specMap = new Map();

  if (fs.existsSync(junitDir)) {
    for (const name of fs.readdirSync(junitDir).sort()) {
      if (!name.endsWith('.xml')) continue;
      const xmlSuites = parseJunitXmlFile(path.join(junitDir, name));
      for (const s of xmlSuites) {
        const existing = specMap.get(s.file) || {
          suite,
          spec: s.file,
          junitTimeMs: 0,
          testBodyMs: 0,
          tests: 0,
          passed: 0,
          failed: 0,
          skipped: 0,
          screenshots: 0,
          commands: {total: 0, screenshot: 0, element: 0, execute: 0, url: 0},
        };
        existing.junitTimeMs += s.timeMs;
        existing.tests += s.tests;
        existing.failed += s.failures + s.errors;
        existing.skipped += s.skipped;
        existing.commands.total += s.commands.total;
        existing.commands.screenshot += s.commands.screenshot;
        existing.commands.element += s.commands.element;
        existing.commands.execute += s.commands.execute;
        existing.commands.url += s.commands.url;
        specMap.set(s.file, existing);
      }
    }
  }

  // Merge manifest test-body timings and screenshot counts into specMap
  for (const t of testResults) {
    const existing = specMap.get(t.spec) || {
      suite,
      spec: t.spec,
      junitTimeMs: 0,
      testBodyMs: 0,
      tests: 0,
      passed: 0,
      failed: 0,
      skipped: 0,
      screenshots: 0,
      commands: {total: 0, screenshot: 0, element: 0, execute: 0, url: 0},
    };
    existing.testBodyMs += t.durationMs;
    if (t.passed) existing.passed += 1;
    else existing.failed = Math.max(existing.failed, 1);
    specMap.set(t.spec, existing);
  }

  const specs = [...specMap.values()].map(s => {
    const screenshots = screenshotsBySpec.get(s.spec) || 0;
    // Derive passed count if JUnit had tests without manifest results
    const passed = s.passed || Math.max(0, s.tests - s.failed - s.skipped);
    const hooksMs = Math.max(0, s.junitTimeMs - s.testBodyMs);
    return {...s, passed, hooksMs, screenshots};
  });

  const enrichedTests = testResults.map(t => ({
    ...t,
    screenshots: screenshotsByTest.get(`${t.spec}::${t.test}`) || 0,
  }));

  const sumJunitMs = specs.reduce((acc, s) => acc + s.junitTimeMs, 0);
  const sumTestBodyMs = specs.reduce((acc, s) => acc + s.testBodyMs, 0);
  const sumHooksMs = specs.reduce((acc, s) => acc + s.hooksMs, 0);
  const totalTests = specs.reduce((acc, s) => acc + s.tests, 0);
  const totalPassed = specs.reduce((acc, s) => acc + s.passed, 0);
  const totalFailed = specs.reduce((acc, s) => acc + s.failed, 0);
  const totalSkipped = specs.reduce((acc, s) => acc + s.skipped, 0);
  const totalCommands = specs.reduce(
    (acc, s) => ({
      total: acc.total + s.commands.total,
      screenshot: acc.screenshot + s.commands.screenshot,
      element: acc.element + s.commands.element,
      execute: acc.execute + s.commands.execute,
      url: acc.url + s.commands.url,
    }),
    {total: 0, screenshot: 0, element: 0, execute: 0, url: 0}
  );

  return {
    runId,
    suite,
    specCount: specs.length,
    tests: totalTests,
    passed: totalPassed,
    failed: totalFailed,
    skipped: totalSkipped,
    sumJunitMs,
    sumTestBodyMs,
    sumHooksMs,
    manifestSpanMs:
      firstEntryTs !== null && lastEntryTs !== null
        ? lastEntryTs - firstEntryTs
        : 0,
    screenshots: screenshotCounts,
    commands: totalCommands,
    specs,
    testResults: enrichedTests,
  };
}

function parseWdioSuiteDurationsFromOutput(stdout) {
  // WDIO prints:
  //   [e2e] artifact run <runId> (suite=<suite>)
  //   ...
  //   Spec Files:  5 passed, 5 total (100% completed) in 00:00:18
  //   [e2e] wrote artifacts for run <runId> (exit 0) ...
  const suiteWallByRunId = new Map();
  let currentRunId = null;

  for (const line of stdout.split('\n')) {
    const startMatch = line.match(
      /\[e2e\] artifact run (\S+) \(suite=([^)]+)\)/
    );
    if (startMatch) {
      currentRunId = startMatch[1];
    }
    const wdioWall = line.match(/Spec Files:\s+.*in (\d{2}):(\d{2}):(\d{2})/);
    if (wdioWall && currentRunId) {
      const sec =
        Number(wdioWall[1]) * 3600 +
        Number(wdioWall[2]) * 60 +
        Number(wdioWall[3]);
      suiteWallByRunId.set(currentRunId, sec * 1000);
    }
  }
  return suiteWallByRunId;
}

function runCommand(cmd, args, {cwd, env, quiet}) {
  return new Promise(resolve => {
    const t0 = performance.now();
    const child = spawn(cmd, args, {
      cwd,
      env: {...process.env, ...env},
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => {
      const str = chunk.toString();
      stdout += str;
      if (!quiet) process.stdout.write(str);
    });
    child.stderr.on('data', chunk => {
      const str = chunk.toString();
      stderr += str;
      if (!quiet) process.stderr.write(str);
    });
    child.on('close', code => {
      resolve({
        exitCode: code ?? 1,
        wallMs: Math.round(performance.now() - t0),
        stdout,
        stderr,
      });
    });
  });
}

async function runSingleIteration(opts) {
  const beforeRuns = snapshotArtifactRunDirs();
  const cfg = SUITE_CONFIGS[opts.suite];

  let cmd = 'pnpm';
  let args;
  if (opts.spec) {
    args = [
      '--filter=@faims3/e2e',
      'exec',
      'wdio',
      'run',
      cfg.conf,
      '--spec',
      opts.spec,
    ];
  } else {
    args = ['--filter=@faims3/e2e', 'run', cfg.script];
  }

  const env = {
    WDIO_LOG_LEVEL: opts.wdioLogLevel,
    SCREENSHOT_MODE: opts.screenshotMode,
    CI: 'true',
  };

  const res = await runCommand(cmd, args, {
    cwd: REPO_ROOT,
    env,
    quiet: opts.quiet,
  });

  const afterRuns = snapshotArtifactRunDirs();
  const newRunIds = [...afterRuns].filter(id => !beforeRuns.has(id)).sort();

  const wdioWallByRunId = parseWdioSuiteDurationsFromOutput(res.stdout);

  // Also parse exact worker timestamps if printed by our harness
  const suites = newRunIds.map(runId => {
    const parsed = parseArtifactRunDir(runId);
    const wdioReportedMs = wdioWallByRunId.get(runId) ?? null;
    return {
      ...parsed,
      wdioReportedMs,
    };
  });

  const allSpecs = suites.flatMap(s => s.specs);
  const allTests = suites.flatMap(s => s.testResults);

  const totals = {
    wallMs: res.wallMs,
    exitCode: res.exitCode,
    suiteCount: suites.length,
    specCount: allSpecs.length,
    tests: suites.reduce((a, s) => a + s.tests, 0),
    passed: suites.reduce((a, s) => a + s.passed, 0),
    failed: suites.reduce((a, s) => a + s.failed, 0),
    skipped: suites.reduce((a, s) => a + s.skipped, 0),
    sumJunitMs: suites.reduce((a, s) => a + s.sumJunitMs, 0),
    sumTestBodyMs: suites.reduce((a, s) => a + s.sumTestBodyMs, 0),
    sumHooksMs: suites.reduce((a, s) => a + s.sumHooksMs, 0),
    lifecycleOverheadMs:
      res.wallMs - suites.reduce((a, s) => a + s.sumJunitMs, 0),
    effectiveParallelism:
      res.wallMs > 0
        ? Number(
            (suites.reduce((a, s) => a + s.sumJunitMs, 0) / res.wallMs).toFixed(
              2
            )
          )
        : 0,
    screenshots: suites.reduce(
      (a, s) => ({
        step: a.step + s.screenshots.step,
        docs: a.docs + s.screenshots.docs,
        failure: a.failure + s.screenshots.failure,
        total: a.total + s.screenshots.total,
      }),
      {step: 0, docs: 0, failure: 0, total: 0}
    ),
    commands: suites.reduce(
      (a, s) => ({
        total: a.total + s.commands.total,
        screenshot: a.screenshot + s.commands.screenshot,
        element: a.element + s.commands.element,
        execute: a.execute + s.commands.execute,
        url: a.url + s.commands.url,
      }),
      {total: 0, screenshot: 0, element: 0, execute: 0, url: 0}
    ),
  };

  return {
    totals,
    suites: suites.map(
      ({specs: _specs, testResults: _testResults, ...rest}) => rest
    ),
    specs: allSpecs.sort((a, b) => b.junitTimeMs - a.junitTimeMs),
    tests: allTests.sort((a, b) => b.durationMs - a.durationMs),
  };
}

function printSummary(report, opts, baseline) {
  const {summary, iterations} = report;
  const last = iterations[iterations.length - 1];

  console.log('\n============================================================');
  console.log(
    `E2E BENCHMARK SUMMARY (suite=${opts.suite}, runs=${opts.runs}, screenshots=${opts.screenshotMode})`
  );
  console.log('============================================================');
  console.log(
    `Wall time (median): ${fmtSec(summary.medianWallMs)}  (min ${fmtSec(summary.minWallMs)}, max ${fmtSec(summary.maxWallMs)})`
  );
  if (baseline) {
    console.log(
      `vs baseline:        ${fmtDelta(baseline.summary.medianWallMs, summary.medianWallMs)}`
    );
  }
  console.log(
    `Specs / Tests:      ${last.totals.specCount} specs, ${last.totals.tests} tests (${last.totals.passed} passed, ${last.totals.failed} failed, ${last.totals.skipped} skipped), exit=${last.totals.exitCode}`
  );
  console.log('------------------------------------------------------------');
  console.log('Time Decomposition (latest run):');
  console.log(`  Wall clock total:          ${fmtSec(last.totals.wallMs)}`);
  console.log(
    `  Sum of JUnit spec times:   ${fmtSec(last.totals.sumJunitMs)}  (effective ratio vs wall: ${last.totals.effectiveParallelism}x)`
  );
  console.log(
    `    ├─ Test bodies (it):     ${fmtSec(last.totals.sumTestBodyMs)}`
  );
  console.log(`    └─ Hooks/setup (before): ${fmtSec(last.totals.sumHooksMs)}`);
  console.log(
    `  Wall - Sum(JUnit):         ${fmtSec(last.totals.lifecycleOverheadMs)}  (positive = browser/driver/WDIO startup+teardown+report overhead; negative = parallel overlap)`
  );
  console.log(
    `  Screenshots captured:      ${last.totals.screenshots.total} (step=${last.totals.screenshots.step}, docs=${last.totals.screenshots.docs}, failure=${last.totals.screenshots.failure})`
  );
  console.log(
    `  WebDriver commands:        ${last.totals.commands.total} (element=${last.totals.commands.element}, execute=${last.totals.commands.execute}, url=${last.totals.commands.url}, screenshot=${last.totals.commands.screenshot})`
  );

  console.log('\nPer-Suite Breakdown:');
  console.log(
    '  Suite      | WDIO Wall | JUnit Sum | Test Body | Hooks    | Specs | Tests | Shots | Run ID'
  );
  console.log(
    '  -----------+-----------+-----------+-----------+----------+-------+-------+-------+------------------------------'
  );
  for (const s of last.suites) {
    console.log(
      `  ${s.suite.padEnd(10)} | ${(s.wdioReportedMs !== null ? fmtSec(s.wdioReportedMs) : 'n/a').padStart(9)} | ${fmtSec(s.sumJunitMs).padStart(9)} | ${fmtSec(s.sumTestBodyMs).padStart(9)} | ${fmtSec(s.sumHooksMs).padStart(8)} | ${String(s.specCount).padStart(5)} | ${String(s.tests).padStart(5)} | ${String(s.screenshots.total).padStart(5)} | ${s.runId}`
    );
  }

  console.log(`\nTop ${opts.top} Slowest Specs (by JUnit suite time):`);
  console.log('  JUnit   | Body    | Hooks   | Tests | Shots | Cmds  | Spec');
  console.log(
    '  --------+---------+---------+-------+-------+-------+----------------------------------------------'
  );
  for (const sp of last.specs.slice(0, opts.top)) {
    const failMark = sp.failed > 0 ? ' [FAIL]' : '';
    console.log(
      `  ${fmtSec(sp.junitTimeMs).padStart(7)} | ${fmtSec(sp.testBodyMs).padStart(7)} | ${fmtSec(sp.hooksMs).padStart(7)} | ${String(sp.tests).padStart(5)} | ${String(sp.screenshots).padStart(5)} | ${String(sp.commands.total).padStart(5)} | ${sp.spec}${failMark}`
    );
  }

  console.log(`\nTop ${Math.min(opts.top, 15)} Slowest Individual Tests:`);
  console.log('  Time    | Shots | Spec :: Test');
  console.log(
    '  --------+-------+--------------------------------------------------------------'
  );
  for (const t of last.tests.slice(0, Math.min(opts.top, 15))) {
    const failMark = t.passed ? '' : ' [FAIL]';
    console.log(
      `  ${fmtSec(t.durationMs).padStart(7)} | ${String(t.screenshots).padStart(5)} | ${t.spec} :: ${t.test}${failMark}`
    );
  }

  if (baseline) {
    const baseSpecs = new Map(
      (baseline.iterations[baseline.iterations.length - 1]?.specs || []).map(
        s => [s.spec, s]
      )
    );
    const diffs = [];
    for (const sp of last.specs) {
      const b = baseSpecs.get(sp.spec);
      if (b) {
        diffs.push({
          spec: sp.spec,
          baseMs: b.junitTimeMs,
          currMs: sp.junitTimeMs,
          deltaMs: sp.junitTimeMs - b.junitTimeMs,
        });
      }
    }
    diffs.sort((a, b) => a.deltaMs - b.deltaMs);
    console.log('\nBiggest Spec-Level Changes vs Baseline:');
    for (const d of diffs.slice(0, 10)) {
      console.log(
        `  ${d.spec.padEnd(46)} ${fmtSec(d.baseMs).padStart(7)} -> ${fmtSec(d.currMs).padStart(7)}  ${fmtDelta(d.baseMs, d.currMs)}`
      );
    }
  }
  console.log('============================================================\n');
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!opts.skipHealthCheck) {
    await checkStackHealth();
  }

  let baseline = null;
  if (opts.compare) {
    baseline = JSON.parse(fs.readFileSync(opts.compare, 'utf8'));
  }

  const iterations = [];
  for (let i = 0; i < opts.runs; i += 1) {
    if (opts.runs > 1) {
      console.log(`\n--- E2E Benchmark Run ${i + 1}/${opts.runs} ---`);
    }
    iterations.push(await runSingleIteration(opts));
  }

  const wallTimes = iterations.map(it => it.totals.wallMs);
  const summary = {
    medianWallMs: Math.round(median(wallTimes)),
    minWallMs: Math.min(...wallTimes),
    maxWallMs: Math.max(...wallTimes),
    allPassed: iterations.every(
      it => it.totals.exitCode === 0 && it.totals.failed === 0
    ),
  };

  const report = {
    timestamp: new Date().toISOString(),
    label: opts.label || opts.suite,
    suite: opts.suite,
    screenshotMode: opts.screenshotMode,
    wdioLogLevel: opts.wdioLogLevel,
    host: {
      cpus: os.cpus().length,
      memGb: Math.round(os.totalmem() / 1024 ** 3),
      node: process.version,
    },
    summary,
    iterations,
  };

  fs.mkdirSync(opts.outDir, {recursive: true});
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const safeLabel = (opts.label || opts.suite).replace(/[^a-z0-9_-]+/gi, '-');
  const outPath = path.join(opts.outDir, `${stamp}-${safeLabel}.json`);
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2));

  printSummary(report, opts, baseline);
  console.log(`Saved benchmark JSON: ${outPath}`);

  if (!summary.allPassed) {
    process.exitCode = 1;
  }
}

await main();
