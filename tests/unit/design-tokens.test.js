/**
 * The token pipeline has one job: keep `knowledge/tokens.css` an honest
 * rendering of `knowledge/design-tokens.json`. These tests cover the four ways
 * that promise breaks — invalid JSON, a missing token, a malformed value, and a
 * stale or duplicated declaration — plus the theme contract the examples rely
 * on.
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import {
  PROJECT_ROOT,
  TOKENS_CSS,
  TOKENS_JSON,
  TokenError,
  buildTokenMaps,
  checkGenerated,
  findDuplicateKeys,
  formatDrift,
  loadAndRender,
  parseTokenDocument,
  readVariables,
  renderCss,
  validateTokens,
} from '../../tools/generate-tokens.js';
import { contrastRatio, parseCssColor, roundRatio } from '../../tools/lib/color.js';

const source = () => readFile(TOKENS_JSON, 'utf8');
const parsed = async () => parseTokenDocument(await source(), 'knowledge/design-tokens.json');

const validDocument = () => ({
  version: 2,
  themes: {
    light: { color: { bg: '#ffffff', text: '#111111' } },
    dark: { color: { bg: '#000000', text: '#eeeeee' } },
  },
  color: { primitive: { ink: '#111111' } },
  space: { 1: '4px' },
  radius: { sm: '6px' },
  typography: {
    family: { sans: 'system-ui, sans-serif' },
    scale: { md: { size: '16px', line: '24px' } },
  },
  motion: { duration: { fast: '120ms' }, easing: { standard: 'linear' } },
  layout: { containers: { content: '72rem' }, breakpoints: { sm: '480px' } },
  focus: { ring: '3px solid var(--color-focus)', offset: '2px' },
});

test('invalid JSON is rejected with the file that failed', () => {
  assert.throws(
    () => parseTokenDocument('{ "version": 2, ', 'knowledge/design-tokens.json'),
    (error) =>
      error instanceof TokenError &&
      /Invalid JSON/.test(error.message) &&
      /design-tokens\.json/.test(error.message),
  );
});

test('a duplicate token definition is reported with its path', () => {
  const raw = JSON.stringify(validDocument()).replace(
    '"bg":"#ffffff"',
    '"bg":"#ffffff","bg":"#eeeeee"',
  );

  const duplicates = findDuplicateKeys(raw);
  assert.equal(duplicates.length, 1);
  assert.equal(duplicates[0].path, 'themes.light.color.bg');

  assert.throws(
    () => parseTokenDocument(raw),
    (error) => error instanceof TokenError && /Duplicate keys/.test(error.message),
  );
});

test('duplicate detection ignores the same key in different objects', () => {
  const raw = JSON.stringify(validDocument());
  assert.deepEqual(findDuplicateKeys(raw), []);
});

test('a malformed colour is rejected rather than written into CSS', () => {
  const tokens = validDocument();
  tokens.themes.light.color.bg = 'blue';
  const errors = validateTokens(tokens);

  assert.equal(errors.some((e) => e.includes('themes.light.color.bg')), true);
  assert.equal(errors.some((e) => /6-digit hex colour/.test(e)), true);
});

test('a malformed size, duration or easing is rejected', () => {
  const tokens = validDocument();
  tokens.space['1'] = '4';
  tokens.motion.duration.fast = '120';
  tokens.motion.easing.standard = 'bouncy';
  const errors = validateTokens(tokens);

  // Exact paths, so a double prefix like "space.space.1" cannot creep back in.
  assert.ok(errors.includes('space.1 is not a valid CSS length: "4".'), JSON.stringify(errors));
  assert.ok(
    errors.includes('motion.duration.fast is not a valid CSS duration: "120".'),
    JSON.stringify(errors),
  );
  assert.ok(
    errors.includes('motion.easing.standard is not a valid CSS easing function: "bouncy".'),
    JSON.stringify(errors),
  );
});

test('a token missing from the dark theme is a missing token, not a silent fallback', () => {
  const tokens = validDocument();
  delete tokens.themes.dark.color.text;
  const errors = validateTokens(tokens);

  assert.equal(
    errors.some((e) => e.includes('themes.dark.color.text is missing')),
    true,
  );
});

test('a token that exists only in the dark theme is reported too', () => {
  const tokens = validDocument();
  tokens.themes.dark.color.extra = '#123456';

  assert.equal(
    validateTokens(tokens).some((e) => e.includes('themes.light.color.extra is missing')),
    true,
  );
});

test('a missing required group is reported by name', () => {
  const tokens = validDocument();
  delete tokens.focus;

  assert.equal(validateTokens(tokens).some((e) => e.includes('focus is required')), true);
});

test('the committed token document is valid', async () => {
  const tokens = await parsed();
  assert.deepEqual(validateTokens(tokens), []);
  assert.equal(tokens.version, 2);
});

test('rendering is deterministic and independent of the working directory', async () => {
  const tokens = await parsed();

  assert.equal(renderCss(tokens), renderCss(tokens));
  assert.equal(path.isAbsolute(PROJECT_ROOT), true);
  assert.equal(PROJECT_ROOT, path.resolve(PROJECT_ROOT));
  assert.equal(TOKENS_CSS.startsWith(PROJECT_ROOT), true);
});

test('the light theme is the default and the dark theme needs an explicit selector', async () => {
  const css = renderCss(await parsed());
  // The header explains *why* there is no media query, so assert against the
  // rules rather than the prose: a comment must not count as a declaration.
  const rules = css.replace(/\/\*[\s\S]*?\*\//g, '');

  assert.match(rules, /:root \{\n  color-scheme: light;/);
  assert.match(rules, /html\[data-theme="dark"\] \{\n  color-scheme: dark;/);
  assert.equal(
    /prefers-color-scheme/.test(rules),
    false,
    'host colour scheme must not decide the theme',
  );
});

test('the focus ring is expressed in terms of the token, not a copied hex value', async () => {
  const css = renderCss(await parsed());

  assert.match(css, /--focus-ring: 3px solid var\(--color-focus\);/);
});

test('annotations are documentation and never become CSS variables', async () => {
  const tokens = await parsed();
  const css = renderCss(tokens);

  assert.equal(/--[a-z0-9-]*\$/.test(css), false);
  assert.equal(css.includes('$comment'), false);
});

test('the committed CSS is exactly what the JSON currently renders', async () => {
  const { css } = await loadAndRender();
  const committed = await readFile(TOKENS_CSS, 'utf8');

  assert.equal(committed, css, 'run `node tools/generate-tokens.js` to regenerate');
});

test('a stale generated value is reported with file, variable, expected and actual', async () => {
  const tokens = await parsed();
  const expected = buildTokenMaps(tokens);
  const stale = renderCss(tokens).replace('--color-bg: #f4f5f7;', '--color-bg: #f6f7f9;');

  const result = checkGenerated({ tokens, css: stale });

  assert.equal(result.ok, false);
  const line = result.drift.find((entry) => entry.includes('--color-bg'));
  assert.ok(line, JSON.stringify(result.drift));
  assert.match(line, /knowledge\/tokens\.css/);
  assert.match(line, /--color-bg/);
  assert.match(line, /expected #f4f5f7/);
  assert.match(line, /actual #f6f7f9/);
  assert.equal(expected.light.get('--color-bg'), '#f4f5f7');
});

test('a missing generated variable is reported as absent, not ignored', async () => {
  const tokens = await parsed();
  const stripped = renderCss(tokens).replace(/\n {2}--space-1: 4px;/, '');

  const result = checkGenerated({ tokens, css: stripped });

  assert.equal(result.ok, false);
  assert.equal(result.drift.some((entry) => /--space-1\s+expected 4px\s+actual absent/.test(entry)), true);
});

test('a duplicate declaration in an example is reported', async () => {
  const tokens = await parsed();

  const result = checkGenerated({
    tokens,
    css: renderCss(tokens),
    examples: [
      {
        file: 'examples/example/styles.css',
        css: ':root {\n  --color-bg: #ffffff;\n  --app-only: 1px;\n}',
      },
    ],
  });

  assert.equal(result.ok, false);
  assert.equal(result.drift.length, 1);
  assert.match(result.drift[0], /examples\/example\/styles\.css/);
  assert.match(result.drift[0], /--color-bg/);
  assert.match(result.drift[0], /owned by knowledge\/tokens\.css/);
  assert.match(result.drift[0], /re-declared as #ffffff/);
});

test('the bundled examples do not re-declare a generated token', async () => {
  const tokens = await parsed();
  const examples = [];
  for (const app of ['saas-dashboard', 'cybersecurity-dashboard']) {
    const file = `examples/${app}/styles.css`;
    examples.push({ file, css: await readFile(path.join(PROJECT_ROOT, file), 'utf8') });
  }

  const result = checkGenerated({ tokens, css: renderCss(tokens), examples });

  assert.deepEqual(result.drift, []);
});

test('formatDrift always names the file, variable, expected and actual', () => {
  const line = formatDrift('knowledge/tokens.css (:root)', {
    variable: '--radius-lg',
    expected: '14px',
    actual: null,
  });

  assert.equal(line, 'knowledge/tokens.css (:root)  --radius-lg  expected 14px  actual absent');
});

test('readVariables reads only the requested block', async () => {
  const css = renderCss(await parsed());

  assert.equal(readVariables(css, ':root').has('--color-bg'), true);
  assert.equal(readVariables(css, 'html[data-theme="dark"]').get('--color-bg'), '#0a0f16');
  assert.equal(readVariables(css, ':root').get('--color-bg'), '#f4f5f7');
  assert.equal(readVariables(css, 'html[data-theme="dark"]').has('--space-1'), false);
});

test('readVariables merges a second block, so an appended duplicate is still seen', () => {
  const css = ':root {\n  --color-bg: #ffffff;\n}\n.card { color: red; }\n:root {\n  --color-bg: #000000;\n}'
  assert.equal(readVariables(css, ':root').get('--color-bg'), '#000000');
});

/**
 * Phase 35 — WCAG 1.4.11 for control boundaries.
 *
 * `border-strong` is the only token allowed to draw an input or button outline,
 * so it must clear 3:1 against every surface those controls sit on. Phase 34
 * measured the previous light value at 2.36:1 on bg and the dark value at 2.54:1
 * on surface, which is how 19 findings reached the shipped examples. A surface
 * may darken or lighten in future; if that pushes the boundary under 3:1, this
 * test fails instead of the regression reaching a user.
 */
