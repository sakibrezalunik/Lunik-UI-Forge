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

/**
 * Slice one job out of the workflow text.
 *
 * Every job key sits at two-space indentation inside `jobs:`, so a job block runs
 * from its own `  id:` line to the next key at that same depth. Trigger keys use
 * the same indentation but live above `jobs:`, so they are never in range.
 * Slicing by structure rather than by line number keeps these assertions
 * independent of unrelated formatting above or below the job.
 *
 * @param {string} workflow whole workflow file
 * @param {string} name job id, e.g. "unit"
 */
function jobBlock(workflow, name) {
  // Windows runners check the workflow out with CRLF, so the split has to be
  // line-ending agnostic or every exact match below misses.
  const lines = workflow.split(/\r?\n/);
  const start = lines.findIndex((line) => line === `  ${name}:`);
  assert.notStrictEqual(start, -1, `the workflow should define a "${name}" job`);

  let end = lines.length;
  for (let i = start + 1; i < lines.length; i += 1) {
    if (/^ {2}[\w-]+:\s*$/.test(lines[i])) {
      end = i;
      break;
    }
  }

  return lines.slice(start, end).join('\n');
}

/** The upload step of one job, so its contents can be checked as a unit. */
function uploadStep(job) {
  const marker = '- name: Upload verification reports on failure';
  const at = job.indexOf(marker);
  if (at === -1) return null;
  const rest = job.slice(at).split(/\r?\n/);
  const out = [rest[0]];
  for (const line of rest.slice(1)) {
    // The step ends at the next step or at the end of the job block.
    if (/^ {6}- /.test(line)) break;
    out.push(line);
  }
  return out.join('\n');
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

test('a failing Ubuntu unit run uploads its preserved diagnostics', async () => {
  const workflow = await loadWorkflow();
  const unit = jobBlock(workflow, 'unit');

  const step = uploadStep(unit);
  assert.ok(step, 'the unit job must upload diagnostics when it fails');

  // Same mechanism as the other two jobs, not a second one.
  assert.match(step, /uses:\s*actions\/upload-artifact@v4/, 'reuse upload-artifact@v4');
  assert.match(step, /if:\s*failure\(\)/, 'the upload must only run on failure');
  assert.match(step, /if-no-files-found:\s*warn/, 'an empty upload must stay visible');
  assert.match(step, /retention-days:\s*7/, 'diagnostics are kept for seven days');

  // tests/lib/scratch.js writes artifacts/ci-failure/<suite>/<run-id>/ on a red
  // run and keeps tests/.tmp-test/ when preservation fails; reports/ covers the
  // steps that write there before the suite runs. All three must be uploaded.
  for (const required of ['reports/', 'artifacts/ci-failure/', 'tests/.tmp-test/']) {
    assert.ok(step.includes(required), `the unit upload should include "${required}"`);
  }

  // The unit job is a matrix: a shared name would merge or collide across legs.
  assert.match(
    step,
    /name:\s*verification-reports-unit-\$\{\{\s*matrix\.node\s*\}\}/,
    'the unit artifact name must be unique per matrix leg',
  );

  // The preserved tree is written under <run>/tests/.tmp-test/<registered path>/,
  // and upload-artifact@v4 skips dot-prefixed segments unless this is set. Without
  // it the upload succeeds while shipping only SUMMARY.txt — the marker itself is
  // silently dropped, which is exactly the evidence this upload exists to carry.
  assert.match(
    step,
    /include-hidden-files:\s*true/,
    'the hidden tests/.tmp-test segment must be included, or the marker is dropped',
  );

  // It has to follow the failing step, or a failed npm test would end the job
  // before it could run.
  assert.ok(
    unit.indexOf('npm test') < unit.indexOf('- name: Upload verification reports on failure'),
    'the upload must come after the unit test step',
  );

  // Exactly one upload in this job: one step, not two mechanisms. Only `uses:`
  // lines count, so prose in a comment cannot satisfy or break this.
  assert.equal(
    unit.match(/uses:\s*actions\/upload-artifact@/g)?.length,
    1,
    'the unit job should have exactly one artifact upload',
  );
});

test('the browser and Windows uploads keep their artifact contract', async () => {
  const workflow = await loadWorkflow();

  for (const [jobName, artifactName] of [
    ['browser', 'verification-reports'],
    ['windows', 'verification-reports-windows'],
  ]) {
    const step = uploadStep(jobBlock(workflow, jobName));
    assert.ok(step, `the ${jobName} job must keep its failure upload`);
    assert.match(step, new RegExp(`name:\\s*${artifactName}\\s*$`, 'm'), `${jobName} artifact name`);
    assert.match(step, /if:\s*failure\(\)/);
    assert.match(step, /if-no-files-found:\s*warn/);
    assert.match(step, /retention-days:\s*7/);
    for (const required of ['reports/', 'artifacts/ci-failure/', 'tests/.tmp-test/']) {
      assert.ok(step.includes(required), `${jobName} upload should include "${required}"`);
    }
    // Same hidden-path rule as the unit upload: a preserved file keeps its
    // `tests/.tmp-test/` path inside the run directory, and upload-artifact@v4
    // drops dot-prefixed segments unless this is enabled.
    assert.match(
      step,
      /include-hidden-files:\s*true/,
      `${jobName} must include the hidden tests/.tmp-test segment, or the diagnostics are dropped`,
    );
  }
});

test('the unit matrix and job count are unchanged', async () => {
  const workflow = await loadWorkflow();
  const unit = jobBlock(workflow, 'unit');

  const matrix = unit.match(/node:\s*\[([^\]]*)\]/);
  assert.ok(matrix, 'the unit job should declare its Node matrix');
  const legs = matrix[1]
    .split(',')
    .map((leg) => leg.trim().replace(/^['"]|['"]$/g, ''))
    .filter(Boolean);
  assert.deepEqual(legs, ['20.11.0', '22.x', '24.x'], 'the unit matrix must stay exactly three legs');

  // Only the `jobs:` section is inspected: the trigger keys (`push:`,
  // `pull_request:`) share the two-space indentation.
  const jobsSection = workflow.slice(workflow.search(/^jobs:\s*$/m));
  const jobs = [...jobsSection.matchAll(/^ {2}([\w-]+):\s*$/gm)].map((m) => m[1]);
  assert.deepEqual(
    jobs,
    ['unit', 'browser', 'windows'],
    'the workflow must keep its three job definitions: unit (three matrix legs), browser and windows',
  );
});

test('all three failure uploads include hidden diagnostic files', async () => {
  const workflow = await loadWorkflow();

  // The dot-prefixed `tests/.tmp-test/` segment is where the marker and the
  // preserved fixtures live. One job without this property uploads only
  // SUMMARY.txt while still reporting success, so the three jobs must agree.
  for (const jobName of ['unit', 'browser', 'windows']) {
    const step = uploadStep(jobBlock(workflow, jobName));
    assert.ok(step, `the ${jobName} job must keep its failure upload`);
    assert.match(
      step,
      /include-hidden-files:\s*true/,
      `the ${jobName} failure upload must include hidden files`,
    );
    for (const required of ['reports/', 'artifacts/ci-failure/', 'tests/.tmp-test/']) {
      assert.ok(step.includes(required), `${jobName} upload should include "${required}"`);
    }
  }
});

test('workflow slicing tolerates a CRLF checkout', async () => {
  const lf = await loadWorkflow();
  // Windows runners check this repository out with CRLF; the helpers must be
  // newline agnostic or every job lookup silently misses on the Windows leg.
  const crlf = lf.replace(/\r?\n/g, '\r\n');

  for (const jobName of ['unit', 'browser', 'windows']) {
    const step = uploadStep(jobBlock(crlf, jobName));
    assert.ok(step, `the ${jobName} job must be found in a CRLF checkout`);
    assert.match(step, /include-hidden-files:\s*true/, `${jobName} hidden files under CRLF`);
    assert.doesNotMatch(step, /\r/, 'the sliced step is normalised to LF');
  }
});

test('the controlled failure probe stays on the verification branch and the minimum Node leg', async () => {
  const workflow = await loadWorkflow();
  const unit = jobBlock(workflow, 'unit');

  const flag = 'LUNIK_PHASE_38_4_PROBE';
  assert.ok(unit.includes(flag), 'the unit job should arm the probe guard');
  assert.ok(
    unit.includes("github.ref == 'refs/heads/verification/phase-38.4-failure-artifact'"),
    'the probe must be gated on the verification branch',
  );
  assert.ok(
    unit.includes("matrix.node == '20.11.0'"),
    'the probe must be gated on the Node 20.11.0 leg only',
  );

  // Arming it anywhere else would make another job fail on purpose.
  for (const other of ['browser', 'windows']) {
    assert.ok(
      !jobBlock(workflow, other).includes(flag),
      `the ${other} job must not arm the probe`,
    );
  }
});
