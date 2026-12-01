/**
 * WCAG 2.5.8 target-size coverage.
 *
 * One fixture per decision the check has to make, so a failure names the rule
 * that broke rather than "the algorithm changed". Fixtures are real files, not
 * inline strings, because the thing under test is how a browser actually lays
 * out and paints a target.
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { run } from '../../tools/lib/checks/target-size.js';

const FIXTURES = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'fixtures',
  'target-size',
);

const CONFIG = { minSize: 24, minSpacing: 24 };

let browser;

before(async () => {
  browser = await chromium.launch();
});

after(async () => {
  await browser?.close();
});

async function inspect(fixture, viewport = { width: 800, height: 600 }) {
  const html = await readFile(path.join(FIXTURES, fixture), 'utf8');
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  try {
    await page.setContent(html, { waitUntil: 'load' });
    return await run({ page, checkConfig: CONFIG });
  } finally {
    await context.close();
  }
}

test('a target exactly 24 × 24 passes', async () => {
  const result = await inspect('valid-24.html');

  assert.equal(result.ok, true, JSON.stringify(result, null, 2));
  assert.equal(result.evidence.counts.measured, 1);
  assert.equal(result.evidence.counts.sufficient, 1);
  assert.equal(result.evidence.counts.violations, 0);
});

test('a target larger than the minimum passes and is measured, not assumed', async () => {
  const result = await inspect('valid-large.html');

  assert.equal(result.ok, true);
  assert.equal(result.evidence.counts.sufficient, 1);
});

test('a small target with enough space is exempt by the spacing exception', async () => {
  const result = await inspect('small-spaced.html');

  assert.equal(result.ok, true, JSON.stringify(result, null, 2));
  assert.equal(result.evidence.counts.measured, 2);
  assert.equal(result.evidence.counts.exemptSpacing, 2);
  assert.equal(result.evidence.counts.sufficient, 0);
  assert.equal(result.evidence.counts.violations, 0);
});

test('a small target without enough space is reported for both targets', async () => {
  const result = await inspect('small-tight.html');

  assert.equal(result.ok, false);
  assert.equal(result.evidence.counts.violations, 2);
  assert.equal(result.evidence.violations[0].reason, 'too close to another target');
  assert.equal(result.evidence.violations[0].width, 16);
  assert.equal(result.evidence.violations[0].height, 16);
  assert.match(result.remediation, /24×24/);
});

test('an inline link in a sentence is exempt', async () => {
  const result = await inspect('exception-inline.html');

  assert.equal(result.ok, true, JSON.stringify(result, null, 2));
  assert.equal(result.evidence.counts.exemptInline, 1);
  assert.equal(result.evidence.counts.violations, 0);
});

test('a small control nested inside a large target is reported as nested', async () => {
  const result = await inspect('nested.html');

  assert.equal(result.ok, false);
  assert.equal(result.evidence.counts.violations, 1);
  const [violation] = result.evidence.violations;
  assert.equal(violation.nested, true);
  assert.equal(violation.width, 20);
  // The 64 × 64 outer link must not be reported as well.
  assert.equal(result.evidence.counts.sufficient, 1);
});

test('overlapping targets are reported as overlapping, not merely close', async () => {
  const result = await inspect('overlapping.html');

  assert.equal(result.ok, false);
  assert.equal(result.evidence.counts.violations, 2);
  assert.equal(result.evidence.violations[0].reason, 'overlaps another target');
});

test('a responsive target passes at desktop and fails at mobile', async () => {
  const desktop = await inspect('responsive.html', { width: 800, height: 600 });
  const mobile = await inspect('responsive.html', { width: 400, height: 600 });

  assert.equal(desktop.ok, true, JSON.stringify(desktop, null, 2));
  assert.equal(desktop.evidence.viewport.width, 800);
  assert.equal(desktop.evidence.counts.sufficient, 2);

  assert.equal(mobile.ok, false);
  assert.equal(mobile.evidence.viewport.width, 400);
  assert.equal(mobile.evidence.counts.violations, 2);
});

test('hidden, disabled and non-interactive elements are not targets', async () => {
  const result = await inspect('hidden-disabled.html');

  assert.equal(result.ok, true, JSON.stringify(result, null, 2));
  assert.equal(result.evidence.counts.measured, 1, 'only the real target is measured');
  assert.equal(result.evidence.counts.skippedHidden, 2);
  assert.equal(result.evidence.counts.skippedDisabled, 2);
  assert.equal(result.evidence.counts.violations, 0);
});

test('the severity and thresholds ship as a warning at 24px', async () => {
  const { defaultConfig } = await import('../../tools/lib/config.js');
  const check = defaultConfig().checks.targetSize;

  assert.equal(check.severity, 'warning');
  assert.equal(check.minSize, 24);
  assert.equal(check.minSpacing, 24);
});
