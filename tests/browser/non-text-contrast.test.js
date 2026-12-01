/**
 * WCAG 1.4.11 non-text contrast.
 *
 * The four categories are the point: a confirmed failure, a pass, a manual-review
 * case that must not become either a pass or a failure, and an inapplicable case
 * that must not be reported at all.
 */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright';
import { run } from '../../tools/lib/checks/non-text-contrast.js';
import { inspectFixture } from './a11y-fixtures.js';

let browser;

before(async () => {
  browser = await chromium.launch();
});

after(async () => {
  await browser?.close();
});

const inspect = (name) => inspectFixture(browser, name, run);

test('a 4.54:1 field boundary passes', async () => {
  const result = await inspect('contrast-pass.html');

  assert.equal(result.ok, true, JSON.stringify(result, null, 2));
  assert.equal(result.evidence.counts.pass, 1);
  assert.equal(result.evidence.counts.fail, 0);
  assert.equal(result.evidence.failures.length, 0);
});

test('a 1.28:1 field boundary fails with the measured ratio', async () => {
  const result = await inspect('contrast-fail.html');

  assert.equal(result.ok, false);
  assert.equal(result.evidence.counts.fail, 1);
  const [failure] = result.evidence.failures;
  assert.equal(failure.selector, 'input#name');
  assert.ok(failure.measurement.ratio < 3, JSON.stringify(failure));
  assert.equal(failure.measurement.required, 3);
  assert.match(failure.reason, /below the 3:1 minimum/);
});

test('a borderless control is identified by its fill', async () => {
  const result = await inspect('contrast-fill-pass.html');

  assert.equal(result.ok, true, JSON.stringify(result, null, 2));
  assert.equal(result.evidence.counts.pass, 1);
  assert.equal(result.evidence.failures.length, 0);
});

test('a control over a gradient needs manual review and does not fail', async () => {
  const result = await inspect('contrast-manual.html');

  assert.equal(result.ok, true, 'an unmeasurable control is never a failure');
  assert.equal(result.evidence.counts.fail, 0);
  assert.equal(result.evidence.counts.manual, 1);
  assert.match(result.evidence.manualReview[0].reason, /image or gradient/);
  assert.match(result.evidence.confidence, /partial/);
});

test('text-only and inactive controls are not applicable', async () => {
  const result = await inspect('contrast-inapplicable.html');

  assert.equal(result.ok, true, JSON.stringify(result, null, 2));
  assert.equal(result.evidence.counts.notApplicable, 2);
  assert.equal(result.evidence.counts.fail, 0);
});

test('either the boundary or the fill may satisfy 1.4.11', async () => {
  // The fill-pass fixture has no border at all: if the check only measured
  // borders it would have reported nothing to inspect or a false failure.
  const result = await inspect('contrast-fill-pass.html');

  assert.equal(result.evidence.counts.pass, 1);
  assert.equal(result.evidence.counts.fail, 0);
  assert.equal(result.evidence.manualReview.length, 0);
});

test('a low-contrast boundary whose fill also fails is reported once per control', async () => {
  const result = await inspect('contrast-fail.html');

  assert.equal(result.evidence.failures[0].occurrences, 1);
  assert.equal(result.evidence.failures.length, 1);
});

/**
 * Phase 35 regression, at the boundary level. These four values are the shipped
 * tokens before and after the remediation: one pair per theme. If either shipped
 * colour is reverted, or a future surface change drops the new value under 3:1,
 * this fixture disagrees with the example projects.
 */
test('the shipped light and dark boundaries pass, and the previous ones still fail', async () => {
  const result = await inspect('contrast-shipped-boundaries.html');

  assert.equal(result.evidence.counts.pass, 2, JSON.stringify(result.evidence, null, 2));
  assert.equal(result.evidence.counts.fail, 2, JSON.stringify(result.evidence, null, 2));

  const bySelector = new Map(result.evidence.failures.map((failure) => [failure.selector, failure]));
  const light = bySelector.get('input#old-light');
  const dark = bySelector.get('input#old-dark');
  assert.ok(light, 'the previous light boundary must still be reported');
  assert.ok(dark, 'the previous dark boundary must still be reported');
  assert.equal(light.measurement.colour, '#98a2b3');
  assert.equal(light.measurement.against, '#f4f5f7');
  assert.ok(light.measurement.ratio < 3);
  assert.equal(dark.measurement.colour, '#4d5a6d');
  assert.equal(dark.measurement.against, '#0a0f16');
  assert.ok(dark.measurement.ratio < 3);
});

test('the corrected boundaries are measured above 3:1 at every viewport', async () => {
  for (const viewport of [
    { width: 1440, height: 900 },
    { width: 834, height: 1112 },
    { width: 390, height: 844 },
  ]) {
    const result = await inspectFixture(browser, 'contrast-shipped-boundaries.html', run, {}, viewport);
    assert.equal(result.evidence.counts.pass, 2, `viewport ${viewport.width}`);
    assert.equal(result.evidence.counts.fail, 2, `viewport ${viewport.width}`);
  }
});

test('a control whose border and fill both miss 3:1 fails on its best candidate', async () => {
  const result = await inspect('contrast-both-fail.html');

  assert.equal(result.ok, false);
  assert.equal(result.evidence.counts.fail, 1);
  const [failure] = result.evidence.failures;
  assert.ok(failure.measurement.ratio < 3, JSON.stringify(failure));
  assert.equal(failure.measurement.paint, 'border', 'the better of two failing paints is reported');
  assert.equal(failure.measurement.alternatives[0].paint, 'fill');
  assert.ok(failure.measurement.alternatives[0].ratio < 3);
});

test('a transparent border is not painted; a transparent fill leaves a field unbounded', async () => {
  const result = await inspect('contrast-transparent.html');

  assert.equal(result.evidence.counts.pass, 1, JSON.stringify(result.evidence, null, 2));
  assert.equal(result.evidence.counts.fail, 1, JSON.stringify(result.evidence, null, 2));
  const [failure] = result.evidence.failures;
  assert.equal(failure.selector, 'input#invisible');
  assert.match(failure.reason, /no visible border or fill/);
});

test('a currentColor boundary resolves and is measured', async () => {
  const result = await inspect('contrast-inherited.html');

  assert.equal(result.ok, true, JSON.stringify(result, null, 2));
  assert.equal(result.evidence.counts.pass, 1);
  assert.equal(result.evidence.failures.length, 0);
});
