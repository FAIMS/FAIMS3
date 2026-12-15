#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0

/**
 * Repeatable unit-test timing, counting, and profiling harness for FAIMS3.
 *
 * Usage:
 *   node scripts/profile-tests.mjs [options]
 *
 * Options:
 *   --mode=packages|ci|both     Execution mode (default: both)
 *   --pkg=<id[,id...]>          Filter packages: api,app,web,data-model,forms,build-config,infra-aws-cdk
 *   --runs=N                    Number of iterations (default: 1)
 *   --profile                   Capture per-file & per-test timings via JSON reporters
 *   --cpu-prof                  Enable Node/Vitest CPU profiling (writes profiles under --out-dir)
 *   --include-web               Include @faims3/web in the CI turbo run
 *   --label=<name>              Label for saved JSON result
 *   --out-dir=<path>            Directory for JSON results & profiles (default: /tmp/faims3-test-bench)
 *   --compare=<path>            Compare current results against a baseline JSON file
 *   --top=N                     Number of slowest files/tests to print in profile mode (default: 15)
 *   --quiet                     Suppress child test output (still logs summary)
 */

import {spawn} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {performance} from 'node:perf_hooks';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');

const PACKAGES = [
  {
    id: 'api',
    filter: '@faims3/api',
    dir: path.join(REPO_ROOT, 'api'),
    runner: 'vitest',
    inCi: true,
    runCmd: ['pnpm', '--filter=@faims3/api', 'run', 'test'],
    profileCmd: jsonPath => [
      'pnpm',
      '--filter=@faims3/api',
      'exec',
      'env-cmd',
      '-f',
      '.env',
      'cross-env',
      'NODE_ENV=test',
      'vitest',
      'run',
      '--reporter=json',
      `--outputFile=${jsonPath}`,
    ],
  },
  {
    id: 'data-model',
    filter: '@faims3/data-model',
    dir: path.join(REPO_ROOT, 'library/data-model'),
    runner: 'jest',
    inCi: true,
    runCmd: ['pnpm', '--filter=@faims3/data-model', 'run', 'test'],
    profileCmd: jsonPath => [
      'pnpm',
      '--filter=@faims3/data-model',
      'exec',
      'jest',
      '--json',
      `--outputFile=${jsonPath}`,
    ],
  },
  {
    id: 'app',
    filter: '@faims3/app',
    dir: path.join(REPO_ROOT, 'app'),
    runner: 'vitest',
    inCi: true,
    runCmd: ['pnpm', '--filter=@faims3/app', 'run', 'test'],
    profileCmd: jsonPath => [
      'pnpm',
      '--filter=@faims3/app',
      'exec',
      'vitest',
      'run',
      '--reporter=json',
      `--outputFile=${jsonPath}`,
    ],
  },
  {
    id: 'forms',
    filter: '@faims3/forms',
    dir: path.join(REPO_ROOT, 'library/forms'),
    runner: 'vitest',
    inCi: true,
    runCmd: ['pnpm', '--filter=@faims3/forms', 'run', 'test'],
    profileCmd: jsonPath => [
      'pnpm',
      '--filter=@faims3/forms',
      'exec',
      'vitest',
      'run',
      '--reporter=json',
      `--outputFile=${jsonPath}`,
    ],
  },
  {
    id: 'build-config',
    filter: '@faims3/build-config',
    dir: path.join(REPO_ROOT, 'library/build-config'),
    runner: 'node-test',
    inCi: true,
    runCmd: ['pnpm', '--filter=@faims3/build-config', 'run', 'test'],
    profileCmd: null,
  },
  {
    id: 'infra-aws-cdk',
    filter: '@faims3/infra-aws-cdk',
    dir: path.join(REPO_ROOT, 'infrastructure/aws-cdk'),
    runner: 'jest',
    inCi: true,
    runCmd: ['pnpm', '--filter=@faims3/infra-aws-cdk', 'run', 'test'],
    profileCmd: jsonPath => [
      'pnpm',
      '--filter=@faims3/infra-aws-cdk',
      'exec',
      'jest',
      '--json',
      `--outputFile=${jsonPath}`,
    ],
  },
  {
    id: 'web',
    filter: '@faims3/web',
    dir: path.join(REPO_ROOT, 'web'),
    runner: 'vitest',
    inCi: false,
    runCmd: ['pnpm', '--filter=@faims3/web', 'run', 'test'],
    profileCmd: jsonPath => [
      'pnpm',
      '--filter=@faims3/web',
      'exec',
      'vitest',
      'run',
      '--reporter=json',
      `--outputFile=${jsonPath}`,
    ],
  },
];

