/**
 * The workflow must run the real scripts, not a lookalike.
 *
 * Renaming an npm script or the CI config path is a silent break in CI: the
 * workflow keeps saying `npm run test:browser` and fails only on GitHub. This
 * test keeps the workflow and package.json tied together locally.
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const PROJECT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

async function loadWorkflow() {
  return readFile(path.join(PROJECT, '.github', 'workflows', 'ci.yml'), 'utf8');
}

test('the CI workflow runs the npm scripts that actually exist', async () => {
  const workflow = await loadWorkflow();
  const pkg = JSON.parse(await readFile(path.join(PROJECT, 'package.json'), 'utf8'));

  const referenced = new Set([...workflow.matchAll(/npm run ([\w:.-]+)/g)].map((m) => m[1]));
  assert.ok(referenced.size > 0, 'the workflow should call at least one npm script');

  for (const name of referenced) {
    assert.ok(pkg.scripts[name], `workflow references missing npm script "${name}"`);
  }
});

test('the CI unit job installs the browser the unit suite launches', async () => {
  const workflow = await loadWorkflow();

  // tests/unit/onboarding.test.js runs a real verification to prove the
  // first-run message, so `npm test` needs Chromium. A skipped download makes
  // that test exit 3 instead of the expected 1 — a failure that can only appear
  // on a machine that has never installed Playwright's browsers, such as a
  // fresh CI runner.
  assert.doesNotMatch(
    workflow,
    /PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD/,
    'the unit suite launches a browser; skipping the Playwright download breaks npm test in CI',
  );
  assert.match(
    workflow,
    /npx playwright install --with-deps chromium/,
    'the unit job must install Chromium before running npm test',
  );
});

test('the CI workflow covers the declared triggers, suites and browser install', async () => {
  const workflow = await loadWorkflow();

  assert.match(workflow, /^\s{2}push:\s*$/m);
  assert.match(workflow, /^\s{2}pull_request:\s*$/m);
  assert.match(workflow, /branches:\s*\[main\]/);

  assert.match(workflow, /npm ci/);
  assert.match(workflow, /playwright install --with-deps chromium/);

  // Both suites, plus verification of the examples with the dedicated config.
  assert.match(workflow, /npm test\b/);
  assert.match(workflow, /npm run test:browser/);
  assert.match(workflow, /--config tests\/ci\.config\.json/);

  // The minimum declared in engines must be exercised, not just the latest LTS.
  assert.match(workflow, /'20\.11\.0'/);
});

test('the CI workflow covers Windows and the current Node line', async () => {
  const workflow = await loadWorkflow();

  // The declared support surface is Windows and Linux, and the current Node
  // line must be exercised rather than assumed from the LTS leg.
  assert.match(workflow, /runs-on:\s*windows-latest/, 'a Windows runner is required');
  assert.match(workflow, /'24\.x'/, 'the current Node line must be in the unit matrix');

  const windowsJob = workflow.slice(workflow.indexOf('windows:'));
  assert.match(windowsJob, /npx playwright install chromium/, 'Windows needs the browser too');
  assert.doesNotMatch(
    windowsJob,
    /playwright install --with-deps/,
    '--with-deps installs Linux system packages and must not be the Windows install command',
  );
  assert.match(windowsJob, /npm test\b/, 'Windows must run the unit suite');
  assert.match(windowsJob, /npm run test:browser/, 'Windows must run the browser suite');
  assert.match(
    windowsJob,
    /upload-artifact@v4/,
    'a failing Windows run must keep its verification reports',
  );

  // Approving a baseline is a human action. A workflow that invokes the
  // approval CLI could turn an unreviewed screenshot into an expected image.
  assert.doesNotMatch(workflow, /approve-baseline/, 'CI must never invoke the approval CLI');
  assert.doesNotMatch(workflow, /--confirm\b/, 'CI must never confirm an approval');
});
