import { compositeOver, contrastRatio, effectiveBackground, parseCssColor, roundRatio, toHex } from '../color.js';

export const id = 'focusVisible';
export const title = 'Visible keyboard focus (WCAG 2.4.7)';

/**
 * WCAG 2.2:
 *   - **2.4.7 Focus Visible (AA)** — any keyboard-operable control must have a
 *     visible focus indicator. This is the criterion the check fails on.
 *   - **2.4.11 Focus Not Obscured (Minimum) (AA)** — the focused component must
 *     not be entirely hidden by author-created content. Entirely-obscured and
 *     clipped indicators are reported as failures here.
 *   - **2.4.13 Focus Appearance (AAA)** — thicker, higher-contrast indicators.
 *     Deliberately **advisory only**: it is AAA, and automated thickness/area
 *     reasoning is not a substitute for human judgement.
 *
 * Focus is reached with real `Tab` presses, not `element.focus()`, because
 * `:focus-visible` depends on interaction modality. A check that focuses
 * programmatically measures a state a keyboard user may never see.
 *
 * A visible indicator is not proof of compliance: it says something was
 * painted. Whether it is *perceivable* at 200 % zoom, on a projector, or
 * against a photo background remains a human judgement, which is why this
 * check ships at warning severity.
 */

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button',
  'input:not([type="hidden"])',
  'select',
  'textarea',
  'summary',
  '[tabindex]:not([tabindex="-1"])',
  '[contenteditable="true"]',
].join(',');

const DEFAULT_MAX_ELEMENTS = 40;

