/**
 * Project-root and page-path resolution.
 *
 * A page `path` is served from the project root, while `--config` may point at
 * any file. Those two facts together are a trap: pointing at a config that
 * belongs to another checkout used to resolve its pages against whatever
 * directory you happened to be standing in, and the only symptom was a run full
 * of 404s. `--plan` must name that mismatch and stop, and an explicit `--root`
 * must make the same invocation work from anywhere.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { cleanupScratch } from '../lib/scratch.js';

const PROJECT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const CLI = path.join(PROJECT, 'tools', 'visual-verify.js');
const TMP = path.join(PROJECT, 'tests', '.tmp-test/path-resolution');

after(async () => {
  cleanupScratch(TMP);
});

/** Run the CLI from a working directory that is not the project root. */
function runFrom(cwd, args) {
  return spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8', timeout: 60_000 });
}

async function writeProjectConfig(dir, config) {
  await mkdir(dir, { recursive: true });
  await writeFile(
    path.join(dir, 'lunik.config.json'),
    `${JSON.stringify(
      {
        viewports: [{ name: 'desktop', width: 1440, height: 900 }],
        checks: { visual: { enabled: false } },
        pages: [{ id: 'demo', path: '/index.html' }],
        ...config,
      },
      null,
      2,
    )}\n`,
  );
}

test('the shipped config resolves its examples from an external working directory with --root', async () => {
  await rm(TMP, { recursive: true, force: true });
  const cwd = path.join(TMP, 'elsewhere');
  await mkdir(cwd, { recursive: true });

  const result = runFrom(cwd, ['--plan', '--root', PROJECT, '--config', 'lunik.config.json']);

  assert.equal(result.status, 0, result.stdout + result.stderr);
  // The printed root is the real directory, whatever the checkout is called.
  assert.ok(
    result.stdout.includes(`Project root : ${PROJECT}`),
    `the plan must name the actual project root:\n${result.stdout}`,
  );
  assert.match(result.stdout, /saas-dashboard\s+\/examples\/saas-dashboard\/index\.html\s*$/m);
  assert.doesNotMatch(result.stdout, /\(missing\)/);
  // The printed commands must still work outside the project directory.
  assert.match(result.stdout, /--root/);
});

test('a config from another checkout is refused instead of resolving against the current directory', async () => {
  await rm(TMP, { recursive: true, force: true });
  const cwd = path.join(TMP, 'elsewhere');
  await mkdir(cwd, { recursive: true });

  const result = runFrom(cwd, ['--plan', '--config', path.join(PROJECT, 'lunik.config.json')]);

  assert.equal(result.status, 2, result.stdout + result.stderr);
  assert.match(result.stderr, /2 configured page files are missing from the project root/);
  assert.match(result.stderr, /saas-dashboard: \/examples\/saas-dashboard\/index\.html/);
  assert.match(result.stderr, /served relative to the project root, not relative to the configuration file/);
  assert.match(result.stderr, /pass --root/);
  // It must not print a command it knows will fail.
  assert.doesNotMatch(result.stdout, /Run the verification:/);
});

test('a configured page path that does not exist under the root is a configuration error', async () => {
  await rm(TMP, { recursive: true, force: true });
  const project = path.join(TMP, 'broken-project');
  await writeProjectConfig(project, { pages: [{ id: 'ghost', path: '/does-not-exist.html' }] });

  const result = runFrom(PROJECT, ['--plan', '--root', project]);

  assert.equal(result.status, 2, result.stdout + result.stderr);
  assert.match(result.stdout, /ghost\s+\/does-not-exist\.html\s+\(missing\)/);
  assert.match(result.stderr, /Configuration error: 1 configured page file is missing/);
  assert.match(result.stderr, /Nothing was verified and no report was written/);
});

test('a page served by url is not required to exist on disk', async () => {
  await rm(TMP, { recursive: true, force: true });
  const project = path.join(TMP, 'url-project');
  await writeProjectConfig(project, {
    pages: [{ id: 'live', path: '/not-served-anyway.html', url: 'http://127.0.0.1:4173/' }],
  });

  const result = runFrom(PROJECT, ['--plan', '--root', project]);

  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /live\s+http:\/\/127\.0\.0\.1:4173\//);
  assert.doesNotMatch(result.stdout, /\(missing\)/);
});

test('a directory page path is valid when it contains an index.html', async () => {
  await rm(TMP, { recursive: true, force: true });
  const project = path.join(TMP, 'dir-project');
  await mkdir(path.join(project, 'landing'), { recursive: true });
  await writeFile(path.join(project, 'landing', 'index.html'), '<!doctype html><h1>Hi</h1>\n');
  await writeProjectConfig(project, { pages: [{ id: 'landing', path: '/landing' }] });

  const result = runFrom(PROJECT, ['--plan', '--root', project]);

  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /landing\s+\/landing\s*$/m);
});
