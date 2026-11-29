/**
 * Executable entry-point guards.
 *
 * `npm install -g` links a CLI through its shebang. If the file was saved with
 * CRLF endings, the kernel reads `#!/usr/bin/env node\r` and looks for an
 * executable named `node\r`, which does not exist. The failure appears only on
 * Unix, only after installation, and reads like a broken install.
 *
 * These assertions are cheap and catch the mistake before packaging does.
 */
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const PROJECT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const TOOLS = path.join(PROJECT, 'tools');

/** Every CLI that the documentation and the npm `bin` map may expose. */
const ENTRY_POINTS = ['visual-verify.js', 'approve-baseline.js', 'serve.js'];

test('every CLI entry point has an exact LF shebang', async () => {
  for (const name of ENTRY_POINTS) {
    const file = path.join(TOOLS, name);
    const source = await readFile(file, 'utf8');

    assert.ok(
      source.startsWith('#!/usr/bin/env node\n'),
      `${name} must start with "#!/usr/bin/env node" followed by a bare LF`,
    );
    assert.equal(
      source.slice(0, 40).includes('\r'),
      false,
      `${name} has a carriage return in its shebang; Unix would look for "node\\r"`,
    );
  }
});

test('no file in tools/ has a CRLF shebang', async () => {
  const entries = await readdir(TOOLS, { withFileTypes: true });

  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.js')) continue;
    const source = await readFile(path.join(TOOLS, entry.name), 'utf8');
    if (!source.startsWith('#!')) continue;

    assert.equal(
      source.includes('\r\n'),
      false,
      `tools/${entry.name} has a shebang and CRLF line endings`,
    );
  }
});
