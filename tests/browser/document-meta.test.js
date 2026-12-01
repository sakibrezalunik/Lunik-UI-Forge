/**
 * Document title and language, read from the rendered document.
 */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright';
import { run } from '../../tools/lib/checks/document-meta.js';
import { inspectFixture } from './a11y-fixtures.js';

let browser;

before(async () => {
  browser = await chromium.launch();
});

after(async () => {
  await browser?.close();
});

const inspect = (name) => inspectFixture(browser, name, run);

test('a titled, language-tagged document passes', async () => {
  const result = await inspect('meta-valid.html');

  assert.equal(result.ok, true, JSON.stringify(result, null, 2));
  assert.equal(result.evidence.document.lang, 'en');
  assert.equal(result.evidence.violations.length, 0);
  assert.equal(result.evidence.advisories.length, 0);
});

test('a missing title fails', async () => {
  const result = await inspect('meta-missing-title.html');

  assert.equal(result.ok, false);
  assert.equal(result.evidence.violations[0].reason, 'missing <title>');
  assert.equal(result.evidence.violations[0].wcag, '2.4.2 Page Titled (A)');
});

test('a missing language fails', async () => {
  const result = await inspect('meta-missing-lang.html');

  assert.equal(result.ok, false);
  assert.equal(result.evidence.violations[0].reason, 'missing document language');
  assert.equal(result.evidence.violations[0].wcag, '3.1.1 Language of Page (A)');
});

test('an implausible language and placeholder title are advisories only', async () => {
  const result = await inspect('meta-suspicious-lang.html');

  assert.equal(result.ok, true, 'neither finding is an AC failure');
  assert.equal(result.evidence.violations.length, 0);
  assert.ok(result.evidence.advisories.length >= 2, JSON.stringify(result.evidence.advisories));
  assert.ok(result.evidence.advisories.some((entry) => /BCP-47/.test(entry.reason)));
});