export async function run({ page, checkConfig }) {
  const maxElements = Number.isFinite(checkConfig?.maxElements)
    ? Math.max(1, Math.min(200, checkConfig.maxElements))
    : DEFAULT_MAX_ELEMENTS;
  const minThickness = Number.isFinite(checkConfig?.minIndicatorThickness)
    ? checkConfig.minIndicatorThickness
    : 2;
  const minContrast = Number.isFinite(checkConfig?.minIndicatorContrast)
    ? checkConfig.minIndicatorContrast
    : 3;

  // 1. Baseline styles while nothing is focused, so a paint-only indicator
  //    (background or border change) is still detectable.
  const baselines = await page.evaluate((selector) => {
    const snap = (el) => {
      const style = getComputedStyle(el);
      return {
        backgroundColor: style.backgroundColor,
        color: style.color,
        borderTopColor: style.borderTopColor,
        borderTopWidth: style.borderTopWidth,
        boxShadow: style.boxShadow,
        outlineStyle: style.outlineStyle,
        outlineWidth: style.outlineWidth,
      };
    };
    // A structural path, not classes: two sibling buttons often share a class,
    // and a colliding key would end the tab walk early.
    const key = (el) => {
      const parts = [];
      let node = el;
      while (node && node.nodeType === 1 && node !== document.documentElement) {
        let index = 1;
        let sibling = node;
        while ((sibling = sibling.previousElementSibling)) {
          if (sibling.tagName === node.tagName) index += 1;
        }
        parts.unshift(`${node.tagName.toLowerCase()}:nth-of-type(${index})`);
        node = node.parentElement;
      }
      return parts.join(' > ');
    };
    const out = {};
    for (const el of document.querySelectorAll(selector)) {
      const style = getComputedStyle(el);
      if (style.display === 'none' || style.visibility !== 'visible') continue;
      if (el.getClientRects().length === 0) continue;
      if (el.matches(':disabled') || el.getAttribute('aria-disabled') === 'true') continue;
      if (el.tabIndex < 0) continue;
      const k = key(el);
      if (!(k in out)) out[k] = snap(el);
    }
    return out;
  }, FOCUSABLE_SELECTOR);

  // 2. Walk the real tab order.
  const records = [];
  const seen = new Set();
  let tabStops = 0;

  await page.evaluate(() => document.activeElement?.blur?.());

  for (let i = 0; i < maxElements; i += 1) {
    await page.keyboard.press('Tab');
    const record = await page.evaluate(() => {
      const el = document.activeElement;
      if (!el || el === document.body || el === document.documentElement) return { done: true };

      const describe = (node) => {
        const parts = [];
        let current = node;
        while (current && current.nodeType === 1 && parts.length < 4) {
          let part = current.tagName.toLowerCase();
          if (current.id) {
            parts.unshift(`${part}#${current.id}`);
            break;
          }
          const classes = (current.getAttribute('class') ?? '')
            .trim()
            .split(/\s+/)
            .filter(Boolean)
            .slice(0, 2);
          if (classes.length > 0) part += `.${classes.join('.')}`;
          parts.unshift(part);
          current = current.parentElement;
        }
        return parts.join(' > ');
      };
      const key = (node) => {
        const parts = [];
        let current = node;
        while (current && current.nodeType === 1 && current !== document.documentElement) {
          let index = 1;
          let sibling = current;
          while ((sibling = sibling.previousElementSibling)) {
            if (sibling.tagName === current.tagName) index += 1;
          }
          parts.unshift(`${current.tagName.toLowerCase()}:nth-of-type(${index})`);
          current = current.parentElement;
        }
        return parts.join(' > ');
      };

      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return { done: true };

      const style = getComputedStyle(el);
      const alpha = (value) => {
        const match = String(value ?? '').match(/rgba?\(([^)]+)\)/);
        if (!match) return 1;
        const parts = match[1].split(/[,\s/]+/).filter(Boolean);
        return parts.length > 3 ? Number(parts[3]) : 1;
      };

      const outlineWidth = Number.parseFloat(style.outlineWidth) || 0;
      const outlineOffset = Number.parseFloat(style.outlineOffset) || 0;
      const outlineVisible =
        style.outlineStyle !== 'none' && outlineWidth > 0 && alpha(style.outlineColor) > 0;

      // A box-shadow paints an indicator only if at least one colour is opaque
      // enough to be seen; `rgba(0,0,0,0) 0 0 0 2px` is an invisible shadow.
      const shadowColours = String(style.boxShadow ?? '').match(/rgba?\([^)]+\)/g) ?? [];
      const shadowVisible = style.boxShadow !== 'none' && shadowColours.some((c) => alpha(c) > 0);

      // The indicator's outer edge, used only for clip detection below.
      const spread = Math.max(outlineVisible ? outlineWidth + outlineOffset : 0, 2);
      const ring = {
        left: rect.left - spread,
        top: rect.top - spread,
        right: rect.right + spread,
        bottom: rect.bottom + spread,
      };

      // Obscuration is measured over the element's *interior*, in paint order.
      // Sampling the ring with elementsFromPoint cannot work: an outline is not
      // hit-tested, so the ring's own pixels always resolve to whatever paints
      // behind it (the sidebar behind a skip link, for example) and every
      // element would look obscured. Instead: is something painted above this
      // element at every sample point?
      const insetX = Math.min(4, rect.width / 4);
      const insetY = Math.min(4, rect.height / 4);
      const interior = [
        [rect.left + insetX, rect.top + insetY],
        [rect.right - insetX, rect.top + insetY],
        [rect.left + insetX, rect.bottom - insetY],
        [rect.right - insetX, rect.bottom - insetY],
        [rect.left + rect.width / 2, rect.top + rect.height / 2],
      ];
      let covered = 0;
      let sampleable = 0;
      let coverer = null;
      for (const [x, y] of interior) {
        if (x < 0 || y < 0 || x > window.innerWidth || y > window.innerHeight) continue;
        const stack = document.elementsFromPoint(x, y);
        const selfIndex = stack.indexOf(el);
        if (selfIndex === -1) continue; // not hit-testable here (pointer-events, shadow)
        sampleable += 1;
        const foreign = stack
          .slice(0, selfIndex)
          .find((node) => !el.contains(node) && !node.contains(el));
        if (foreign) {
          covered += 1;
          coverer = coverer ?? describe(foreign);
        }
      }
      const obscured = sampleable > 0 && covered === sampleable;

      // Clipping: an ancestor with overflow hidden can cut the ring away.
      let clipped = false;
      let clippedBy = null;
      let ancestor = el.parentElement;
      while (ancestor && ancestor !== document.body) {
        const ancestorStyle = getComputedStyle(ancestor);
        if (ancestorStyle.overflow !== 'visible' || ancestorStyle.overflowX !== 'visible') {
          const box = ancestor.getBoundingClientRect();
          // A zero-area clip box cannot show any part of the indicator, and a
          // ring that does not overlap the box at all is cut away entirely.
          const degenerate = box.width === 0 || box.height === 0;
          if (
            degenerate ||
            ring.right <= box.left ||
            ring.left >= box.right ||
            ring.bottom <= box.top ||
            ring.top >= box.bottom
          ) {
            clipped = true;
            clippedBy = describe(ancestor);
            break;
          }
        }
        ancestor = ancestor.parentElement;
      }

      const layers = [];
      let node = el.parentElement;
      while (node && node.nodeType === 1 && layers.length < 8) {
        const s = getComputedStyle(node);
        if (s.backgroundImage && s.backgroundImage !== 'none') break;
        layers.push(s.backgroundColor);
        node = node.parentElement;
      }

      return {
        done: false,
        key: key(el),
        selector: describe(el),
        tag: el.tagName.toLowerCase(),
        text: (el.innerText || el.getAttribute('aria-label') || '').trim().replace(/\s+/g, ' ').slice(0, 60),
        matchesFocusVisible: el.matches(':focus-visible'),
        paint: {
          backgroundColor: style.backgroundColor,
          color: style.color,
          borderTopColor: style.borderTopColor,
          borderTopWidth: style.borderTopWidth,
          boxShadow: style.boxShadow,
          outlineStyle: style.outlineStyle,
          outlineWidth: style.outlineWidth,
        },
        outline: {
          visible: outlineVisible,
          width: outlineWidth,
          offset: outlineOffset,
          color: style.outlineColor,
        },
        shadow: { visible: shadowVisible, value: style.boxShadow },
        ownBackground: style.backgroundColor,
        parentLayers: layers,
        obscured: { value: obscured, by: coverer, points: sampleable, covered },
        clipped: { value: clipped, by: clippedBy },
      };
    });

    if (record.done) break;
    tabStops += 1;
    if (seen.has(record.key)) break; // tab order cycled
    seen.add(record.key);
    records.push({ ...record, baseline: baselines[record.key] ?? null });
  }

  return summarise({ records, tabStops, minThickness, minContrast });
}

