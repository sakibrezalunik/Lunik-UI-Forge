/**
 * Landmarks.
 *
 * Includes a positive control for repeated navigation: two named navs must pass,
 * so the check cannot be "flag every nav after the first".
 */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright';
import { run } from '../../tools/lib/checks/landmarks.js';
import { inspectFixture } from './a11y-fixtures.js';

let browser;

before(async () => {
  browser = await chromium.launch();
});

after(async () => {
  await browser?.close();
});

const inspect = (name) => inspectFixture(browser, name, run);

test('a complete landmark structure passes', async () => {
  const result = await inspect('landmarks-valid.html');

  assert.equal(result.ok, true, JSON.stringify(result, null, 2));
  assert.equal(result.evidence.counts.main, 1);
  assert.equal(result.evidence.counts.navigation, 1);
  assert.equal(result.evidence.counts.banner, 1);
  assert.equal(result.evidence.counts.contentinfo, 1);
});

test('a page without a main landmark fails', async () => {
  const result = await inspect('landmarks-no-main.html');

  assert.equal(result.ok, false);
  assert.equal(result.evidence.violations[0].reason, 'no main landmark');
});

test('two main landmarks fail', async () => {
  const result = await inspect('landmarks-two-main.html');

  assert.equal(result.ok, false);
  assert.equal(result.evidence.violations[0].reason, 'multiple main landmarks');
});

test('repeated unnamed navigation fails', async () => {
  const result = await inspect('landmarks-nav-unnamed.html');

  assert.equal(result.ok, false);
  assert.match(result.evidence.violations[0].reason, /2 navigation landmarks, 2 unnamed/);
});

test('repeated navigation with distinct names passes', async () => {
  const result = await inspect('landmarks-nav-named.html');

  assert.equal(result.ok, true, JSON.stringify(result, null, 2));
  assert.equal(result.evidence.counts.navigation, 2);
});
