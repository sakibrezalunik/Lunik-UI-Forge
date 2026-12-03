#!/usr/bin/env node
/**
 * Portable test discovery.
 *
 * A quoted recursive glob passed to `node --test` only works from Node.js 21
 * onward: before that, the test runner treats its argument as a literal path,
 * so the run fails with "Could not find". Unquoted globs are worse — the shell
 * expands them on POSIX but cmd.exe does not on Windows, so one script behaves
 * differently per platform.
 *
 * This launcher resolves the files itself and passes explicit paths to
 * `node --test`, which every supported Node.js version accepts. That keeps the
 * declared minimum (>=20.11.0) honest without adding a dependency.
 *
 *   node tests/run.js unit      unit tests (one drives a real verification)
 *   node tests/run.js browser   browser/integration tests
 *   node tests/run.js all       both suites
 *
 * Extra arguments are forwarded to `node --test` before the file list, e.g.
 *   node tests/run.js unit --test-reporter=spec
 */
import { spawn } from 'node:child_process';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TESTS_DIR = path.dirname(fileURLToPath(import.meta.url));

/** Suite name -> directories to search, relative to this file. */
const SUITES = new Map([
  ['unit', ['unit']],
  ['browser', ['browser']],
  ['all', ['unit', 'browser']],
]);

/**
 * Collect `*.test.js` files under `dir`, recursively, in a deterministic order.
 *
 * Only directories are sorted explicitly; the final list is sorted again by
 * full path so the execution order does not depend on filesystem read order.
 *
 * @param {string} dir absolute directory
 * @param {string[]} found accumulator
 */
async function collect(dir, found) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if (error?.code === 'ENOENT') return;
    throw error;
  }

  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      await collect(full, found);
    } else if (entry.isFile() && entry.name.endsWith('.test.js')) {
      found.push(full);
    }
  }
}

async function main() {
  const [suiteName = 'all', ...forwarded] = process.argv.slice(2);

  if (suiteName === '--help' || suiteName === '-h') {
    process.stdout.write(
      'Usage: node tests/run.js [unit|browser|all] [extra node --test arguments]\n',
    );
    return 0;
  }

  const dirs = SUITES.get(suiteName);
  if (!dirs) {
    process.stderr.write(
      `Unknown test suite "${suiteName}". Use one of: ${[...SUITES.keys()].join(', ')}.\n`,
    );
    return 2;
  }

  const files = [];
  for (const name of dirs) {
    await collect(path.join(TESTS_DIR, name), files);
  }
  files.sort((a, b) => a.localeCompare(b));

  // A suite that silently discovered nothing would report success. Treat an
  // empty discovery as a failure so a renamed directory cannot look green.
  if (files.length === 0) {
    process.stderr.write(
      `No *.test.js files found for the "${suiteName}" suite under ${path.join(TESTS_DIR, dirs.join(', '))}.\n`,
    );
    return 1;
  }

  process.stdout.write(`Running ${files.length} test file(s) in the "${suiteName}" suite.\n`);

  return await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--test', ...forwarded, ...files], {
      stdio: 'inherit',
      cwd: process.cwd(),
      // Labels the directory tests/lib/scratch.js preserves a failing file's
      // diagnostics in: artifacts/ci-failure/<suite>/<run-id>/.
      env: { ...process.env, LUNIK_TEST_SUITE: suiteName },
    });

    child.on('error', reject);
    child.on('exit', (code, signal) => {
      if (signal) {
        process.stderr.write(`Test runner terminated by signal ${signal}.\n`);
        resolve(1);
        return;
      }
      resolve(code ?? 1);
    });
  });
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error) => {
    process.stderr.write(`Could not run the test suite: ${error?.message ?? error}\n`);
    process.exitCode = 1;
  });
