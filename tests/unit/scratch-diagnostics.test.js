/**
 * Failure diagnostics must survive a failing run and never outlive a passing one.
 *
 * These tests drive the real mechanism: `tests/fixtures/scratch/child.test.js`
 * runs under `node --test`, writes the same kinds of files a verification run
 * leaves behind, and registers its scratch directory with the same
 * `cleanupScratch()` the suites use. The harness therefore decides the exit code
 * exactly as it does in CI; nothing here fakes a verdict.
 *
 * The artifact root is redirected with `LUNIK_TEST_ARTIFACT_ROOT`, so these tests
 * never write into the repository's own `artifacts/ci-failure/`. Scratch data
 * lives under `tests/.tmp-test/scratch-diagnostics/`, inside the approved scratch
 * root; the external-directory cases deliberately use the system temporary
 * directory, because that is the situation the security invariant is about.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { cleanupScratch, SCRATCH_ROOT } from '../lib/scratch.js';

const PROJECT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const ROOT = path.join(PROJECT, 'tests', '.tmp-test', 'scratch-diagnostics');
const FIXTURE = path.join(PROJECT, 'tests', 'fixtures', 'scratch', 'child.test.js');
const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_TOTAL_BYTES = 50 * 1024 * 1024;

after(() => {
  cleanupScratch(ROOT);
});

/** A fresh case directory with its own scratch and redirect target. */
function caseDirs(name) {
  const base = path.join(ROOT, name);
  rmSync(base, { recursive: true, force: true });
  mkdirSync(base, { recursive: true });
  return { base, artifacts: path.join(base, 'artifacts') };
}

/** Write a map of posix-relative names to contents under `root`. */
function writeTree(root, files) {
  for (const [name, content] of Object.entries(files)) {
    const target = path.join(root, ...name.split('/'));
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
}

/** A scratch directory the test builds itself, registered by a prepared fixture. */
function preparedScratch(name, files = {}) {
  const { base, artifacts } = caseDirs(name);
  const scratch = path.join(base, 'scratch');
  mkdirSync(scratch, { recursive: true });
  writeTree(scratch, files);
  return { base, artifacts, scratch };
}

/** Run the fixture through the real test harness. */
function runFixture({
  scratch,
  extra,
  artifacts,
  suite = 'unit',
  fail = false,
  crlf = false,
  prepared = false,
  duplicate = false,
  runId,
  fault,
}) {
  const env = { ...process.env };
  // Under `node --test` this file runs as a child of the runner. Inheriting that
  // marker makes the grandchild below try to report to a harness that does not
  // exist for it, so it never runs its tests and exits 0 regardless.
  delete env.NODE_TEST_CONTEXT;
  delete env.LUNIK_TEST_SCRATCH_FAULT;

  return spawnSync(process.execPath, ['--test', FIXTURE], {
    cwd: PROJECT,
    encoding: 'utf8',
    timeout: 120_000,
    env: {
      ...env,
      FIXTURE_SCRATCH: scratch,
      ...(extra ? { FIXTURE_EXTRA_SCRATCH: extra } : {}),
      FIXTURE_FAIL: fail ? '1' : '0',
      FIXTURE_CRLF: crlf ? '1' : '0',
      FIXTURE_PREPARED: prepared ? '1' : '0',
      FIXTURE_DUPLICATE: duplicate ? '1' : '0',
      LUNIK_TEST_ARTIFACT_ROOT: artifacts,
      LUNIK_TEST_SUITE: suite,
      ...(runId ? { LUNIK_TEST_RUN_ID: runId } : {}),
      ...(fault ? { LUNIK_TEST_SCRATCH_FAULT: fault } : {}),
    },
  });
}

/** Run directories created under `artifacts/<suite>`, sorted. */
function runDirs(artifacts, suite = 'unit') {
  const dir = path.join(artifacts, suite);
  return existsSync(dir) ? readdirSync(dir).sort() : [];
}

/** The single run directory of a case, asserting there is exactly one. */
function onlyRunDir(artifacts, suite = 'unit') {
  const runs = runDirs(artifacts, suite);
  assert.equal(runs.length, 1, `expected one run directory, got ${runs.join(', ') || 'none'}`);
  return path.join(artifacts, suite, runs[0]);
}

/** Where a scratch path's files land inside a run directory. */
function preservedPath(runDir, absolute) {
  return path.join(runDir, ...path.relative(PROJECT, absolute).split(path.sep).join('/').split('/'));
}

/** Every regular file under a directory, as absolute paths. */
function walk(dir) {
  if (!existsSync(dir)) return [];
  const found = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) found.push(...walk(full));
    else if (entry.isFile()) found.push(full);
  }
  return found;
}

