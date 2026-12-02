/**
 * Line-ending policy guards.
 *
 * A Windows runner checks this repository out with `core.autocrlf=true` — the Git
 * for Windows default that `actions/checkout` does not override — so every file
 * without an explicit attribute arrives with CRLF endings. Phase 37.2 reproduced
 * the consequence: 266 of 268 unit tests passed and two failed purely because of
 * it, one of them a shebang that Unix would resolve as `node\r`.
 *
 * These assertions read `.gitattributes` itself rather than the working tree's
 * current bytes. The bytes only describe how *this* clone happened to be checked
 * out; the attributes are what decide every clone, including CI's.
 *
 * The coverage set is discovered, not listed: every shebang-bearing script under
 * `tools/` must carry an LF policy, so adding an executable without declaring its
 * line-ending contract fails here instead of on a Windows runner.
 */
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const PROJECT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const TOOLS = path.join(PROJECT, 'tools');
const ATTRIBUTES = path.join(PROJECT, '.gitattributes');

/**
 * Generated files outside `tools/` that must also stay LF.
 *
 * `knowledge/tokens.css` is compared byte for byte against the generator's
 * in-memory output by tests/unit/design-tokens.test.js, so a converted checkout
 * fails that test without the file itself being wrong.
 */
const GENERATED = ['knowledge/tokens.css'];

/**
 * Parse `.gitattributes` into ordered rules.
 *
 * Only the subset git's own files use is modelled: comment and blank lines are
 * skipped, and everything after the pattern is an attribute token.
 *
 * @param {string} text file contents
 * @returns {Array<{pattern: string, attributes: string[]}>}
 */
function parseAttributes(text) {
  const rules = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) continue;
    const [pattern, ...attributes] = line.split(/\s+/);
    rules.push({ pattern, attributes });
  }
  return rules;
}

/** Escape the regular-expression metacharacters that may appear in a pattern. */
function escapeRegExp(value) {
  return value.replace(/[.+^${}()|[\]\\]/g, '\\$&');
}

/**
 * Turn one gitattributes glob into an anchored regular expression.
 *
 * `**` crosses directory separators, `*` and `?` do not, matching git's rules.
 *
 * @param {string} pattern glob body
 * @returns {RegExp}
 */
function globToRegExp(pattern) {
  let source = '';
  for (let index = 0; index < pattern.length; index += 1) {
    const character = pattern[index];
    if (character === '*') {
      if (pattern[index + 1] === '*') {
        source += '.*';
        index += 1;
      } else {
        source += '[^/]*';
      }
    } else if (character === '?') {
      source += '[^/]';
    } else {
      source += escapeRegExp(character);
    }
  }
  return new RegExp(`^${source}$`);
}

/**
 * Does a gitattributes pattern cover a repository-relative path?
 *
 * A pattern containing a slash is anchored to the repository root (the only
 * `.gitattributes` in this repository), one without a slash matches the basename
 * at any depth, and a directory pattern never matches a file.
 *
 * @param {string} pattern gitattributes pattern
 * @param {string} repoPath repository-relative path with forward slashes
 * @returns {boolean}
 */
function matches(pattern, repoPath) {
  if (pattern.endsWith('/')) return false;
  const anchored = pattern.includes('/');
  const body = anchored ? pattern.replace(/^\//, '') : pattern;
  const target = anchored ? repoPath : repoPath.split('/').pop();
  return globToRegExp(body).test(target);
}

/**
 * Resolve one attribute for a path, last matching rule wins — as in git.
 *
 * @param {Array<{pattern: string, attributes: string[]}>} rules parsed rules
 * @param {string} repoPath repository-relative path
 * @param {string} name attribute name, e.g. `eol`
 * @returns {string|null} the value, `'set'`, `'unset'`, or null when unspecified
 */
function effectiveAttribute(rules, repoPath, name) {
  let value = null;
  for (const rule of rules) {
    if (!matches(rule.pattern, repoPath)) continue;
    for (const attribute of rule.attributes) {
      if (attribute === name) value = 'set';
      else if (attribute === `-${name}`) value = 'unset';
      else if (attribute === `!${name}`) value = null;
      else if (attribute.startsWith(`${name}=`)) value = attribute.slice(name.length + 1);
    }
  }
  return value;
}

/**
 * Find every file under `dir` that begins with a shebang.
 *
 * @param {string} dir absolute directory to walk
 * @param {string} [prefix] repository-relative prefix for the results
 * @returns {Promise<string[]>} repository-relative paths, sorted
 */
async function findShebangScripts(dir, prefix = '') {
  const found = [];
  const entries = await readdir(dir, { withFileTypes: true });

  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const relative = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) {
      found.push(...(await findShebangScripts(path.join(dir, entry.name), relative)));
      continue;
    }
    if (!entry.isFile()) continue;

    const source = await readFile(path.join(dir, entry.name), 'utf8');
    if (source.startsWith('#!')) found.push(`tools/${relative}`);
  }

  return found;
}