function parseArgs(argv) {
  const opts = {
    mode: 'both',
    pkgs: null,
    runs: 1,
    profile: false,
    cpuProf: false,
    includeWeb: false,
    label: 'run',
    outDir: '/tmp/faims3-test-bench',
    compare: null,
    top: 15,
    quiet: true,
  };
  for (const arg of argv) {
    if (arg.startsWith('--mode=')) opts.mode = arg.slice(7);
    else if (arg.startsWith('--pkg=')) opts.pkgs = arg.slice(6).split(',');
    else if (arg.startsWith('--runs=')) opts.runs = Number(arg.slice(7));
    else if (arg === '--profile') opts.profile = true;
    else if (arg === '--cpu-prof') {
      opts.cpuProf = true;
      opts.profile = true;
    } else if (arg === '--include-web') opts.includeWeb = true;
    else if (arg.startsWith('--label=')) opts.label = arg.slice(8);
    else if (arg.startsWith('--out-dir=')) opts.outDir = arg.slice(10);
    else if (arg.startsWith('--compare=')) opts.compare = arg.slice(10);
    else if (arg.startsWith('--top=')) opts.top = Number(arg.slice(6));
    else if (arg === '--verbose') opts.quiet = false;
    else if (arg === '--quiet') opts.quiet = true;
  }
  return opts;
}

