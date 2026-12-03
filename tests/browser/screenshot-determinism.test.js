/**
 * Phase 35 — visual regression foundation: capture is deterministic.
 *
 * A baseline only means something if the same page rendered twice produces the
 * same bytes. The runner freezes motion with CSS, waits for fonts, pins locale,
 * timezone, colour scheme and device scale, and captures before any check or
 * interaction can mutate the page. This test proves the result instead of
 * assuming it: two independent verifier processes, two report directories,
 * identical PNG bytes.
 *
 * No baseline is created, read or approved here. The expected exit status is 1
 * because the visual check has no approved baseline — that is the designed
 * first-run behaviour and is asserted, not bypassed.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { cleanupScratch } from '../lib/scratch.js';
import { PNG } from 'pngjs';

const PROJECT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const TMP = path.join(PROJECT, 'tests', '.tmp-test/determinism');
const TMP_REL = 'tests/.tmp-test/determinism';
// A small, static fixture keeps this proof cheap: the point is the capture
// pipeline, and the browser suite already loads both examples elsewhere. Two
// extra full-page example runs would add contention to the parallel suite.
const VIEWPORT = { name: 'desktop', width: 240, height: 200 };
const PAGE_PATH = '/tests/fixtures/screenshot-timing/index.html';

after(async () => {
  cleanupScratch(TMP);
});

async function runOnce(label) {
  const reportsDir = `${TMP_REL}/reports-${label}`;
  const configPath = path.join(TMP, `config-${label}.json`);
  await mkdir(TMP, { recursive: true });
  await writeFile(
    configPath,
    `${JSON.stringify(
      {
        viewports: [VIEWPORT],
        reportsDir,
        baselinesDir: `${TMP_REL}/baselines-${label}`,
        checks: {
          console: { enabled: false },
          network: { enabled: false },
          overflow: { enabled: true },
          a11yNames: { enabled: false },
          labels: { enabled: false },
          contrast: { enabled: false },
          nonTextContrast: { enabled: false },
          focusVisible: { enabled: false },
          headings: { enabled: false },
          landmarks: { enabled: false },
          documentMeta: { enabled: false },
          keyboardSemantics: { enabled: false },
          links: { enabled: false },
          elements: { enabled: false },
          targetSize: { enabled: false },
          interactions: { enabled: false },
          visual: { enabled: true },
        },
        pages: [
          {
            id: 'determinism',
            path: PAGE_PATH,
            expect: { selectors: ['#change'] },
          },
        ],
      },
      null,
      2,
    )}\n`,
    'utf8',
  );

  const configArg = path.relative(PROJECT, configPath).split(path.sep).join('/');
  const result = spawnSync(
    process.execPath,
    ['tools/visual-verify.js', '--config', configArg, '--quiet'],
    { cwd: PROJECT, encoding: 'utf8', timeout: 120_000 },
  );

  const entries = await readdir(path.join(PROJECT, reportsDir));
  const runId = entries.find((entry) => /^\d{4}-\d{2}-\d{2}T/.test(entry));
  assert.ok(runId, `no run directory under ${reportsDir}: ${entries.join(', ')}`);

  const screenshot = path.join(PROJECT, reportsDir, runId, 'screenshots', 'determinism', 'desktop.png');
  const bytes = await readFile(screenshot);

  return {
    result,
    runId,
    screenshot,
    bytes,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    report: JSON.parse(await readFile(path.join(PROJECT, reportsDir, 'latest.json'), 'utf8')),
  };
}

test('two independent runs capture byte-identical screenshots', async () => {
  const first = await runOnce('a');
  const second = await runOnce('b');

  for (const [label, run] of [['a', first], ['b', second]]) {
    assert.equal(
      run.result.status,
      1,
      `run ${label} should fail only on the missing baseline:\n${run.result.stdout}\n${run.result.stderr}`,
    );
    const visual = run.report.results.find((entry) => entry.check === 'visual');
    assert.equal(visual.status, 'fail');
    assert.match(visual.message, /No approved baseline/);
  }

  assert.equal(
    first.sha256,
    second.sha256,
    `screenshots differ between runs:\n${first.runId} ${first.sha256}\n${second.runId} ${second.sha256}`,
  );

  const image = PNG.sync.read(first.bytes);
  assert.equal(image.width, VIEWPORT.width);
  assert.equal(image.height, VIEWPORT.height);
});