/** A unique directory in the system temp area, outside the project. */
function externalDir() {
  return mkdtempSync(path.join(os.tmpdir(), 'lunik-p382-'));
}

/**
 * Create a Windows junction (or a plain symbolic link elsewhere).
 *
 * Plain symlinks need Developer Mode or elevation on Windows; junctions do not,
 * which is why the tests use them for the directory case.
 *
 * @returns {{ok: true} | {ok: false, reason: string}}
 */
function makeLink(linkPath, target) {
  try {
    symlinkSync(target, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
    return { ok: true };
  } catch (error) {
    if (['EPERM', 'EACCES', 'ENOTSUP', 'EINVAL'].includes(error?.code)) {
      return { ok: false, reason: `${error.code} creating a link is not permitted here` };
    }
    throw error;
  }
}

test('a passing test file deletes its scratch and preserves nothing', () => {
  const { base, artifacts } = caseDirs('green');
  const scratch = path.join(base, 'scratch');

  const result = runFixture({ scratch, artifacts });

  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(existsSync(scratch), false, 'scratch must be removed after a green run');
  assert.deepEqual(runDirs(artifacts), [], 'a green run must not create an artifact directory');
});

test('a failing test file preserves its diagnostics and keeps the exit code', () => {
  const { base, artifacts } = caseDirs('red');
  const scratch = path.join(base, 'scratch');

  const result = runFixture({ scratch, artifacts, fail: true, crlf: true });

  assert.equal(result.status, 1, 'the fixture failure must still be the process exit code');
  assert.match(result.stdout + result.stderr, /controlled failure/, 'the failure must not be hidden');
  assert.equal(existsSync(scratch), false, 'scratch is removed once its evidence is copied');

  const runDir = onlyRunDir(artifacts);
  const reports = preservedPath(runDir, scratch);
  const preserved = path.join(reports, 'reports');

  for (const name of ['report.json', 'report.html', 'shot.png', 'crlf.txt']) {
    assert.ok(existsSync(path.join(preserved, name)), `${name} must be preserved`);
    assert.ok(statSync(path.join(preserved, name)).size > 0, `${name} must not be empty`);
  }

  for (const name of ['.env', 'cookies.json', 'storage-state.json', 'debug.weird']) {
    assert.equal(
      existsSync(path.join(preserved, name)),
      false,
      `${name} must not be preserved`,
    );
  }

  assert.ok(existsSync(path.join(runDir, 'SUMMARY.txt')), 'a summary must identify the artifact');

  const summary = readFileSync(path.join(runDir, 'SUMMARY.txt'), 'utf8');
  assert.match(summary, /exit code:\s+1/);
  assert.match(summary, /suite:\s+unit/);
  assert.match(summary, /cookies\.json/, 'excluded files are named in the summary');
  assert.match(summary, /debug\.weird/, 'unsupported types are named in the summary');
});

test('a run without preservable content creates no directory at all (D1: empty scratch)', () => {
  const { artifacts } = preparedScratch('empty');

  const result = runFixture({
    scratch: path.join(ROOT, 'empty', 'scratch'),
    artifacts,
    fail: true,
    prepared: true,
  });

  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.equal(existsSync(artifacts), false, 'no artifact directory, suite directory or run directory');
  assert.equal(
    existsSync(path.join(ROOT, 'empty', 'scratch')),
    false,
    'the empty scratch is still cleaned up after a red run',
  );
  assert.match(result.stdout + result.stderr, /no preservable diagnostics/);
});

test('a scratch holding only refused names creates no run directory (D1)', () => {
  const { artifacts, scratch } = preparedScratch('denied-only', {
    'reports/.env': 'SECRET=super-secret-value\n',
    'reports/cookies.json': '[]\n',
    'reports/notes.zip': 'binary\n',
    'empty-dir/.keep': '',
  });
  rmSync(path.join(scratch, 'empty-dir', '.keep'));

  const result = runFixture({ scratch, artifacts, fail: true, prepared: true });

  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.deepEqual(runDirs(artifacts), [], 'nothing eligible means nothing to upload');
  assert.equal(existsSync(scratch), false, 'the scratch is removed once nothing needs keeping');
});

test('a scratch holding only an oversized file creates no run directory (D1)', () => {
  const { artifacts, scratch } = preparedScratch('oversized-only');
  mkdirSync(path.join(scratch, 'reports'), { recursive: true });
  writeFileSync(path.join(scratch, 'reports', 'huge.png'), Buffer.alloc(MAX_FILE_BYTES + 1, 0x61));

  const result = runFixture({ scratch, artifacts, fail: true, prepared: true });

  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.deepEqual(runDirs(artifacts), [], 'an oversized-only scratch leaves no artifact directory');
});

test('a scratch holding only a link creates no run directory (D1)', (t) => {
  const { artifacts, scratch } = preparedScratch('link-only');
  const outside = externalDir();
  try {
    const link = makeLink(path.join(scratch, 'linked'), outside);
    if (!link.ok) return t.skip(link.reason);

    const result = runFixture({ scratch, artifacts, fail: true, prepared: true });

    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.deepEqual(runDirs(artifacts), [], 'a link is not preservable content');
    assert.equal(existsSync(outside), true, 'the link target is never removed');
  } finally {
    rmSync(outside, { recursive: true, force: true });
  }
});

test('a mixed scratch preserves the eligible sibling and names the rejected ones', () => {
  const { artifacts, scratch } = preparedScratch('mixed', {
    'reports/report.json': '{"ok":false}\n',
    'reports/.env': 'SECRET=super-secret-value\n',
    'reports/debug.weird': 'unsupported\n',
  });
  writeFileSync(path.join(scratch, 'reports', 'huge.png'), Buffer.alloc(MAX_FILE_BYTES + 1, 0x61));

  const result = runFixture({ scratch, artifacts, fail: true, prepared: true });
  assert.equal(result.status, 1, result.stdout + result.stderr);

  const runDir = onlyRunDir(artifacts);
  const reports = path.join(preservedPath(runDir, scratch), 'reports');
  assert.equal(readFileSync(path.join(reports, 'report.json'), 'utf8'), '{"ok":false}\n');
  for (const name of ['.env', 'debug.weird', 'huge.png']) {
    assert.equal(existsSync(path.join(reports, name)), false, `${name} must stay out of the artifact`);
  }

  const summary = readFileSync(path.join(runDir, 'SUMMARY.txt'), 'utf8');
  assert.match(summary, /excluded by name policy/);
  assert.match(summary, /unsupported type/);
  assert.match(summary, /larger than 5\.0 MiB/);
});

test('a copy failure after discovery removes the run directory it just made (D1)', () => {
  const { artifacts, scratch } = preparedScratch('copy-failure', {
    'reports/report.json': '{"ok":false}\n',
  });

  const result = runFixture({
    scratch,
    artifacts,
    fail: true,
    prepared: true,
    fault: 'disappear',
  });

  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.deepEqual(runDirs(artifacts), [], 'no empty run directory survives a failed copy');
  assert.equal(existsSync(scratch), true, 'the scratch is kept when nothing could be preserved');
  assert.match(result.stdout + result.stderr, /diagnostics were not fully preserved/);
});

test('an external file is neither copied nor deleted and its path is not disclosed (D2)', () => {
  const { artifacts, scratch } = preparedScratch('external-file', {
    'reports/report.json': '{"ok":false}\n',
  });
  const outside = externalDir();
  const externalFile = path.join(outside, 'user-data.json');
  const payload = '{"owner":"local user","keep":true}\n';
  writeFileSync(externalFile, payload, 'utf8');

  try {
    const result = runFixture({
      scratch,
      artifacts,
      extra: externalFile,
      fail: true,
      prepared: true,
    });

    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.equal(readFileSync(externalFile, 'utf8'), payload, 'the external file is byte-identical');
    assert.match(result.stdout + result.stderr, /refused 1 path\(s\) outside tests\/\.tmp-test/);

    const runDir = onlyRunDir(artifacts);
    assert.equal(
      readFileSync(path.join(preservedPath(runDir, scratch), 'reports', 'report.json'), 'utf8'),
      '{"ok":false}\n',
      'the unrelated approved scratch is still preserved',
    );
    assert.equal(existsSync(scratch), false, 'the approved scratch is cleaned after preserving');

    const summary = readFileSync(path.join(runDir, 'SUMMARY.txt'), 'utf8');
    assert.match(summary, /external scratch path refused/, 'a generic refusal is recorded');
    assert.equal(summary.includes(outside), false, 'no absolute external path reaches the summary');
    assert.equal(summary.includes('user-data.json'), false, 'no external file name reaches the summary');

    for (const file of walk(runDir)) {
      assert.equal(
        readFileSync(file, 'latin1').includes(outside),
        false,
        `external path leaked into ${path.relative(runDir, file)}`,
      );
    }
  } finally {
    rmSync(outside, { recursive: true, force: true });
  }
});

test('an external directory and its contents survive a failed run untouched (D2)', () => {
  const { artifacts, scratch } = preparedScratch('external-dir', {
    'reports/report.json': '{"ok":false}\n',
  });
  const outside = externalDir();
  writeTree(outside, {
    'notes.txt': 'keep me\n',
    'nested/deep/data.json': '{"keep":true}\n',
  });

  try {
    const result = runFixture({
      scratch,
      artifacts,
      extra: outside,
      fail: true,
      prepared: true,
    });

    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.equal(readFileSync(path.join(outside, 'notes.txt'), 'utf8'), 'keep me\n');
    assert.equal(readFileSync(path.join(outside, 'nested', 'deep', 'data.json'), 'utf8'), '{"keep":true}\n');

    const runDir = onlyRunDir(artifacts);
    assert.equal(
      walk(runDir).some((file) => file.includes('nested')),
      false,
      'nothing from the external tree is copied',
    );
  } finally {
    rmSync(outside, { recursive: true, force: true });
  }
});

test('an external target is preserved in place even when it is the only registration (D2)', () => {
  const { artifacts } = caseDirs('external-only');
  const outside = externalDir();
  writeFileSync(path.join(outside, 'only.txt'), 'precious\n', 'utf8');

  try {
    const result = runFixture({ scratch: outside, artifacts, fail: true });

    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.equal(readFileSync(path.join(outside, 'only.txt'), 'utf8'), 'precious\n');
    assert.equal(existsSync(artifacts), false, 'no artifact directory is created for a refused path');
    assert.match(result.stdout + result.stderr, /external scratch path refused|outside tests\/\.tmp-test/);
  } finally {
    rmSync(outside, { recursive: true, force: true });
  }
});

test('a path that escapes through ".." is refused and left intact (D2)', () => {
  const escape = path.join(PROJECT, 'tests', `p382-escape-${process.pid}`);
  const { artifacts } = caseDirs('escape');
  mkdirSync(escape, { recursive: true });
  writeFileSync(path.join(escape, 'keep.txt'), 'keep\n', 'utf8');

  try {
    // Resolves to tests/p382-escape-<pid>, one level above the approved root.
    const escaping = path.join(SCRATCH_ROOT, '..', path.basename(escape));
    const result = runFixture({ scratch: escaping, artifacts, fail: true });

    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.equal(readFileSync(path.join(escape, 'keep.txt'), 'utf8'), 'keep\n');
    assert.equal(existsSync(escape), true, 'the escaped path is not deleted');
    assert.equal(existsSync(artifacts), false, 'nothing outside the approved root is preserved');
  } finally {
    rmSync(escape, { recursive: true, force: true });
  }
});

test('a junction registered as a scratch target is refused and its target survives (D2)', (t) => {
  const { artifacts } = caseDirs('link-target');
  const outside = externalDir();
  writeFileSync(path.join(outside, 'secret.txt'), 'outside data\n', 'utf8');
  const link = path.join(ROOT, 'link-target', 'registered-link');

  try {
    const made = makeLink(link, outside);
    if (!made.ok) return t.skip(made.reason);

    const result = runFixture({ scratch: link, artifacts, fail: true });

    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.equal(readFileSync(path.join(outside, 'secret.txt'), 'utf8'), 'outside data\n');
    assert.equal(existsSync(link), true, 'a refused link is preserved in place');
    assert.equal(existsSync(artifacts), false, 'a link is never traversed for preservation');
  } finally {
    rmSync(outside, { recursive: true, force: true });
  }
});

test('multiple approved scratch paths are all preserved exactly once', () => {
  const { base, artifacts } = caseDirs('multi');
  const first = path.join(base, 'scratch-a');
  const second = path.join(base, 'scratch-b');
  mkdirSync(first, { recursive: true });
  mkdirSync(second, { recursive: true });
  writeFileSync(path.join(first, 'a.json'), '{"a":1}\n', 'utf8');
  writeFileSync(path.join(second, 'b.json'), '{"b":2}\n', 'utf8');

  const result = runFixture({ scratch: first, extra: second, artifacts, fail: true, prepared: true });

  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.equal(existsSync(first), false);
  assert.equal(existsSync(second), false);

  const runDir = onlyRunDir(artifacts);
  assert.equal(readFileSync(path.join(preservedPath(runDir, first), 'a.json'), 'utf8'), '{"a":1}\n');
  assert.equal(readFileSync(path.join(preservedPath(runDir, second), 'b.json'), 'utf8'), '{"b":2}\n');

  const summary = readFileSync(path.join(runDir, 'SUMMARY.txt'), 'utf8');
  assert.match(summary, /preserved files \(2\)/);
  assert.match(summary, /scratch roots \(2\)/);
});

test('registering the same scratch twice preserves it once', () => {
  const { artifacts, scratch } = preparedScratch('duplicate', {
    'one.json': '{"one":1}\n',
    'two.json': '{"two":2}\n',
  });

  const result = runFixture({ scratch, artifacts, fail: true, prepared: true, duplicate: true });

  assert.equal(result.status, 1, result.stdout + result.stderr);
  const runDir = onlyRunDir(artifacts);
  const summary = readFileSync(path.join(runDir, 'SUMMARY.txt'), 'utf8');
  assert.match(summary, /preserved files \(2\)/, 'duplicate registration must not duplicate files');
  assert.equal(walk(runDir).filter((file) => file.endsWith('one.json')).length, 1);
});

test('one refused path does not stop an approved path being cleaned on a green run', () => {
  const { artifacts, scratch } = preparedScratch('mixed-green', {
    'report.json': '{"ok":true}\n',
  });
  const outside = externalDir();
  writeFileSync(path.join(outside, 'keep.txt'), 'keep\n', 'utf8');

  try {
    const result = runFixture({ scratch, artifacts, extra: outside, fail: false, prepared: true });

    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.equal(existsSync(scratch), false, 'the approved scratch is still cleaned up');
    assert.equal(readFileSync(path.join(outside, 'keep.txt'), 'utf8'), 'keep\n');
    assert.deepEqual(runDirs(artifacts), [], 'a green run creates no artifact');
  } finally {
    rmSync(outside, { recursive: true, force: true });
  }
});

test('an oversized file is rejected while its eligible sibling is preserved', () => {
  const { artifacts, scratch } = preparedScratch('per-file-limit');
  mkdirSync(path.join(scratch, 'reports'), { recursive: true });
  writeFileSync(path.join(scratch, 'reports', 'small.json'), '{"small":true}\n', 'utf8');
  writeFileSync(path.join(scratch, 'reports', 'huge.png'), Buffer.alloc(MAX_FILE_BYTES + 1, 0x61));

  const result = runFixture({ scratch, artifacts, fail: true, prepared: true });
  assert.equal(result.status, 1, result.stdout + result.stderr);

  const runDir = onlyRunDir(artifacts);
  const reports = path.join(preservedPath(runDir, scratch), 'reports');
  assert.ok(existsSync(path.join(reports, 'small.json')), 'the sibling is preserved');
  assert.equal(existsSync(path.join(reports, 'huge.png')), false, 'the oversized file is not copied');
  assert.equal(existsSync(scratch), false, 'the scratch is cleaned once the eligible sibling is copied');
  assert.match(readFileSync(path.join(runDir, 'SUMMARY.txt'), 'utf8'), /larger than 5\.0 MiB/);
});

test('a junction inside scratch is refused and its target is never traversed', (t) => {
  const { artifacts, scratch } = preparedScratch('link-inside', {
    'report.json': '{"ok":false}\n',
  });
  const outside = externalDir();
  writeTree(outside, { 'secret.json': '{"secret":true}\n' });

  try {
    const made = makeLink(path.join(scratch, 'linked'), outside);
    if (!made.ok) return t.skip(made.reason);

    const result = runFixture({ scratch, artifacts, fail: true, prepared: true });
    assert.equal(result.status, 1, result.stdout + result.stderr);

    const runDir = onlyRunDir(artifacts);
    const files = walk(runDir);
    assert.equal(
      files.some((file) => path.basename(file) === 'secret.json'),
      false,
      'the junction target is not copied',
    );
    assert.equal(readFileSync(path.join(outside, 'secret.json'), 'utf8'), '{"secret":true}\n');
    assert.match(readFileSync(path.join(runDir, 'SUMMARY.txt'), 'utf8'), /symbolic link/);
  } finally {
    rmSync(outside, { recursive: true, force: true });
  }
});

test('the per-run ceiling stops copying without exceeding 50 MiB', () => {
  const { artifacts, scratch } = preparedScratch('total-ceiling');
  const reports = path.join(scratch, 'reports');
  mkdirSync(reports, { recursive: true });

  const chunk = Buffer.alloc(MAX_FILE_BYTES, 0x61);
  for (let index = 0; index < 11; index += 1) {
    writeFileSync(path.join(reports, `chunk-${String(index).padStart(2, '0')}.log`), chunk);
  }

  const result = runFixture({ scratch, artifacts, fail: true, prepared: true });
  assert.equal(result.status, 1, result.stdout + result.stderr);

  const runDir = onlyRunDir(artifacts);
  const preserved = walk(path.join(runDir, path.relative(PROJECT, scratch), 'reports'));
  assert.equal(preserved.length, 10, 'ten 5 MiB chunks fit under the 50 MiB ceiling');

  const total = preserved.reduce((sum, file) => sum + statSync(file).size, 0);
  assert.ok(total <= MAX_TOTAL_BYTES, `preserved ${total} bytes, above the ceiling`);
  for (const file of preserved) {
    assert.equal(statSync(file).size, MAX_FILE_BYTES, `${path.basename(file)} must be complete`);
  }

  assert.equal(
    preserved.some((file) => file.endsWith('chunk-10.log')),
    false,
    'the file crossing the ceiling is not presented as a valid artifact',
  );

  const summary = readFileSync(path.join(runDir, 'SUMMARY.txt'), 'utf8');
  assert.match(summary, /run size ceiling reached/);
  assert.match(summary, /chunk-10\.log/);
});

test('preserved files are byte-identical, including CRLF content', () => {
  const { base, artifacts } = caseDirs('bytes');
  const scratch = path.join(base, 'scratch');

  const result = runFixture({ scratch, artifacts, fail: true, crlf: true });
  assert.equal(result.status, 1, result.stdout + result.stderr);

  const runDir = onlyRunDir(artifacts);
  const reports = path.join(preservedPath(runDir, scratch), 'reports');

  assert.equal(readFileSync(path.join(reports, 'crlf.txt'), 'utf8'), 'first\r\nsecond\r\n');
  assert.deepEqual(readFileSync(path.join(reports, 'shot.png')), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
});

test('no secret value reaches the preserved artifact', () => {
  const { base, artifacts } = caseDirs('secrets');
  const scratch = path.join(base, 'scratch');

  const result = runFixture({ scratch, artifacts, fail: true });
  assert.equal(result.status, 1, result.stdout + result.stderr);

  const runDir = onlyRunDir(artifacts);
  const files = walk(runDir);
  assert.ok(files.length > 0, 'the fixture must preserve something for this test to mean anything');

  for (const file of files) {
    const text = readFileSync(file, 'latin1');
    assert.equal(
      text.includes('super-secret-value'),
      false,
      `secret leaked into ${path.relative(runDir, file)}`,
    );
  }

  const names = files.map((file) => path.basename(file));
  for (const denied of ['.env', 'cookies.json', 'storage-state.json']) {
    assert.equal(names.includes(denied), false, `${denied} must never be copied`);
  }
});

test('a failing file and a passing file in one run do not interfere', () => {
  const base = path.join(ROOT, 'multi-run');
  rmSync(base, { recursive: true, force: true });
  const artifacts = path.join(base, 'artifacts');
  const okScratch = path.join(base, 'ok');
  const badScratch = path.join(base, 'bad');

  const ok = runFixture({ scratch: okScratch, artifacts });
  const bad = runFixture({ scratch: badScratch, artifacts, fail: true });

  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.equal(bad.status, 1, bad.stdout + bad.stderr);

  assert.equal(existsSync(okScratch), false, 'the passing file still cleans its scratch');
  assert.equal(existsSync(badScratch), false, 'the failing file cleans after preserving');

  const runDir = onlyRunDir(artifacts);
  assert.ok(
    existsSync(preservedPath(runDir, badScratch)),
    'the failing file’s diagnostics are the ones preserved',
  );
  assert.equal(
    existsSync(preservedPath(runDir, okScratch)),
    false,
    'the passing file’s scratch must not be copied',
  );
});

test('pre-existing files in the artifact root are untouched', () => {
  const { base, artifacts } = caseDirs('existing');
  const scratch = path.join(base, 'scratch');

  mkdirSync(path.join(artifacts, 'stale'), { recursive: true });
  writeFileSync(path.join(artifacts, 'keep-me.txt'), 'user data\n', 'utf8');
  writeFileSync(path.join(artifacts, 'stale', 'old.txt'), 'older run\n', 'utf8');

  const result = runFixture({ scratch, artifacts, fail: true });
  assert.equal(result.status, 1, result.stdout + result.stderr);

  assert.equal(readFileSync(path.join(artifacts, 'keep-me.txt'), 'utf8'), 'user data\n');
  assert.equal(readFileSync(path.join(artifacts, 'stale', 'old.txt'), 'utf8'), 'older run\n');
  assert.equal(runDirs(artifacts).length, 1, 'the new run is added beside the existing data');
});

test('a run-id collision never overwrites an existing directory', () => {
  const { base, artifacts } = caseDirs('collision');
  const scratch = path.join(base, 'scratch');
  const runId = 'fixed-run-id';

  const existing = path.join(artifacts, 'unit', runId);
  mkdirSync(existing, { recursive: true });
  writeFileSync(path.join(existing, 'preexisting.txt'), 'do not overwrite\n', 'utf8');

  const result = runFixture({ scratch, artifacts, fail: true, runId });
  assert.equal(result.status, 1, result.stdout + result.stderr);

  assert.equal(readFileSync(path.join(existing, 'preexisting.txt'), 'utf8'), 'do not overwrite\n');
  assert.deepEqual(runDirs(artifacts), [runId, `${runId}-2`].sort());
});

test('a preservation failure keeps the scratch and does not mask the test failure', () => {
  const { base, artifacts } = caseDirs('unwritable');
  const scratch = path.join(base, 'scratch');

  // Make the artifact root un-creatable by occupying its path with a file.
  writeFileSync(artifacts, 'not a directory\n', 'utf8');

  const result = runFixture({ scratch, artifacts, fail: true });

  assert.equal(result.status, 1, 'cleanup must never replace the real exit code');
  // `node --test` folds a test file's stderr into the runner's stdout.
  const output = result.stdout + result.stderr;
  assert.match(output, /controlled failure/, 'the real failure is still reported');
  assert.equal(existsSync(scratch), true, 'the scratch is kept when it could not be preserved');
  assert.match(output, /diagnostics were not fully preserved|could not finalize/);
});
