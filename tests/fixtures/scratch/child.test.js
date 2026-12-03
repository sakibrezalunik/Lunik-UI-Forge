/**
 * Fixture for tests/unit/scratch-diagnostics.test.js — not part of any suite.
 *
 * `tests/run.js` only collects `tests/unit` and `tests/browser`, so this file is
 * never discovered by `npm test`. It is executed directly with `node --test` so
 * the real `node:test` harness decides the exit code, exactly as in production.
 *
 * Environment:
 *   FIXTURE_SCRATCH        absolute scratch directory to register (required)
 *   FIXTURE_EXTRA_SCRATCH  a second path to register with the same call
 *   FIXTURE_PREPARED       "1" to leave the scratch as the parent built it
 *                          instead of writing the default diagnostic files
 *   FIXTURE_DUPLICATE      "1" to register the primary scratch a second time
 *   FIXTURE_FAIL           "1" to fail the only test
 *   FIXTURE_CRLF           "1" to also write a CRLF text file
 */
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';
import { cleanupScratch } from '../../lib/scratch.js';

const scratch = process.env.FIXTURE_SCRATCH;
if (!scratch) throw new Error('FIXTURE_SCRATCH is required');

const extra = process.env.FIXTURE_EXTRA_SCRATCH;
const prepared = process.env.FIXTURE_PREPARED === '1';

if (!prepared) {
  const reports = path.join(scratch, 'reports');
  mkdirSync(reports, { recursive: true });

  // Allowlisted diagnostics, as a real verification run would leave behind.
  writeFileSync(path.join(reports, 'report.json'), '{"summary":{"fail":1}}\n', 'utf8');
  writeFileSync(path.join(reports, 'report.html'), '<!doctype html><h1>report</h1>\n', 'utf8');
  writeFileSync(path.join(reports, 'shot.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));

  // Things the contract must refuse.
  writeFileSync(path.join(reports, '.env'), 'SECRET=super-secret-value\n', 'utf8');
  writeFileSync(path.join(reports, 'cookies.json'), '[{"name":"session"}]\n', 'utf8');
  writeFileSync(path.join(reports, 'storage-state.json'), '{"cookies":[]}\n', 'utf8');
  writeFileSync(path.join(reports, 'debug.weird'), 'unsupported extension\n', 'utf8');

  if (process.env.FIXTURE_CRLF === '1') {
    writeFileSync(path.join(reports, 'crlf.txt'), 'first\r\nsecond\r\n', 'utf8');
  }
}

after(() => {
  // The production contract: deleted on a green run, preserved on a red one.
  cleanupScratch(scratch, ...(extra ? [extra] : []));
  if (process.env.FIXTURE_DUPLICATE === '1') cleanupScratch(scratch);
});

test('the fixture verification run', () => {
  if (process.env.FIXTURE_FAIL === '1') {
    assert.fail('controlled failure: the fixture verification found a defect');
  }
});