test('control boundaries clear 3:1 on every themed surface', async () => {
  const tokens = JSON.parse(await source());
  const surfaces = ['bg', 'surface', 'surface-muted'];

  for (const themeName of ['light', 'dark']) {
    const colours = tokens.themes[themeName].color;
    const boundary = parseCssColor(colours['border-strong']);
    assert.ok(boundary, `${themeName}: border-strong is not a colour`);

    for (const surfaceName of surfaces) {
      const surface = parseCssColor(colours[surfaceName]);
      assert.ok(surface, `${themeName}: ${surfaceName} is not a colour`);
      const ratio = roundRatio(contrastRatio(boundary, surface));
      assert.ok(
        ratio >= 3,
        `themes.${themeName}.color.border-strong (${colours['border-strong']}) measures ${ratio}:1 on ` +
          `${surfaceName} (${colours[surfaceName]}); WCAG 1.4.11 requires 3:1`,
      );
    }
  }
});

test('the decorative border token is kept below the control-boundary threshold', async () => {
  // Documented intent, not a WCAG rule: `border` must not be reused as a control
  // outline. If it ever reaches 3:1 the distinction has been lost and a designer
  // has silently promoted a divider to an affordance.
  const tokens = JSON.parse(await source());

  for (const themeName of ['light', 'dark']) {
    const colours = tokens.themes[themeName].color;
    const ratio = roundRatio(
      contrastRatio(parseCssColor(colours.border), parseCssColor(colours.surface)),
    );
    assert.ok(ratio < 3, `themes.${themeName}.color.border now measures ${ratio}:1 on surface`);
  }
});
