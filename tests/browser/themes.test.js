/**
 * Both examples consume one generated token sheet, but they are deliberately
 * *different* designs: Northwind is light, Sentinel is dark.
 *
 * These tests prove the shared file did not flatten that difference:
 *   - each example renders with the token values its DESIGN.md describes;
 *   - the host `prefers-color-scheme` cannot change either default;
 *   - an explicit `data-theme` attribute does switch the full set, so the light
 *     and dark values are both live rather than one of them being dead weight.
 */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { startStaticServer } from '../../tools/lib/server.js';

const PROJECT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const EXAMPLES = [
  {
    name: 'Northwind',
    path: '/examples/saas-dashboard/index.html',
    theme: 'light',
    token: { bg: '#f4f5f7', text: '#111827', surface: '#ffffff' },
    other: { theme: 'dark', bg: '#0a0f16', text: '#e9eef6' },
  },
  {
    name: 'Sentinel',
    path: '/examples/cybersecurity-dashboard/index.html',
    theme: 'dark',
    token: { bg: '#0a0f16', text: '#e9eef6', surface: '#111823' },
    other: { theme: 'light', bg: '#f4f5f7', text: '#111827' },
  },
];

const VIEWPORTS = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'mobile', width: 390, height: 844 },
];

const HOST_SCHEMES = ['light', 'dark'];

let server;
let browser;

before(async () => {
  server = await startStaticServer({ root: PROJECT });
  browser = await chromium.launch();
});

after(async () => {
  await browser?.close();
  await server?.close();
});

/** The resolved custom properties plus the painted body colours. */
async function tokenState(page) {
  return page.evaluate(() => {
    const root = getComputedStyle(document.documentElement);
    const body = getComputedStyle(document.body);
    const read = (name) => root.getPropertyValue(name).trim();
    return {
      theme: document.documentElement.dataset.theme ?? null,
      bg: read('--color-bg'),
      text: read('--color-text'),
      surface: read('--color-surface'),
      radiusLg: read('--radius-lg'),
      space4: read('--space-4'),
      bodyBg: body.backgroundColor,
      colorScheme: root.colorScheme,
      linksTokens: [...document.styleSheets].some((sheet) =>
        (sheet.href ?? '').endsWith('/knowledge/tokens.css'),
      ),
    };
  });
}

for (const example of EXAMPLES) {
  test(`${example.name} keeps its ${example.theme} identity at every viewport and host scheme`, async () => {
    for (const viewport of VIEWPORTS) {
      for (const colorScheme of HOST_SCHEMES) {
        const context = await browser.newContext({ viewport, colorScheme, reducedMotion: 'reduce' });
        try {
          const page = await context.newPage();
          await page.goto(server.urlFor(example.path), { waitUntil: 'load' });
          const state = await tokenState(page);
          const where = `${example.name} ${viewport.name} @ prefers-color-scheme:${colorScheme}`;

          assert.equal(
            state.theme,
            example.theme,
            `${where}: the page must declare its own theme`,
          );
          assert.equal(state.linksTokens, true, `${where}: knowledge/tokens.css must be linked`);
          assert.equal(state.bg, example.token.bg, `${where}: --color-bg`);
          assert.equal(state.text, example.token.text, `${where}: --color-text`);
          assert.equal(state.surface, example.token.surface, `${where}: --color-surface`);
          // Shared, theme-independent tokens must reach the example too.
          assert.equal(state.radiusLg, '14px', `${where}: --radius-lg from the token file`);
          assert.equal(state.space4, '16px', `${where}: --space-4 from the token file`);
        } finally {
          await context.close();
        }
      }
    }
  });

  test(`${example.name} switches to the complete ${example.other.theme} set on request`, async () => {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      colorScheme: example.theme,
      reducedMotion: 'reduce',
    });
    try {
      const page = await context.newPage();
      await page.goto(server.urlFor(example.path), { waitUntil: 'load' });

      await page.evaluate((theme) => {
        document.documentElement.dataset.theme = theme;
      }, example.other.theme);

      const state = await tokenState(page);
      assert.equal(state.theme, example.other.theme);
      assert.equal(state.bg, example.other.bg, 'background must come from the other theme');
      assert.equal(state.text, example.other.text, 'text must come from the other theme');
      assert.equal(state.colorScheme, example.other.theme, 'color-scheme must follow the theme');
    } finally {
      await context.close();
    }
  });
}
