import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, rmSync, writeFileSync} from 'node:fs';
import os from 'node:os';
import {join} from 'node:path';
import {describe, it} from 'node:test';
import {buildSpecGroups, getHeadlessMaxInstances} from './spec-groups.ts';

function createTempSpecs(relPaths: string[]): string {
  const dir = mkdtempSync(join(os.tmpdir(), 'faims-spec-groups-'));
  for (const rel of relPaths) {
    const full = join(dir, rel);
    mkdirSync(join(full, '..'), {recursive: true});
    writeFileSync(full, '');
  }
  return dir;
}

describe('spec-groups', () => {
  it('discovers all specs and balances them across workers by weight', () => {
    const rootDir = createTempSpecs([
      'test/specs/web/a.e2e.ts',
      'test/specs/web/b.e2e.ts',
      'test/specs/web/c.e2e.ts',
      'test/specs/web/d.e2e.ts',
      'test/specs/conductor/e.e2e.ts',
    ]);
    try {
      const groups = buildSpecGroups({
        rootDir,
        specDirs: ['test/specs/web', 'test/specs/conductor'],
        workerCount: 2,
        weights: {
          'test/specs/web/a.e2e.ts': 10,
          'test/specs/web/b.e2e.ts': 8,
          'test/specs/web/c.e2e.ts': 5,
          'test/specs/web/d.e2e.ts': 4,
          'test/specs/conductor/e.e2e.ts': 3,
        },
      });

      assert.equal(groups.length, 2);
      const flat = groups.flat().sort();
      assert.deepEqual(flat, [
        './test/specs/conductor/e.e2e.ts',
        './test/specs/web/a.e2e.ts',
        './test/specs/web/b.e2e.ts',
        './test/specs/web/c.e2e.ts',
        './test/specs/web/d.e2e.ts',
      ]);
      // Heaviest two specs (10 and 8) must land in different workers.
      const binOfA = groups.findIndex(g =>
        g.includes('./test/specs/web/a.e2e.ts')
      );
      const binOfB = groups.findIndex(g =>
        g.includes('./test/specs/web/b.e2e.ts')
      );
      assert.notEqual(binOfA, binOfB);
    } finally {
      rmSync(rootDir, {recursive: true, force: true});
    }
  });

  it('pins exclusiveGroups into the same sequential worker', () => {
    const rootDir = createTempSpecs([
      'test/specs/conductor/password-reset.e2e.ts',
      'test/specs/conductor/register-invite.e2e.ts',
      'test/specs/web/alpha.e2e.ts',
      'test/specs/web/beta.e2e.ts',
    ]);
    try {
      const groups = buildSpecGroups({
        rootDir,
        specDirs: ['test/specs/web', 'test/specs/conductor'],
        workerCount: 4,
        exclusiveGroups: [
          [
            'test/specs/conductor/password-reset.e2e.ts',
            'test/specs/conductor/register-invite.e2e.ts',
          ],
        ],
      });

      // 3 scheduling units -> at most 3 worker bins
      assert.equal(groups.length, 3);
      const pairBin = groups.find(g =>
        g.includes('./test/specs/conductor/password-reset.e2e.ts')
      );
      assert.ok(pairBin);
      assert.ok(
        pairBin.includes('./test/specs/conductor/register-invite.e2e.ts')
      );
    } finally {
      rmSync(rootDir, {recursive: true, force: true});
    }
  });

  it('honors E2E_MAX_INSTANCES override', () => {
    const prev = process.env.E2E_MAX_INSTANCES;
    try {
      process.env.E2E_MAX_INSTANCES = '1';
      assert.equal(getHeadlessMaxInstances(4), 1);
      process.env.E2E_MAX_INSTANCES = '6';
      assert.equal(getHeadlessMaxInstances(4), 6);
    } finally {
      if (prev === undefined) delete process.env.E2E_MAX_INSTANCES;
      else process.env.E2E_MAX_INSTANCES = prev;
    }
  });
});
