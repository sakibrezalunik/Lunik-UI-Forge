#!/usr/bin/env node
/**
 * Generate `knowledge/tokens.css` from `knowledge/design-tokens.json`.
 *
 * The JSON is the single source of truth for shared design tokens. This script
 * renders it, and `--check` proves the committed CSS still matches it. Both
 * example applications link the generated file instead of re-declaring the
 * same values, so a token change reaches Northwind and Sentinel together.
 *
 * Theme contract (deliberate, documented in the generated header):
 *   - `:root` holds the light set. An application that does nothing is light.
 *   - `html[data-theme="dark"]` holds the dark set.
 *   - No `prefers-color-scheme` rule is emitted. An example's default look is
 *     owned by that example, not by the host operating system.
 *
 * Usage:
 *   node tools/generate-tokens.js           write knowledge/tokens.css
 *   node tools/generate-tokens.js --check   fail if it is stale or an example
 *                                           re-declares a generated token
 *
 * Paths are resolved from this file, never from the current working directory,
 * so the output is identical whichever directory the command runs in.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TOOLS_DIR = path.dirname(fileURLToPath(import.meta.url));

/** Project root, derived from this script's location. */
export const PROJECT_ROOT = path.resolve(TOOLS_DIR, '..');

export const TOKENS_JSON = path.join(PROJECT_ROOT, 'knowledge', 'design-tokens.json');
export const TOKENS_CSS = path.join(PROJECT_ROOT, 'knowledge', 'tokens.css');

/** Example stylesheets that must not re-declare a generated token. */
export const EXAMPLE_STYLESHEETS = [
  path.join(PROJECT_ROOT, 'examples', 'saas-dashboard', 'styles.css'),
  path.join(PROJECT_ROOT, 'examples', 'cybersecurity-dashboard', 'styles.css'),
];

const DARK_SELECTOR = 'html[data-theme="dark"]';

/** Exit codes, matching the verifier's vocabulary: 1 = stale, 2 = bad input. */
const EXIT = Object.freeze({ OK: 0, STALE: 1, INVALID: 2 });

const HEX = /^#[0-9a-f]{6}$/i;
const SIZE = /^\d+(\.\d+)?(px|rem|em|%)$/;
const DURATION = /^\d+(\.\d+)?(ms|s)$/;
const EASING = /^(linear|ease|ease-in|ease-out|ease-in-out|cubic-bezier\(\s*-?\d*\.?\d+\s*,\s*-?\d*\.?\d+\s*,\s*-?\d*\.?\d+\s*,\s*-?\d*\.?\d+\s*\))$/;

/** A token problem the author can fix by editing the JSON. */
export class TokenError extends Error {
  constructor(message, details = []) {
    super(message);
    this.name = 'TokenError';
    this.details = details;
  }
}

/**
 * Find duplicate object keys in raw JSON text.
 *
 * `JSON.parse` silently keeps the last duplicate, which is exactly the mistake
 * a duplicate token definition makes. This scanner reports every repeated key
 * with a readable path before the value ever reaches the generator.
 *
 * @param {string} raw JSON source
 * @returns {Array<{path: string, key: string}>}
 */
export function findDuplicateKeys(raw) {
  const duplicates = [];
  const stack = [];
  let pendingKey = null;
  let i = 0;

  while (i < raw.length) {
    const ch = raw[i];

    if (ch === '"') {
      let j = i + 1;
      let value = '';
      while (j < raw.length) {
        if (raw[j] === '\\') {
          value += raw.slice(j, j + 2);
          j += 2;
          continue;
        }
        if (raw[j] === '"') break;
        value += raw[j];
        j += 1;
      }
      if (j >= raw.length) return duplicates; // unterminated: JSON.parse reports it

      let k = j + 1;
      while (k < raw.length && /\s/.test(raw[k])) k += 1;
      if (raw[k] === ':') {
        const top = stack[stack.length - 1];
        if (top && top.type === 'object') {
          if (top.keys.has(value)) {
            duplicates.push({ path: [...top.path, value].join('.'), key: value });
          }
          top.keys.add(value);
          pendingKey = value;
        }
      }
      i = j + 1;
      continue;
    }

    if (ch === '{' || ch === '[') {
      const parent = stack[stack.length - 1] ?? null;
      const segment = ch === '{' && pendingKey !== null ? pendingKey : '[]';
      stack.push({
        type: ch === '{' ? 'object' : 'array',
        keys: new Set(),
        // The document root has no name of its own, so it must not contribute
        // a path segment; otherwise every duplicate reads "[].themes...".
        path: parent ? [...parent.path, segment] : [],
      });
      pendingKey = null;
      i += 1;
      continue;
    }

    if (ch === '}' || ch === ']') {
      stack.pop();
      pendingKey = null;
      i += 1;
      continue;
    }

    i += 1;
  }

  return duplicates;
}

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Read every leaf under `prefix`, keyed by dotted path.
 * `$`-prefixed keys are annotations, never tokens.
 */
