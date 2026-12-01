/**
 * Keyboard operation and interactive semantics.
 *
 * Every fixture isolates one defect so a failure names the rule that broke.
 * The valid fixture is a positive control for custom roles: role="button" with
 * tabindex and a name containing the visible label must pass.
 */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright';
import { run } from '../../tools/lib/checks/keyboard-semantics.js';
import { inspectFixture } from './a11y-fixtures.js';

let browser;

before(async () => {
  browser = await chromium.launch();
});

after(async () => {
  await browser?.close();
});

const inspect = (name) => inspectFixture(browser, name, run);

test('native controls and a correct custom control pass', async () => {
  const result = await inspect('keyboard-valid.html');

  assert.equal(result.ok, true, JSON.stringify(result, null, 2));
  assert.equal(result.evidence.violations.length, 0);
  assert.ok(result.evidence.interactiveCount >= 3);
});

test('a role-based control with no tab stop fails', async () => {
  const result = await inspect('keyboard-role-unreachable.html');

  assert.equal(result.ok, false);
  assert.equal(result.evidence.violations[0].reason, 'role-based control is not keyboard reachable');
});

test('an inline click handler on a non-interactive element fails', async () => {
  const result = await inspect('keyboard-click-only.html');

  assert.equal(result.ok, false);
  assert.equal(result.evidence.violations[0].reason, 'click handler on a non-interactive element');
  assert.match(result.evidence.violations[0].confidence, /inline handlers only/);
});

test('an invalid ARIA role fails', async () => {
  const result = await inspect('keyboard-invalid-role.html');

  assert.equal(result.ok, false);
  assert.equal(result.evidence.violations[0].reason, 'invalid ARIA role');
  assert.match(result.evidence.violations[0].observed, /buton/);
});

test('focusable content hidden from assistive technology fails', async () => {
  const result = await inspect('keyboard-hidden-focusable.html');

  assert.equal(result.ok, false);
  assert.equal(
    result.evidence.violations[0].reason,
    'focusable element hidden from assistive technology',
  );
});

test('an accessible name that omits the visible label fails', async () => {
  const result = await inspect('keyboard-label-in-name.html');

  assert.equal(result.ok, false);
  assert.equal(
    result.evidence.violations[0].reason,
    'visible label is not part of the accessible name',
  );
  assert.equal(result.evidence.violations[0].wcag, '2.5.3 Label in Name (A)');
});

test('the check states what it cannot verify', async () => {
  const result = await inspect('keyboard-valid.html');

  assert.ok(result.evidence.manualReview.some((entry) => /addEventListener/.test(entry)));
});
