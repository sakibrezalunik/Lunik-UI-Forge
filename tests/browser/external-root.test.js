/**
 * Auditing a project that is not this repository.
 *
 * The documented way to verify an external checkout is `--root <dir>` from
 * anywhere, keeping the toolkit installed somewhere else. This test copies a
 * real example into a scratch project, runs the CLI from a different working
 * directory, and asserts the run actually verifies that project: pages served,
 * checks executed, report written under the root, and no baseline created.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFile, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { cleanupScratch } from '../lib/scratch.js';

const PROJECT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const CLI = path.join(PROJECT, 'tools', 'visual-verify.js');
const EXAMPLE = path.join(PROJECT, 'examples', 'saas-dashboard');
const TMP = path.join(PROJECT, 'tests', '.tmp-test/external-root');

after(async () => {
  cleanupScratch(TMP);
});

async function exists(target) {
  try {
    await stat(target);
    return true;
  } catch {
    return false;
  }
}

test('verifies an external project root from an unrelated working directory', async () => {
  await rm(TMP, { recursive: true, force: true });

  const externalProject = path.join(TMP, 'external-app');
  // The scratch project mirrors the documented layout: the example keeps its
  // place under examples/, and the shared token stylesheet it links lives at
  // the project root in knowledge/. Flattening the copy would break that
  // relative link and produce a 404 the verifier would rightly report.
  const externalExample = path.join(externalProject, 'examples', 'saas-dashboard');
  await mkdir(externalExample, { recursive: true });
  await mkdir(path.join(externalProject, 'knowledge'), { recursive: true });
  for (const file of ['index.html', 'styles.css', 'app.js']) {
    await copyFile(path.join(EXAMPLE, file), path.join(externalExample, file));
  }
  await copyFile(
    path.join(PROJECT, 'knowledge', 'tokens.css'),
    path.join(externalProject, 'knowledge', 'tokens.css'),
  );

  await writeFile(
    path.join(externalProject, 'lunik.config.json'),
    `${JSON.stringify(
      {
        viewports: [{ name: 'desktop', width: 1440, height: 900 }],
        // Visual comparison is off because this project has no approved
        // baselines; every other check still runs.
        checks: { visual: { enabled: false } },
        pages: [
          {
            id: 'external-app',
            path: '/examples/saas-dashboard/index.html',
            expect: { selectors: ['h1', '[data-accounts-table]', '#main'] },
          },
        ],
      },
      null,
      2,
    )}\n`,
  );

  const elsewhere = path.join(TMP, 'somewhere-else');
  await mkdir(elsewhere, { recursive: true });

  const result = spawnSync(process.execPath, [CLI, '--root', externalProject, '--quiet'], {
    cwd: elsewhere,
    encoding: 'utf8',
    timeout: 120_000,
  });

  assert.equal(result.status, 0, result.stdout + result.stderr);

  const report = JSON.parse(
    await readFile(path.join(externalProject, 'reports', 'latest.json'), 'utf8'),
  );
  assert.equal(report.summary.fail, 0);
  assert.equal(report.summary.total, 17, 'all seventeen checks must be reported');
  assert.ok(report.summary.pass >= 8, `expected the checks to run: ${JSON.stringify(report.summary)}`);
  // Two skips are expected and both are explicit: the visual check is disabled
  // (no approved baseline for this project) and no interaction flows are
  // configured for it. No check may be skipped because it failed to run.
  assert.equal(report.summary.skipped, 2);
  assert.equal(report.summary.inconclusive, 0);
  assert.deepEqual(report.config.pages, ['external-app']);

  // Nothing may be written outside the project it was told to verify.
  assert.equal(await exists(path.join(elsewhere, 'reports')), false);
  assert.equal(await exists(path.join(externalProject, 'baselines')), false);
});
