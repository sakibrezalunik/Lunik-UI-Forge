import { test } from 'node:test';
import assert from 'node:assert/strict';
import { access, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PROJECT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const PACKAGE = path.join(PROJECT, 'package.json');

async function readPackage() {
  return JSON.parse(await readFile(PACKAGE, 'utf8'));
}

test('the publish whitelist includes the local examples the default config verifies', async () => {
  const pkg = await readPackage();
  const config = JSON.parse(await readFile(path.join(PROJECT, 'lunik.config.json'), 'utf8'));

  assert.ok(Array.isArray(pkg.files), 'package.json must declare a publish whitelist');

  for (const page of config.pages.filter((entry) => entry.path)) {
    const relative = page.path.replace(/^\/+/, '');
    const topLevel = relative.split('/')[0];
    const included = pkg.files.some(
      (entry) => entry === `${topLevel}/` || entry.startsWith(`${topLevel}/`),
    );

    assert.ok(
      included,
      `${topLevel}/ is used by the default config but is not in package.json "files"`,
    );
    await access(path.join(PROJECT, relative));
  }
});

test('the package declares a resolvable CLI and only supported public exports', async () => {
  const pkg = await readPackage();

  assert.ok(pkg.bin && typeof pkg.bin === 'object', 'package.json must map CLI binaries');
  // `npx lunik-ui-forge` only resolves when a bin shares the package name.
  assert.ok(pkg.bin['lunik-ui-forge'], 'a bin named after the package is required for npx');

  for (const [name, relative] of Object.entries(pkg.bin)) {
    assert.match(name, /^lunik-ui(-[a-z]+)?$/, `unexpected binary name "${name}"`);
    assert.equal(relative, relative.replace(/\\/g, '/'), `${name} must use POSIX separators`);
    assert.ok(relative.startsWith('tools/'), `${name} must point at a packaged tool`);
    const source = await readFile(path.join(PROJECT, relative), 'utf8');
    assert.ok(
      source.startsWith('#!/usr/bin/env node\n'),
      `${name} needs an exact LF shebang to run after installation`,
    );
  }

  assert.deepEqual(Object.keys(pkg.exports).sort(), ['./package.json', './skill']);
  for (const target of Object.values(pkg.exports)) {
    assert.ok(!target.includes('/tools/'), 'exports must not expose internal modules');
    assert.ok(!target.includes('/tests/'), 'exports must not expose test files');
    await access(path.join(PROJECT, target));
  }
});

test('release metadata exists and matches the package version', async () => {
  const pkg = await readPackage();

  assert.match(pkg.version, /^\d+\.\d+\.\d+$/, 'the package needs a semver version');
  assert.ok(pkg.files.includes('CHANGELOG.md'), 'the changelog must ship with the package');
  const changelog = await readFile(path.join(PROJECT, 'CHANGELOG.md'), 'utf8');
  const version = pkg.version.replace(/\./g, '\\.');
  assert.match(
    changelog,
    new RegExp(`^## \\[?${version}\\]?`, 'm'),
    `CHANGELOG.md must document version ${pkg.version}`,
  );
});
