/**
 * Phase 35 regression suite — the two bundled examples.
 *
 * Phase 34 measured 19 control boundaries below WCAG 1.4.11's 3:1: six per
 * viewport on Northwind and thirteen per viewport on Sentinel. Every one traced
 * to the shared `color.border-strong` token. This suite runs the shipped checks
 * against the real pages, at all three viewports, in the theme each application
 * actually ships.
 *
 * It deliberately asserts the *measured* result rather than a hard-coded colour
 * string, so a future design change that keeps the boundary legible still
 * passes, while a regression fails with the ratio that caused it.
 *
 * Why only the shipped theme: neither example is a dual-theme product. Northwind
 * is light by declaration and Sentinel is dark; each keeps its own rail, status
 * or severity palette outside the shared token file, and those palettes have no
 * dark/light counterpart. Flipping `data-theme` is a diagnostic of the shared
 * tokens, not a supported mode — measured, it leaves 19 text and 1 non-text
 * finding on Northwind's alternate dark render and 4–14 text findings on
 * Sentinel's alternate light render, all in example-local colours. Asserting
 * those as regressions would demand a theme redesign this phase did not
 * undertake. Both generated token sets are still covered: by
 * `tests/unit/design-tokens.test.js` for contrast, by `themes.test.js` for the
 * switch, and by the `contrast-shipped-boundaries.html` fixture for the old and
 * new values side by side. The alternate-theme measurements are recorded in
 * `review/phase-35/accessibility/evidence/theme-probe.json` and the report.
 */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { startStaticServer } from '../../tools/lib/server.js';
import { compositeOver, contrastRatio, effectiveBackground, parseCssColor, roundRatio } from '../../tools/lib/color.js';
import * as nonTextContrast from '../../tools/lib/checks/non-text-contrast.js';
import * as textContrast from '../../tools/lib/checks/contrast.js';
import * as focusVisible from '../../tools/lib/checks/focus-visible.js';

const PROJECT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const PAGES = [
  {
    id: 'saas-dashboard',
    path: '/examples/saas-dashboard/index.html',
    theme: 'light',
    inspected: 11,
    // The six controls Phase 34 reported below 3:1, plus the shared values.
    controls: [
      { selector: 'input#account-search', label: 'search field' },
      { selector: 'button.button-secondary', label: 'secondary button' },
      { selector: 'button.icon-button', label: 'icon button' },
      { selector: 'button.chip:not(.is-active)', label: 'filter chip' },
    ],
  },
  {
    id: 'cybersecurity-dashboard',
    path: '/examples/cybersecurity-dashboard/index.html',
    theme: 'dark',
    inspected: 14,
    controls: [
      { selector: 'input#alert-search', label: 'search field' },
      { selector: 'button.button-secondary', label: 'secondary button' },
      { selector: 'button.chip:not(.is-active)', label: 'severity chip' },
      { selector: 'button.button-ghost', label: 'table row action' },
    ],
  },
];

const VIEWPORTS = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'tablet', width: 834, height: 1112 },
  { name: 'mobile', width: 390, height: 844 },
];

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

async function openPage(pageDef, viewport) {
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  await page.goto(server.urlFor(pageDef.path), { waitUntil: 'load' });
  await page.evaluate(() => (document.fonts?.ready ?? Promise.resolve()));
  return { context, page };
}

/**
 * Measure one control's painted boundary exactly as the check does: composite
 * its own translucent paint, then compare against the flattened ancestor stack.
 */
async function boundaryOf(page, selector) {
  return page.evaluate((target) => {
    const element = document.querySelector(target);
    if (!element) return null;
    const style = getComputedStyle(element);
    const layers = [];
    let node = element.parentElement;
    while (node && node.nodeType === 1) {
      const parent = getComputedStyle(node);
      if (parent.backgroundImage && parent.backgroundImage !== 'none') break;
      const colour = parent.backgroundColor;
      if (colour && colour !== 'rgba(0, 0, 0, 0)') {
        layers.push(colour);
        const match = colour.match(/rgba?\(([^)]+)\)/);
        const alpha = match ? Number.parseFloat(match[1].split(/[,\s/]+/).filter(Boolean)[3] ?? '1') : 1;
        if (!Number.isFinite(alpha) || alpha >= 1) break;
      }
      node = node.parentElement;
    }
    return {
      borderColour: style.borderTopColor,
      borderWidth: Number.parseFloat(style.borderTopWidth) || 0,
      borderStyle: style.borderTopStyle,
      fill: style.backgroundColor,
      layers,
    };
  }, selector);
}