function leaves(value, prefix = '') {
  const out = [];
  for (const [key, child] of Object.entries(value ?? {})) {
    if (key.startsWith('$')) continue;
    const dotted = prefix ? `${prefix}.${key}` : key;
    if (isPlainObject(child)) out.push(...leaves(child, dotted));
    else out.push([dotted, child]);
  }
  return out;
}

/**
 * Validate the token document.
 *
 * Covers the four ways this file realistically breaks: a missing group, an
 * asymmetric theme (a token that exists in light but not dark), a value that is
 * not the kind of value its key promises, and a non-string leaf.
 *
 * @param {object} tokens parsed document
 * @returns {string[]} human-readable problems, empty when valid
 */
export function validateTokens(tokens) {
  const errors = [];
  const require = (condition, message) => {
    if (!condition) errors.push(message);
  };

  require(isPlainObject(tokens), 'The token document must be a JSON object.');
  if (!isPlainObject(tokens)) return errors;

  require(Number.isInteger(tokens.version), 'version must be an integer.');

  require(
    isPlainObject(tokens.themes?.light?.color),
    'themes.light.color is required.',
  );
  require(
    isPlainObject(tokens.themes?.dark?.color),
    'themes.dark.color is required.',
  );

  const light = tokens.themes?.light?.color ?? {};
  const dark = tokens.themes?.dark?.color ?? {};

  // Theme parity: a key missing from one set silently falls back to the other
  // set's value at runtime, which is how "dark mode" ends up half light.
  for (const key of Object.keys(light)) {
    if (!(key in dark)) errors.push(`themes.dark.color.${key} is missing (the light theme defines it).`);
  }
  for (const key of Object.keys(dark)) {
    if (!(key in light)) errors.push(`themes.light.color.${key} is missing (the dark theme defines it).`);
  }

  for (const group of [
    'color.primitive',
    'space',
    'radius',
    'typography.family',
    'typography.scale',
    'motion.duration',
    'motion.easing',
    'layout.containers',
    'focus',
  ]) {
    const value = group.split('.').reduce((node, part) => node?.[part], tokens);
    require(isPlainObject(value), `${group} is required.`);
  }

  const checkLeaf = (dotted, value, pattern, kind) => {
    if (typeof value !== 'string') {
      errors.push(`${dotted} must be a string (${kind}).`);
      return;
    }
    if (value.trim() === '') {
      errors.push(`${dotted} must not be empty.`);
      return;
    }
    if (pattern && !pattern.test(value.trim())) {
      errors.push(`${dotted} is not a valid ${kind}: "${value}".`);
    }
  };

  // `leaves` is called without a prefix and the group is prepended once, so a
  // message reads `space.1` rather than `space.space.1`.
  for (const [name, value] of leaves(light)) {
    checkLeaf(`themes.light.color.${name}`, value, HEX, '6-digit hex colour');
  }
  for (const [name, value] of leaves(dark)) {
    checkLeaf(`themes.dark.color.${name}`, value, HEX, '6-digit hex colour');
  }
  for (const [name, value] of leaves(tokens.color?.primitive)) {
    checkLeaf(`color.primitive.${name}`, value, HEX, '6-digit hex colour');
  }
  for (const [name, value] of leaves(tokens.space)) {
    checkLeaf(`space.${name}`, value, SIZE, 'CSS length');
  }
  for (const [name, value] of leaves(tokens.radius)) {
    checkLeaf(`radius.${name}`, value, SIZE, 'CSS length');
  }
  for (const [name, value] of leaves(tokens.typography?.family)) {
    checkLeaf(`typography.family.${name}`, value, null, 'font stack');
  }
  for (const [name, step] of Object.entries(tokens.typography?.scale ?? {})) {
    if (!isPlainObject(step)) {
      errors.push(`typography.scale.${name} must be an object with size and line.`);
      continue;
    }
    checkLeaf(`typography.scale.${name}.size`, step.size, SIZE, 'CSS length');
    if (step.line !== undefined) {
      checkLeaf(`typography.scale.${name}.line`, step.line, SIZE, 'CSS length');
    }
  }
  for (const [name, value] of leaves(tokens.motion?.duration)) {
    checkLeaf(`motion.duration.${name}`, value, DURATION, 'CSS duration');
  }
  for (const [name, value] of leaves(tokens.motion?.easing)) {
    checkLeaf(`motion.easing.${name}`, value, EASING, 'CSS easing function');
  }
  for (const [name, value] of leaves(tokens.layout?.containers)) {
    checkLeaf(`layout.containers.${name}`, value, SIZE, 'CSS length');
  }
  checkLeaf('focus.ring', tokens.focus?.ring, null, 'outline shorthand');
  checkLeaf('focus.offset', tokens.focus?.offset, SIZE, 'CSS length');

  return errors;
}

