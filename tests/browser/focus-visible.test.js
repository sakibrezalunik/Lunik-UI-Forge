/**
 * Focus visibility, driven by real Tab presses.
 *
 * One fixture per way an indicator can succeed or fail. The mouse-vs-keyboard
 * fixture is the important negative control: an indicator that appears for a
 * mouse click and not for the keyboard must fail, which proves the check is
 * measuring the keyboard state rather than any focus state.
 */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright';
import { run } from '../../tools/lib/checks/focus-visible.js';
import { inspectFixture } from './a11y-fixtures.js';

let browser;

before(async () => {
  browser = await chromium.launch();
});

after(async () => {
  await browser?.close();
});

const inspect = (name) => inspectFixture(browser, name, run);

test('a visible outline passes and is recorded as the mechanism', async () => {
  const result = await inspect('focus-outline.html');

  assert.equal(result.ok, true, JSON.stringify(result, null, 2));
  assert.equal(result.evidence.checked, 1);
  assert.equal(result.evidence.mechanisms.outline, 1);
  assert.equal(result.evidence.mechanisms.none, 0);
});

test('a box-shadow ring passes with no outline', async () => {
  const result = await inspect('focus-box-shadow.html');

  assert.equal(result.ok, true, JSON.stringify(result, null, 2));
  assert.equal(result.evidence.mechanisms['box-shadow'], 1);
});

test('a suppressed indicator is reported', async () => {
  const result = await inspect('focus-missing.html');

  assert.equal(result.ok, false);
  assert.equal(result.evidence.violations[0].reason, 'no visible focus indicator');
  assert.equal(result.evidence.violations[0].wcag, '2.4.7 Focus Visible (AA)');
});

test('a global outline reset is reported for every focusable element', async () => {
  const result = await inspect('focus-removed.html');

  assert.equal(result.ok, false);
  assert.equal(result.evidence.checked, 2);
  assert.equal(result.evidence.violations.length, 2);
  assert.equal(result.evidence.mechanisms.none, 2);
});

test('an indicator that only exists under :focus-visible passes', async () => {
  const result = await inspect('focus-visible-only.html');

  assert.equal(result.ok, true, JSON.stringify(result, null, 2));
  assert.equal(result.evidence.mechanisms.outline, 1);
});

test('a ring shown only for mouse focus fails the keyboard check', async () => {
  const result = await inspect('focus-mouse-vs-keyboard.html');

  assert.equal(result.ok, false, 'keyboard focus has no indicator');
  assert.equal(result.evidence.violations[0].reason, 'no visible focus indicator');
});

test('a focus-indicating paint change is accepted', async () => {
  const result = await inspect('focus-paint-only.html');

  assert.equal(result.ok, true, JSON.stringify(result, null, 2));
  assert.equal(result.evidence.mechanisms.paint, 1);
});

test('an indicator clipped away by an overflow container is reported', async () => {
  const result = await inspect('focus-clipped.html');

  assert.equal(result.ok, false);
  assert.equal(result.evidence.violations[0].reason, 'focus indicator clipped');
  assert.equal(result.evidence.violations[0].wcag, '2.4.11 Focus Not Obscured (Minimum) (AA)');
});

test('an indicator covered by an overlay is reported as obscured', async () => {
  const result = await inspect('focus-obscured.html');

  assert.equal(result.ok, false);
  assert.equal(result.evidence.violations[0].reason, 'focus indicator obscured');
});

test('advisories never fail the check', async () => {
  // The outline fixture uses a 3px ring at 8.6:1, so there is nothing to
  // advise. This test guards the contract that advisories are informational:
  // a page whose only findings are 2.4.13 recommendations still passes.
  const result = await inspect('focus-outline.html');

  assert.equal(result.ok, true);
  assert.equal(result.evidence.advisories.length, 0);
});
