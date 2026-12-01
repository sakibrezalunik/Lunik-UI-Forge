/**
 * Heading hierarchy.
 *
 * The crucial distinction: a skipped level or a second h1 is a recommendation
 * that must NOT fail the run, while an empty heading or a missing h1 must.
 */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright';
import { run } from '../../tools/lib/checks/headings.js';
import { inspectFixture } from './a11y-fixtures.js';

let browser;

before(async () => {
  browser = await chromium.launch();
});

after(async () => {
  await browser?.close();
});

const inspect = (name) => inspectFixture(browser, name, run);

test('a valid outline passes with no recommendations', async () => {
  const result = await inspect('headings-valid.html');

  assert.equal(result.ok, true, JSON.stringify(result, null, 2));
  assert.equal(result.evidence.h1Count, 1);
  assert.equal(result.evidence.advisories.length, 0);
});

test('a skipped level is a recommendation, not a failure', async () => {
  const result = await inspect('headings-skipped.html');

  assert.equal(result.ok, true, 'skipped levels must not fail the run');
  assert.equal(result.evidence.violations.length, 0);
  assert.equal(result.evidence.advisories[0].reason, 'skipped heading level');
  assert.match(result.evidence.advisories[0].measured, /h2 → h4/);
});

test('a document with no h1 is a defect', async () => {
  const result = await inspect('headings-no-h1.html');

  assert.equal(result.ok, false);
  assert.equal(result.evidence.violations[0].reason, 'no level-1 heading');
  assert.equal(result.evidence.h1Count, 0);
});

test('multiple h1 elements are a recommendation, not a failure', async () => {
  const result = await inspect('headings-multiple-h1.html');

  assert.equal(result.ok, true);
  assert.equal(result.evidence.h1Count, 2);
  assert.equal(result.evidence.advisories[0].reason, 'multiple level-1 headings');
});

test('an empty heading is a defect', async () => {
  const result = await inspect('headings-empty.html');

  assert.equal(result.ok, false);
  assert.ok(
    result.evidence.violations.some((entry) => entry.reason === 'empty heading'),
    JSON.stringify(result.evidence.violations),
  );
});

test('role="heading" without aria-level is a defect', async () => {
  const result = await inspect('headings-aria.html');

  assert.equal(result.ok, false);
  assert.equal(result.evidence.violations[0].reason, 'role="heading" without aria-level');
  // The valid ARIA heading beside it must not be reported.
  assert.equal(result.evidence.violations.length, 1);
});

test('heading order is read from the rendered document', async () => {
  const result = await inspect('headings-valid.html');

  assert.deepEqual(
    result.evidence.headings.map((entry) => entry.level),
    [1, 2, 3, 3, 2],
  );
});