/**
 * Parse and validate a token document.
 *
 * @param {string} raw JSON text
 * @param {string} [file] name used in messages
 * @returns {object} the parsed document
 * @throws {TokenError}
 */
export function parseTokenDocument(raw, file = 'design-tokens.json') {
  const duplicates = findDuplicateKeys(raw);
  if (duplicates.length > 0) {
    throw new TokenError(
      `Duplicate keys in ${file}`,
      duplicates.map((d) => `${d.path} is defined more than once.`),
    );
  }

  let tokens;
  try {
    tokens = JSON.parse(raw);
  } catch (error) {
    throw new TokenError(`Invalid JSON in ${file}`, [error.message]);
  }

  const errors = validateTokens(tokens);
  if (errors.length > 0) throw new TokenError(`Invalid design tokens in ${file}`, errors);

  return tokens;
}

/**
 * Flatten the document into the two variable maps the CSS declares.
 *
 * @param {object} tokens validated document
 * @returns {{light: Map<string,string>, dark: Map<string,string>}}
 */
export function buildTokenMaps(tokens) {
  const light = new Map();
  const dark = new Map();

  // `$`-prefixed keys are prose annotations for humans, never CSS variables.
  const named = (group) => Object.entries(group ?? {}).filter(([key]) => !key.startsWith('$'));
  const byName = (entries) => [...entries].sort(([a], [b]) => a.localeCompare(b, 'en'));

  for (const [key, value] of byName(named(tokens.themes.light.color))) {
    light.set(`--color-${key}`, value);
  }
  for (const [key, value] of byName(named(tokens.themes.dark.color))) {
    dark.set(`--color-${key}`, value);
  }

  // Theme-independent tokens live in the light block, which is also `:root`.
  for (const [key, value] of byName(named(tokens.color.primitive))) {
    light.set(`--color-${key}`, value);
  }
  for (const [key, value] of byName(named(tokens.space))) {
    light.set(`--space-${key}`, value);
  }
  for (const [key, value] of byName(named(tokens.radius))) {
    light.set(`--radius-${key}`, value);
  }
  for (const [key, value] of byName(named(tokens.typography.family))) {
    light.set(`--font-${key}`, value);
  }
  for (const [key, value] of byName(named(tokens.typography.scale))) {
    if (value.size !== undefined) light.set(`--font-size-${key}`, value.size);
    if (value.line !== undefined) light.set(`--line-height-${key}`, value.line);
  }
  for (const [key, value] of byName(named(tokens.motion.duration))) {
    light.set(`--duration-${key}`, value);
  }
  for (const [key, value] of byName(named(tokens.motion.easing))) {
    light.set(`--easing-${key}`, value);
  }
  for (const [key, value] of byName(named(tokens.layout.containers))) {
    light.set(`--container-${key}`, value);
  }
  light.set('--focus-ring', tokens.focus.ring);
  light.set('--focus-ring-offset', tokens.focus.offset);

  return { light, dark };
}

