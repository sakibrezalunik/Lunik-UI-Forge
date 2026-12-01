/**
 * The CI configuration must stay byte-for-byte equivalent to the project
 * configuration except for the visual check.
 *
 * The alternative — generating the CI config inside the workflow — trades one
 * duplicate file for an untested shell one-liner. A committed file plus this
 * guard keeps the CI gate reviewable, and fails loudly the moment the two drift
 * apart (for example when a page, viewport, interaction or severity changes).
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const PROJECT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

async function load(relative) {
  return JSON.parse(await readFile(path.join(PROJECT, relative), 'utf8'));
}

test('tests/ci.config.json differs from lunik.config.json only in checks.visual.enabled', async () => {
  const root = await load('lunik.config.json');
  const ci = await load('tests/ci.config.json');

  assert.equal(ci.checks.visual.enabled, false, 'CI must not compare pixels without baselines');
  assert.notEqual(
    root.checks.visual.enabled,
    false,
    'the shipped default must keep visual comparison enabled',
  );

  // Put everything back and the two objects must be identical: one documented
  // difference, nothing accidental.
  const restored = structuredClone(ci);
  restored.checks.visual.enabled = root.checks.visual.enabled;
  delete restored.$comment;
  const expected = structuredClone(root);
  delete expected.$comment;

  assert.deepEqual(restored, expected);
});

test('the CI configuration keeps every non-visual check enabled at its project severity', async () => {
  const root = await load('lunik.config.json');
  const ci = await load('tests/ci.config.json');

  const nonVisual = Object.keys(root.checks).filter((name) => name !== 'visual');
  assert.equal(nonVisual.length, 16, 'expected sixteen non-visual checks');

  for (const name of nonVisual) {
    assert.equal(ci.checks[name].enabled, root.checks[name].enabled, `${name}.enabled differs`);
    assert.equal(ci.checks[name].severity, root.checks[name].severity, `${name}.severity differs`);
  }

  // Even while disabled, the severity stays "error" so re-enabling it in CI
  // would fail the build rather than quietly downgrade to a warning.
  assert.equal(ci.checks.visual.severity, 'error');
  assert.deepEqual(ci.pages, root.pages);
  assert.deepEqual(ci.viewports, root.viewports);
});