function ratioFor(sample) {
  const behind = effectiveBackground(sample.layers.map((layer) => parseCssColor(layer)).filter(Boolean));
  const border = parseCssColor(sample.borderColour);
  const fill = parseCssColor(sample.fill);
  const candidates = [];
  if (border && border.a > 0 && sample.borderWidth > 0 && sample.borderStyle !== 'none') {
    const painted = border.a < 1 ? compositeOver(border, behind) : border;
    candidates.push(roundRatio(contrastRatio(painted, behind)));
  }
  if (fill && fill.a > 0) {
    const painted = fill.a < 1 ? compositeOver(fill, behind) : fill;
    candidates.push(roundRatio(contrastRatio(painted, behind)));
  }
  return candidates.length > 0 ? Math.max(...candidates) : 0;
}

for (const pageDef of PAGES) {
  test(`${pageDef.id} meets 1.4.11 in its shipped ${pageDef.theme} theme at every viewport`, async () => {
    for (const viewport of VIEWPORTS) {
      const { context, page } = await openPage(pageDef, viewport);
      try {
        const result = await nonTextContrast.run({ page, checkConfig: { enabled: true } });
        const where = `${pageDef.id} @ ${viewport.name} (${pageDef.theme})`;

        assert.equal(result.ok, true, `${where}: ${result.message}`);
        assert.equal(result.evidence.counts.fail, 0, `${where}: ${JSON.stringify(result.evidence.failures)}`);
        assert.equal(result.evidence.counts.manual, 0, `${where}: unmeasured controls must be reviewed`);
        // A lower bound, not an exact count: adding a control must not fail
        // this suite, but the check must genuinely have inspected the page.
        assert.ok(
          result.evidence.counts.pass + result.evidence.counts.notApplicable >= pageDef.inspected,
          where,
        );

        for (const { selector, label } of pageDef.controls) {
          const sample = await boundaryOf(page, selector);
          assert.ok(sample, `${where}: ${label} (${selector}) is missing from the page`);
          assert.ok(
            ratioFor(sample) >= 3,
            `${where}: ${label} measures ${ratioFor(sample)}:1, below 3:1`,
          );
        }
      } finally {
        await context.close();
      }
    }
  });

  test(`${pageDef.id} keeps text contrast in its shipped ${pageDef.theme} theme`, async () => {
    for (const viewport of [VIEWPORTS[0], VIEWPORTS[2]]) {
      const { context, page } = await openPage(pageDef, viewport);
      try {
        const result = await textContrast.run({ page, checkConfig: { enabled: true } });
        assert.notEqual(
          result.ok,
          false,
          `${pageDef.id} @ ${viewport.name} (${pageDef.theme}): ${result.message}\n` +
            JSON.stringify(result.evidence.violations?.slice(0, 6), null, 2),
        );
        assert.equal(
          result.evidence.unverifiableCount,
          0,
          `${pageDef.id} @ ${viewport.name} (${pageDef.theme}): text over an image needs manual review`,
        );
      } finally {
        await context.close();
      }
    }
  });
}

test('the focus indicator is present on every tab stop of both examples', async () => {
  const expectedStops = { 'saas-dashboard': 15, 'cybersecurity-dashboard': 20 };
  for (const pageDef of PAGES) {
    for (const viewport of [VIEWPORTS[0], VIEWPORTS[2]]) {
      const { context, page } = await openPage(pageDef, viewport);
      try {
        const result = await focusVisible.run({ page, checkConfig: { enabled: true } });
        const where = `${pageDef.id} @ ${viewport.name}`;
        assert.equal(result.ok, true, `${where}: ${result.message}`);
        assert.equal(result.evidence.tabStops, expectedStops[pageDef.id], where);
        assert.equal(result.evidence.mechanisms.none, 0, where);
        assert.equal(
          result.evidence.mechanisms.outline,
          expectedStops[pageDef.id],
          `${where}: every stop should show the outline`,
        );
      } finally {
        await context.close();
      }
    }
  }
});