function block(selector, extra, vars) {
  const lines = [`${selector} {`, `  color-scheme: ${extra};`];
  for (const [name, value] of vars) lines.push(`  ${name}: ${value};`);
  lines.push('}', '');
  return lines.join('\n');
}

/**
 * Render the stylesheet.
 *
 * Deterministic by construction: every map is sorted, the header is static, and
 * line endings are LF regardless of host.
 *
 * @param {object} tokens validated document
 * @returns {string}
 */
export function renderCss(tokens) {
  const { light, dark } = buildTokenMaps(tokens);
  const header = [
    '/* Generated file — do not edit.',
    ' *',
    ' * Source:    knowledge/design-tokens.json',
    ' * Writer:    node tools/generate-tokens.js',
    ' * Drift:     node tools/generate-tokens.js --check',
    ' *',
    ' * Theme contract: `:root` carries the light set, so an application that does',
    ' * nothing gets light. `html[data-theme="dark"]` carries the dark set. No',
    ' * prefers-color-scheme rule is emitted on purpose — an example\'s established',
    ' * default appearance must not change with the host operating system.',
    ' */',
    '',
  ].join('\n');

  return `${header}${block(':root', 'light', light)}\n${block(DARK_SELECTOR, 'dark', dark)}`;
}

/**
 * Read custom properties out of a stylesheet block.
 *
 * @param {string} css stylesheet text
 * @param {string} selector selector whose block should be read
 * @returns {Map<string,string>}
 */
