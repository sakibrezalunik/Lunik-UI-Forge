/**
 * CLI surface for the report formats.
 *
 * These assertions are deliberately browser-free: format validation happens
 * before a config is loaded, so a mistyped `--report` must fail immediately and
 * write nothing. The end-to-end generation is covered by the browser suite,
 * where a real verification run exists.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { FORMATS, parseFormats } from '../../tools/lib/reporters/index.js';

const PROJECT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function runCli(args) {
  return spawnSync(process.execPath, ['tools/visual-verify.js', ...args], {
    cwd: PROJECT,
    encoding: 'utf8',
    timeout: 60_000,
  });
}

test('the default report format is html', () => {
  assert.deepEqual(parseFormats([]), { formats: ['html'], unknown: [] });
});

test('all, none, comma lists and repeated flags are accepted', () => {
  assert.deepEqual(parseFormats(['all']).formats, [...FORMATS]);
  assert.deepEqual(parseFormats(['none']), { formats: [], unknown: [] });
  assert.deepEqual(parseFormats(['html,sarif']).formats, ['html', 'sarif']);
  assert.deepEqual(parseFormats(['junit', 'sarif']).formats, ['junit', 'sarif']);
  assert.deepEqual(parseFormats(['SARIF']).formats, ['sarif']);
  // Duplicates do not write a file twice.
  assert.deepEqual(parseFormats(['html', 'html,all']).formats, [...FORMATS]);
  // `none` wins over formats named alongside it, matching "write nothing".
  assert.deepEqual(parseFormats(['none,html']), { formats: [], unknown: [] });
});

test('unknown formats are reported rather than ignored', () => {
  const parsed = parseFormats(['html,jsunit']);
  assert.deepEqual(parsed.formats, ['html']);
  assert.deepEqual(parsed.unknown, ['jsunit']);
});

test('an unknown --report format fails before any verification runs', () => {
  const result = runCli(['--report', 'jsunit']);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /Unknown report format\(s\): jsunit\./);
  assert.match(result.stderr, /Nothing was verified and no report was written\./);
  assert.doesNotMatch(result.stdout, /verifying/);
});

test('--report needs a value', () => {
  const result = runCli(['--report']);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /Option\(s\) missing a value: --report\./);
});

test('--out with --report none is refused instead of being silently ignored', () => {
  const result = runCli(['--report', 'none', '--out', 'somewhere']);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /--out was given but --report none disables every format\./);
});

test('--help documents the reporting options', () => {
  const result = runCli(['--help']);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /--report <formats>/);
  assert.match(result.stdout, /--out <dir>/);
  assert.match(result.stdout, /html \(default\), junit,/);
});