/** Does any painted property differ from the unfocused baseline? */
function paintChanged(record) {
  const before = record.baseline;
  if (!before) return false;
  const after = record.paint;
  return (
    before.backgroundColor !== after.backgroundColor ||
    before.color !== after.color ||
    before.borderTopColor !== after.borderTopColor ||
    before.borderTopWidth !== after.borderTopWidth ||
    before.boxShadow !== after.boxShadow
  );
}

/**
 * Turn raw tab-walk records into a verdict.
 *
 * Pure and exported so the decision rules can be tested without a browser.
 */
export function summarise({ records, tabStops = records.length, minThickness = 2, minContrast = 3 }) {
  const violations = [];
  const advisories = [];
  const manualReview = [];
  const mechanisms = { outline: 0, 'box-shadow': 0, paint: 0, none: 0 };

  for (const record of records) {
    const base = { selector: record.selector, text: record.text };
    const mechanism = record.outline.visible
      ? 'outline'
      : record.shadow.visible
        ? 'box-shadow'
        : paintChanged(record)
          ? 'paint'
          : 'none';
    mechanisms[mechanism] += 1;

    if (mechanism === 'none') {
      violations.push({
        ...base,
        reason: 'no visible focus indicator',
        observed:
          'focus reached by keyboard, but outline, box-shadow, background, text and border were unchanged',
        wcag: '2.4.7 Focus Visible (AA)',
        why: 'A keyboard user cannot tell which control will activate, so the page cannot be operated reliably without a mouse.',
        remediation:
          'Add a :focus-visible style that changes something perceivable — an outline of at least 2px with an offset, or a distinct box-shadow — and never leave `outline: none` without a replacement.',
        confidence: 'measured',
      });
      continue;
    }

    if (record.obscured.value || record.clipped.value) {
      violations.push({
        ...base,
        reason: record.obscured.value ? 'focus indicator obscured' : 'focus indicator clipped',
        observed: record.obscured.value
          ? `${record.obscured.covered}/${record.obscured.points} sample points of the indicator are covered by ${record.obscured.by}`
          : `the indicator ring falls entirely outside the overflow clip of ${record.clipped.by}`,
        wcag: '2.4.11 Focus Not Obscured (Minimum) (AA)',
        why: 'The control receives focus but its indicator cannot be seen, which is indistinguishable from no indicator for the user.',
        remediation:
          'Ensure sticky headers, overlays and scroll containers do not cover the focused element and that focus can scroll it into view.',
        confidence: 'measured',
      });
      continue;
    }

    // 2.4.13 is AAA: report, never fail.
    if (record.outline.visible && record.outline.width + 1e-9 < minThickness) {
      advisories.push({
        ...base,
        reason: 'thin focus outline',
        measured: `${record.outline.width}px outline`,
        wcag: '2.4.13 Focus Appearance (AAA)',
        note: `Consider at least ${minThickness}px for a clearly perceivable ring.`,
      });
    }

    if (record.outline.visible) {
      const outline = parseCssColor(record.outline.color);
      const own = parseCssColor(record.ownBackground);
      const layers = record.parentLayers.map(parseCssColor).filter(Boolean);
      if (!outline || outline.a === 0) {
        manualReview.push({
          ...base,
          reason: 'outline colour could not be resolved; indicator visibility is unverified',
        });
      } else if (layers.length === record.parentLayers.length) {
        const behind = effectiveBackground(layers);
        const againstOwn = own && own.a > 0 ? (own.a < 1 ? compositeOver(own, behind) : own) : behind;
        // The ring sits outside the border box, but an inset/offset outline can
        // land on the element's own fill. Take the better of the two, so this
        // never reports a false problem.
        const ratio = roundRatio(
          Math.max(contrastRatio(outline, behind), contrastRatio(outline, againstOwn)),
        );
        if (ratio + 1e-9 < minContrast) {
          advisories.push({
            ...base,
            reason: 'low-contrast focus indicator',
            measured: `${toHex(outline)} at ${ratio}:1`,
            wcag: '2.4.13 Focus Appearance (AAA)',
            note: `Aim for at least ${minContrast}:1 against the adjacent colour.`,
          });
        }
      } else {
        manualReview.push({
          ...base,
          reason: 'ancestor background could not be parsed; indicator contrast unverified',
        });
      }
    }

    if (!record.matchesFocusVisible) {
      advisories.push({
        ...base,
        reason: ':focus-visible did not match under keyboard focus',
        measured: 'keyboard modality',
        wcag: '2.4.7 Focus Visible (AA)',
        note: 'The indicator comes from :focus and may also appear for mouse users. Verify the intended behaviour manually.',
      });
    }
  }

  const evidence = {
    wcag:
      '2.4.7 Focus Visible (AA) — enforced; 2.4.11 Focus Not Obscured Minimum (AA) — enforced; ' +
      '2.4.13 Focus Appearance (AAA) — advisory only',
    confidence: manualReview.length > 0 ? 'partial — some indicators need manual review' : 'measured',
    tabStops,
    checked: records.length,
    mechanisms,
    violations: violations.slice(0, 20),
    advisories: advisories.slice(0, 10),
    manualReview: manualReview.slice(0, 10),
  };

  if (records.length === 0) {
    return {
      skip: 'No keyboard-focusable elements were reachable with Tab.',
      evidence,
    };
  }

  const summary =
    `${records.length} of ${tabStops} tab stop(s) inspected: ${mechanisms.outline} outline, ` +
    `${mechanisms['box-shadow']} box-shadow, ${mechanisms.paint} paint-only, ${mechanisms.none} with ` +
    `no indicator; ${violations.length} focus problem(s), ${advisories.length} 2.4.13 advisory/advisories.`;

  if (violations.length === 0) return { ok: true, message: summary, evidence };

  return {
    ok: false,
    message: summary,
    evidence,
    remediation:
      'Give every keyboard-focusable control a perceivable :focus-visible indicator and make sure ' +
      'sticky or overlay content cannot cover it. Do not remove outlines without a replacement.',
  };
}