function runCommand(cmd, args, {cwd = REPO_ROOT, env = {}, quiet = true} = {}) {
  return new Promise(resolve => {
    const start = performance.now();
    const child = spawn(cmd, args, {
      cwd,
      env: {...process.env, CI: 'true', ...env},
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => {
      const s = chunk.toString();
      stdout += s;
      if (!quiet) process.stdout.write(s);
    });
    child.stderr.on('data', chunk => {
      const s = chunk.toString();
      stderr += s;
      if (!quiet) process.stderr.write(s);
    });
    child.on('close', code => {
      const durationMs = performance.now() - start;
      resolve({
        exitCode: code ?? 1,
        durationMs,
        stdout,
        stderr,
        stdoutBytes: Buffer.byteLength(stdout),
        stderrBytes: Buffer.byteLength(stderr),
      });
    });
  });
}

function parseJsonReport(runner, jsonPath) {
  if (!fs.existsSync(jsonPath)) return null;
  const raw = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
  const files = [];
  const tests = [];
  for (const suite of raw.testResults ?? []) {
    const fileDurationMs =
      typeof suite.endTime === 'number' && typeof suite.startTime === 'number'
        ? Math.max(0, suite.endTime - suite.startTime)
        : 0;
    const relPath = path.relative(REPO_ROOT, suite.name || '');
    files.push({
      file: relPath,
      durationMs: fileDurationMs,
      numTests: (suite.assertionResults ?? []).length,
      status: suite.status,
    });
    for (const t of suite.assertionResults ?? []) {
      tests.push({
        file: relPath,
        name: t.fullName || t.title,
        durationMs: t.duration ?? 0,
        status: t.status,
      });
    }
  }
  files.sort((a, b) => b.durationMs - a.durationMs);
  tests.sort((a, b) => b.durationMs - a.durationMs);

  return {
    runner,
    numTotalTestSuites: raw.numTotalTestSuites ?? files.length,
    numPassedTestSuites: raw.numPassedTestSuites ?? 0,
    numFailedTestSuites: raw.numFailedTestSuites ?? 0,
    numTotalTests: raw.numTotalTests ?? tests.length,
    numPassedTests: raw.numPassedTests ?? 0,
    numFailedTests: raw.numFailedTests ?? 0,
    numPendingTests: (raw.numPendingTests ?? 0) + (raw.numTodoTests ?? 0),
    files,
    tests,
  };
}

function parseNodeTestOutput(stdout) {
  const get = key => {
    const m = stdout.match(new RegExp(`(?:ℹ|#)\\s*${key}\\s+(\\d+)`));
    return m ? Number(m[1]) : null;
  };
  const total = get('tests');
  const pass = get('pass');
  const fail = get('fail');
  const skipped = (get('skipped') ?? 0) + (get('todo') ?? 0);
  if (total === null) return null;
  return {
    runner: 'node-test',
    numTotalTestSuites: get('suites') ?? 0,
    numPassedTestSuites: 0,
    numFailedTestSuites: 0,
    numTotalTests: total,
    numPassedTests: pass ?? 0,
    numFailedTests: fail ?? 0,
    numPendingTests: skipped,
    files: [],
    tests: [],
  };
}

function parseVitestOrJestCountsFromStdout(stdout, stderr) {
  const text = `${stdout}\n${stderr}`;
  // Vitest summary: "Test Files  88 passed (88)" and "Tests  1000 passed (1000)"
  const vfFiles = text.match(/Test Files\s+.*?(\d+)\s+passed.*?\((\d+)\)/);
  const vfTests = text.match(/\bTests\s+.*?(\d+)\s+passed.*?\((\d+)\)/);
  if (vfTests) {
    const skippedMatch = text.match(/\bTests\s+.*?(\d+)\s+skipped/);
    const failedMatch = text.match(/\bTests\s+.*?(\d+)\s+failed/);
    return {
      numTotalTestSuites: vfFiles ? Number(vfFiles[2]) : 0,
      numTotalTests: Number(vfTests[2]),
      numPassedTests: Number(vfTests[1]),
      numFailedTests: failedMatch ? Number(failedMatch[1]) : 0,
      numPendingTests: skippedMatch ? Number(skippedMatch[1]) : 0,
    };
  }
  // Jest summary: "Test Suites: 12 passed, 12 total" and "Tests: 300 passed, 300 total"
  const jSuites = text.match(/Test Suites:\s+.*?(\d+)\s+total/);
  const jTestsTotal = text.match(/Tests:\s+.*?(\d+)\s+total/);
  const jTestsPassed = text.match(/Tests:\s+.*?(\d+)\s+passed/);
  const jTestsFailed = text.match(/Tests:\s+.*?(\d+)\s+failed/);
  const jTestsSkipped = text.match(/Tests:\s+.*?(\d+)\s+skipped/);
  if (jTestsTotal) {
    return {
      numTotalTestSuites: jSuites ? Number(jSuites[1]) : 0,
      numTotalTests: Number(jTestsTotal[1]),
      numPassedTests: jTestsPassed ? Number(jTestsPassed[1]) : 0,
      numFailedTests: jTestsFailed ? Number(jTestsFailed[1]) : 0,
      numPendingTests: jTestsSkipped ? Number(jTestsSkipped[1]) : 0,
    };
  }
  return null;
}

function fmtSec(ms) {
  return `${(ms / 1000).toFixed(2)}s`;
}

function fmtBytes(bytes) {
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)}MB`;
}

async function runSingleIteration(opts, iterIdx, runDir) {
  const selectedPkgs = opts.pkgs
    ? PACKAGES.filter(p => opts.pkgs.includes(p.id))
    : PACKAGES;

  const iterationResult = {
    iteration: iterIdx + 1,
    packages: {},
    packagesSumMs: 0,
    ciTurbo: null,
    allPassed: true,
  };

  if (opts.mode === 'packages' || opts.mode === 'both') {
    for (const pkg of selectedPkgs) {
      const jsonPath = path.join(runDir, `${pkg.id}-iter${iterIdx + 1}.json`);
      let cmdArgs;
      let env = {};
      if (opts.profile && pkg.profileCmd) {
        cmdArgs = pkg.profileCmd(jsonPath);
        if (opts.cpuProf && pkg.runner === 'vitest') {
          const profDir = path.join(runDir, `cpuprof-${pkg.id}`);
          fs.mkdirSync(profDir, {recursive: true});
          cmdArgs = [
            ...cmdArgs,
            '--poolOptions.forks.execArgv=--cpu-prof',
            `--poolOptions.forks.execArgv=--cpu-prof-dir=${profDir}`,
          ];
        }
        if (pkg.id === 'data-model') {
          env = {NODE_ENV: 'test'};
        }
      } else {
        cmdArgs = pkg.runCmd;
      }

      process.stdout.write(
        `  [iter ${iterIdx + 1}] running ${pkg.id}${opts.profile && pkg.profileCmd ? ' (profile)' : ''}... `
      );
      const res = await runCommand(cmdArgs[0], cmdArgs.slice(1), {
        cwd: REPO_ROOT,
        env,
        quiet: opts.quiet,
      });

      let parsed = null;
      if (opts.profile && pkg.profileCmd) {
        parsed = parseJsonReport(pkg.runner, jsonPath);
      } else if (pkg.runner === 'node-test') {
        parsed = parseNodeTestOutput(res.stdout);
      } else {
        const counts = parseVitestOrJestCountsFromStdout(
          res.stdout,
          res.stderr
        );
        if (counts) {
          parsed = {runner: pkg.runner, ...counts, files: [], tests: []};
        }
      }

      // Also run actual package script timing if we ran profileCmd, OR note the difference.
      let scriptDurationMs = res.durationMs;
      let scriptExitCode = res.exitCode;
      let scriptStdoutBytes = res.stdoutBytes;
      let scriptStderrBytes = res.stderrBytes;
      if (opts.profile && pkg.profileCmd) {
        // Measure the real `pnpm --filter=... run test` too so pre/post scripts (like app pretest/posttest) are captured!
        const realRes = await runCommand(pkg.runCmd[0], pkg.runCmd.slice(1), {
          cwd: REPO_ROOT,
          quiet: opts.quiet,
        });
        scriptDurationMs = realRes.durationMs;
        scriptExitCode = realRes.exitCode;
        scriptStdoutBytes = realRes.stdoutBytes;
        scriptStderrBytes = realRes.stderrBytes;
      }

      const passed = res.exitCode === 0 && scriptExitCode === 0;
      if (!passed) iterationResult.allPassed = false;

      iterationResult.packages[pkg.id] = {
        filter: pkg.filter,
        inCi: pkg.inCi,
        exitCode: scriptExitCode,
        durationMs: scriptDurationMs,
        profileDurationMs: res.durationMs,
        stdoutBytes: scriptStdoutBytes,
        stderrBytes: scriptStderrBytes,
        summary: parsed
          ? {
              suites: parsed.numTotalTestSuites,
              total: parsed.numTotalTests,
              passed: parsed.numPassedTests,
              failed: parsed.numFailedTests,
              skipped: parsed.numPendingTests,
            }
          : null,
        slowestFiles: parsed ? parsed.files.slice(0, opts.top) : [],
        slowestTests: parsed ? parsed.tests.slice(0, opts.top) : [],
      };
      iterationResult.packagesSumMs += scriptDurationMs;

      const countStr = parsed
        ? `${parsed.numPassedTests}/${parsed.numTotalTests} tests (${parsed.numTotalTestSuites} files)`
        : 'counts n/a';
      const statusStr = passed ? 'PASS' : `FAIL(exit=${scriptExitCode})`;
      console.log(
        `${statusStr} in ${fmtSec(scriptDurationMs)} | ${countStr} | output ${fmtBytes(scriptStdoutBytes + scriptStderrBytes)}`
      );
      if (!passed) {
        const tail = `${res.stdout}\n${res.stderr}`.slice(-2000);
        console.error(`--- failure tail for ${pkg.id} ---\n${tail}\n---`);
      }
    }
  }

  if (opts.mode === 'ci' || opts.mode === 'both') {
    const ciPkgs = PACKAGES.filter(p => p.inCi || opts.includeWeb);
    const filterArgs = ciPkgs.map(p => `--filter=${p.filter}`);
    // Clear turbo cache only via --force so we measure real test execution, while build outputs remain built
    const turboArgs = [
      'turbo',
      'run',
      'test',
      '--only',
      '--force',
      ...filterArgs,
    ];
    process.stdout.write(
      `  [iter ${iterIdx + 1}] running CI turbo (${ciPkgs.length} pkgs)... `
    );
    const res = await runCommand('npx', turboArgs, {
      cwd: REPO_ROOT,
      quiet: opts.quiet,
    });
    const passed = res.exitCode === 0;
    if (!passed) iterationResult.allPassed = false;
    iterationResult.ciTurbo = {
      exitCode: res.exitCode,
      durationMs: res.durationMs,
      stdoutBytes: res.stdoutBytes,
      stderrBytes: res.stderrBytes,
      packages: ciPkgs.map(p => p.id),
    };
    console.log(
      `${passed ? 'PASS' : `FAIL(exit=${res.exitCode})`} in ${fmtSec(res.durationMs)} | output ${fmtBytes(res.stdoutBytes + res.stderrBytes)}`
    );
    if (!passed) {
      console.error(
        `--- failure tail for CI turbo ---\n${res.stdout.slice(-2000)}\n${res.stderr.slice(-2000)}\n---`
      );
    }
  }

  return iterationResult;
}

function printProfileDetails(result, topN) {
  console.log('\n=== Top Slowest Test Files per Package ===');
  for (const [pkgId, pkgData] of Object.entries(result.packages)) {
    if (!pkgData.slowestFiles?.length) continue;
    console.log(
      `\n[${pkgId}] script=${fmtSec(pkgData.durationMs)} (runner=${fmtSec(pkgData.profileDurationMs)}, overhead=${fmtSec(Math.max(0, pkgData.durationMs - pkgData.profileDurationMs))})`
    );
    for (const f of pkgData.slowestFiles.slice(0, topN)) {
      console.log(
        `  ${fmtSec(f.durationMs).padStart(7)}  (${String(f.numTests).padStart(3)} tests)  ${f.file}`
      );
    }
    if (pkgData.slowestTests?.length) {
      console.log(`  Slowest individual tests in [${pkgId}]:`);
      for (const t of pkgData.slowestTests.slice(0, Math.min(10, topN))) {
        console.log(
          `    ${fmtSec(t.durationMs).padStart(7)}  ${t.file} :: ${t.name.slice(0, 90)}`
        );
      }
    }
  }
}

function printComparison(baselinePath, currentReport) {
  const base = JSON.parse(fs.readFileSync(baselinePath, 'utf8'));
  const baseIter = base.iterations[0];
  const curIter = currentReport.iterations[0];

  console.log(`\n=== Comparison vs Baseline (${base.label}) ===`);
  console.log(
    `${'Package'.padEnd(16)} ${'Baseline'.padStart(10)} ${'Current'.padStart(10)} ${'Speedup'.padStart(9)} ${'Tests (base -> cur)'.padStart(24)}`
  );
  console.log('-'.repeat(73));
  for (const pkgId of Object.keys(curIter.packages)) {
    const b = baseIter.packages[pkgId];
    const c = curIter.packages[pkgId];
    if (!b) continue;
    const speedup = b.durationMs / Math.max(1, c.durationMs);
    const bTests = b.summary ? `${b.summary.passed}/${b.summary.total}` : 'n/a';
    const cTests = c.summary ? `${c.summary.passed}/${c.summary.total}` : 'n/a';
    console.log(
      `${pkgId.padEnd(16)} ${fmtSec(b.durationMs).padStart(10)} ${fmtSec(c.durationMs).padStart(10)} ${(speedup.toFixed(2) + 'x').padStart(9)} ${(bTests + ' -> ' + cTests).padStart(24)}`
    );
  }
  console.log('-'.repeat(73));
  if (baseIter.packagesSumMs && curIter.packagesSumMs) {
    const sumSpeedup =
      baseIter.packagesSumMs / Math.max(1, curIter.packagesSumMs);
    console.log(
      `${'SUM (seq pkgs)'.padEnd(16)} ${fmtSec(baseIter.packagesSumMs).padStart(10)} ${fmtSec(curIter.packagesSumMs).padStart(10)} ${(sumSpeedup.toFixed(2) + 'x').padStart(9)}`
    );
  }
  if (baseIter.ciTurbo && curIter.ciTurbo) {
    const ciSpeedup =
      baseIter.ciTurbo.durationMs / Math.max(1, curIter.ciTurbo.durationMs);
    console.log(
      `${'CI turbo run'.padEnd(16)} ${fmtSec(baseIter.ciTurbo.durationMs).padStart(10)} ${fmtSec(curIter.ciTurbo.durationMs).padStart(10)} ${(ciSpeedup.toFixed(2) + 'x').padStart(9)}`
    );
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  const runDir = path.join(opts.outDir, `${opts.label}-${ts}`);
  fs.mkdirSync(runDir, {recursive: true});

  console.log(
    `FAIMS3 Test Benchmark Harness | label=${opts.label} mode=${opts.mode} runs=${opts.runs} profile=${opts.profile} cpus=${os.cpus().length} node=${process.version}`
  );

  const report = {
    label: opts.label,
    timestamp: new Date().toISOString(),
    nodeVersion: process.version,
    cpuCount: os.cpus().length,
    mode: opts.mode,
    runs: opts.runs,
    iterations: [],
  };

  let allPassed = true;
  for (let i = 0; i < opts.runs; i++) {
    const iter = await runSingleIteration(opts, i, runDir);
    report.iterations.push(iter);
    if (!iter.allPassed) allPassed = false;
  }

  // Summary across runs
  console.log('\n=== Run Summary ===');
  if (report.iterations[0]?.packagesSumMs) {
    const times = report.iterations.map(it => it.packagesSumMs);
    const avg = times.reduce((a, b) => a + b, 0) / times.length;
    console.log(
      `Sequential packages sum: avg=${fmtSec(avg)} min=${fmtSec(Math.min(...times))} max=${fmtSec(Math.max(...times))}`
    );
  }
  if (report.iterations[0]?.ciTurbo) {
    const times = report.iterations.map(it => it.ciTurbo.durationMs);
    const avg = times.reduce((a, b) => a + b, 0) / times.length;
    console.log(
      `CI turbo wall-clock:     avg=${fmtSec(avg)} min=${fmtSec(Math.min(...times))} max=${fmtSec(Math.max(...times))}`
    );
  }

  if (opts.profile && report.iterations[0]) {
    printProfileDetails(report.iterations[0], opts.top);
  }

  const outJson = path.join(opts.outDir, `${opts.label}.json`);
  fs.writeFileSync(outJson, JSON.stringify(report, null, 2));
  console.log(`\nSaved benchmark report to: ${outJson}`);

  if (opts.compare) {
    printComparison(opts.compare, report);
  }

  process.exit(allPassed ? 0 : 1);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
