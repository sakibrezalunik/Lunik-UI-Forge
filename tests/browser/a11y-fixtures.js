/**
 * Shared loader for the accessibility fixtures.
 *
 * Not named `*.test.js` on purpose: `tests/run.js` discovers test files by that
 * suffix, and this module is a helper, not a suite.
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'a11y');

export function fixtureFile(name) {
  return path.join(FIXTURES, name);
}

export async function loadFixture(name) {
  return readFile(fixtureFile(name), 'utf8');
}

/**
 * Open a fixture in a fresh context. The caller owns the context and must close
 * it; every test below uses try/finally.
 */
export async function openFixture(browser, name, viewport = { width: 800, height: 600 }) {
  const context = await browser.newContext({ viewport, reducedMotion: 'reduce' });
  const page = await context.newPage();
  await page.setContent(await loadFixture(name), { waitUntil: 'load' });
  return { context, page };
}

/** Run one check against one fixture, closing the context afterwards. */
export async function inspectFixture(browser, name, run, checkConfig = {}, viewport) {
  const { context, page } = await openFixture(browser, name, viewport);
  try {
    return await run({ page, checkConfig });
  } finally {
    await context.close();
  }
}