export function readVariables(css, selector = ':root') {
  // Comments are stripped first: the generated header names both selectors, and
  // a naive indexOf would otherwise read the light block as if it were the dark
  // one.
  const source = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const vars = new Map();

  // Every matching block is read, not just the first: a declaration appended
  // later in the same file is exactly the duplicate this check exists to catch.
  let from = 0;
  for (;;) {
    const start = source.indexOf(selector, from);
    if (start === -1) break;

    const open = source.indexOf('{', start);
    if (open === -1) break;

    // Walk to the matching brace so nested blocks cannot truncate the read.
    let depth = 0;
    let end = -1;
    for (let i = open; i < source.length; i += 1) {
      if (source[i] === '{') depth += 1;
      else if (source[i] === '}') {
        depth -= 1;
        if (depth === 0) {
          end = i;
          break;
        }
      }
    }
    if (end === -1) break;

    const body = source.slice(open + 1, end);
    for (const match of body.matchAll(/--([a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
      vars.set(`--${match[1]}`, match[2].trim());
    }
    from = end + 1;
  }

  return vars;
}

/**
 * Compare two declaration maps and describe every divergence.
 *
 * @param {Map<string,string>} expected
 * @param {Map<string,string>} actual
 * @returns {Array<{variable: string, expected: string|null, actual: string|null}>}
 */
export function diffDeclarations(expected, actual) {
  const drift = [];
  for (const [variable, value] of expected) {
    if (!actual.has(variable)) {
      drift.push({ variable, expected: value, actual: null });
      continue;
    }
    if (actual.get(variable) !== value) {
      drift.push({ variable, expected: value, actual: actual.get(variable) });
    }
  }
  for (const [variable, value] of actual) {
    if (!expected.has(variable)) drift.push({ variable, expected: null, actual: value });
  }
  return drift.sort((a, b) => a.variable.localeCompare(b.variable, 'en'));
}

/** Format one drift line so it names the file, variable, expected and actual. */
export function formatDrift(file, entry) {
  const expected = entry.expected === null ? 'absent' : entry.expected;
  const actual = entry.actual === null ? 'absent' : entry.actual;
  return `${file}  ${entry.variable}  expected ${expected}  actual ${actual}`;
}

/**
 * Check that the committed CSS and the example stylesheets match the JSON.
 *
 * @param {object} options
 * @param {object} options.tokens validated document
 * @param {string} [options.css] generated stylesheet on disk
 * @param {Array<{file: string, css: string}>} [options.examples]
 * @returns {{ok: boolean, drift: string[]}}
 */
export function checkGenerated({ tokens, css, examples = [] }) {
  const expected = buildTokenMaps(tokens);
  const drift = [];

  if (css !== undefined) {
    const lightDrift = diffDeclarations(expected.light, readVariables(css, ':root'));
    const darkDrift = diffDeclarations(expected.dark, readVariables(css, DARK_SELECTOR));
    for (const entry of lightDrift) drift.push(formatDrift('knowledge/tokens.css (:root)', entry));
    for (const entry of darkDrift) {
      drift.push(formatDrift(`knowledge/tokens.css (${DARK_SELECTOR})`, entry));
    }
  }

  const owned = new Set([...expected.light.keys(), ...expected.dark.keys()]);
  for (const { file, css: exampleCss } of examples) {
    const declared = readVariables(exampleCss, ':root');
    for (const variable of [...declared.keys()].sort()) {
      if (!owned.has(variable)) continue;
      drift.push(
        formatDrift(file, {
          variable,
          expected: 'owned by knowledge/tokens.css',
          actual: `re-declared as ${declared.get(variable)}`,
        }),
      );
    }
  }

  return { ok: drift.length === 0, drift };
}

async function readIfExists(file) {
  try {
    return await fs.readFile(file, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
}

/** Generate in memory from the JSON on disk. Throws TokenError on bad input. */
export async function loadAndRender() {
  const raw = await readIfExists(TOKENS_JSON);
  if (raw === null) {
    throw new TokenError(`No token source at ${TOKENS_JSON}`, [
      'knowledge/design-tokens.json is the authoritative token file.',
    ]);
  }
  const tokens = parseTokenDocument(raw, 'knowledge/design-tokens.json');
  return { tokens, css: renderCss(tokens) };
}

async function main(argv) {
  const args = argv.slice(2);
  const unknown = args.filter((arg) => arg !== '--check' && arg !== '--quiet');
  if (unknown.length > 0) {
    process.stderr.write(`Unknown argument: ${unknown[0]}\nUsage: node tools/generate-tokens.js [--check] [--quiet]\n`);
    return EXIT.INVALID;
  }
  const check = args.includes('--check');
  const quiet = args.includes('--quiet');

  let rendered;
  try {
    rendered = await loadAndRender();
  } catch (error) {
    if (error instanceof TokenError) {
      process.stderr.write(`${error.message}\n`);
      for (const detail of error.details) process.stderr.write(`  - ${detail}\n`);
      return EXIT.INVALID;
    }
    throw error;
  }

  const existing = await readIfExists(TOKENS_CSS);

  if (!check) {
    if (existing === rendered.css) {
      if (!quiet) process.stdout.write('knowledge/tokens.css is already up to date.\n');
      return EXIT.OK;
    }
    await fs.writeFile(TOKENS_CSS, rendered.css, 'utf8');
    if (!quiet) process.stdout.write('Wrote knowledge/tokens.css from knowledge/design-tokens.json.\n');
    return EXIT.OK;
  }

  const examples = [];
  for (const file of EXAMPLE_STYLESHEETS) {
    const css = await readIfExists(file);
    if (css === null) continue;
    examples.push({ file: path.relative(PROJECT_ROOT, file).split(path.sep).join('/'), css });
  }

  const result = checkGenerated({ tokens: rendered.tokens, css: existing ?? '', examples });

  if (result.ok) {
    if (!quiet) {
      process.stdout.write(
        'Design tokens are in sync: knowledge/tokens.css matches knowledge/design-tokens.json, ' +
          'and no example re-declares a generated token.\n',
      );
    }
    return EXIT.OK;
  }

  process.stderr.write('Design token drift detected:\n');
  for (const line of result.drift) process.stderr.write(`  ${line}\n`);
  process.stderr.write('Run `node tools/generate-tokens.js` and remove the duplicate declarations.\n');
  return EXIT.STALE;
}

const invokedDirectly =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly) {
  main(process.argv)
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error) => {
      process.stderr.write(`Token generation failed: ${error?.message ?? error}\n`);
      process.exitCode = EXIT.INVALID;
    });
}