async function loadRules() {
  return parseAttributes(await readFile(ATTRIBUTES, 'utf8'));
}

test('the attribute matcher follows the rules the policy depends on', () => {
  // Anchored patterns cover exactly the named path, not a lookalike.
  assert.equal(matches('/tools/visual-verify.js', 'tools/visual-verify.js'), true);
  assert.equal(matches('/tools/visual-verify.js', 'tests/tools/visual-verify.js'), false);
  assert.equal(matches('/tools/generate-tokens.js', 'tools/generate-tokens.js'), true);

  // A slash anywhere anchors the pattern at the repository root.
  assert.equal(matches('/tools/*.js', 'tools/serve.js'), true);
  assert.equal(matches('/tools/*.js', 'tools/lib/checks/visual.js'), false);

  // No slash matches a basename at any depth, which is how a broad rule would work.
  assert.equal(matches('*.js', 'tools/lib/checks/visual.js'), true);

  // `**` crosses directories, `?` and `*` do not.
  assert.equal(matches('/tools/**/*.js', 'tools/lib/checks/visual.js'), true);
  assert.equal(matches('/tools/?.js', 'tools/serve.js'), false);

  // Directory patterns never match a file.
  assert.equal(matches('/tools/', 'tools/serve.js'), false);

  // Last matching rule wins, and `-text`/`!text` are understood.
  const rules = parseAttributes(
    ['# comment', '', '/tools/x.js text eol=crlf', '/tools/*.js text eol=lf'].join('\n'),
  );
  assert.equal(effectiveAttribute(rules, 'tools/x.js', 'eol'), 'lf');
  assert.equal(effectiveAttribute(rules, 'tools/x.js', 'text'), 'set');
  assert.equal(effectiveAttribute(parseAttributes('*.css text eol=crlf\n*.css -text'), 'a.css', 'text'), 'unset');
  assert.equal(effectiveAttribute(parseAttributes('a.js text eol=lf\na.js !eol'), 'a.js', 'eol'), null);
});

test('every shebang-bearing script under tools/ is pinned to LF', async () => {
  const rules = await loadRules();
  const scripts = await findShebangScripts(TOOLS);

  // A renamed directory must not turn this into a vacuous pass.
  assert.ok(
    scripts.includes('tools/visual-verify.js'),
    `the walker must find the known entry point, found: ${scripts.join(', ') || 'nothing'}`,
  );

  const unpinned = scripts.filter((file) => effectiveAttribute(rules, file, 'eol') !== 'lf');

  assert.deepEqual(
    unpinned,
    [],
    unpinned.length === 0
      ? ''
      : `add "${unpinned.map((file) => `/${file} text eol=lf`).join('", "')}" to .gitattributes: ` +
        'a Windows checkout converts these files to CRLF, which breaks the shebang',
  );
});

test('the generated stylesheet is pinned to LF', async () => {
  const rules = await loadRules();

  for (const file of GENERATED) {
    assert.equal(
      effectiveAttribute(rules, file, 'eol'),
      'lf',
      `${file} must be pinned with "text eol=lf"; a CRLF checkout changes its bytes`,
    );
  }
});
