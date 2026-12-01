export const id = 'nonTextContrast';
export const title = 'Non-text contrast (WCAG 1.4.11)';

import { compositeOver, contrastRatio, effectiveBackground, parseCssColor, roundRatio, toHex } from '../color.js';

/**
 * WCAG 2.2 SC 1.4.11 requires that the visual information needed to identify a
 * UI component or a meaningful graphic has at least 3:1 contrast against
 * adjacent colours.
 *
 * What this check measures, and what it refuses to guess:
 *
 *   - A control's **boundary** (border) against the background behind it.
 *   - A control's **fill** against that same background when the fill, not a
 *     border, is what makes the component recognisable.
 *   - A **meaningful icon's** fill/stroke against its background.
 *
 * Four result categories are reported separately, and only `fail` affects the
 * verdict:
 *
 *   pass            measured and at or above the threshold
 *   fail            measured and below the threshold
 *   manual          cannot be measured reliably (gradient, image, opacity chain,
 *                   unsupported colour syntax, pseudo-element state)
 *   notApplicable   the component's identity is carried by its text, or it is
 *                   inactive, so 1.4.11 does not apply
 *
 * Uncertain measurements are never converted into a pass or a failure.
 */

const MIN_RATIO = 3;

/** Elements whose boundary or fill is expected to identify them. */
const CONTROL_SELECTOR = [
  'input:not([type="hidden"])',
  'select',
  'textarea',
  'button',
  '[role="button"]',
  '[role="switch"]',
  '[role="checkbox"]',
  '[role="radio"]',
  '[role="slider"]',
  '[role="combobox"]',
  '[role="textbox"]',
].join(',');

const ICON_SELECTOR = 'svg[role="img"], img[role="img"], svg[aria-label], img[alt]:not([alt=""])';

async function measure(page) {
  return page.evaluate(
    ({ controlSelector, iconSelector }) => {
      const describe = (el) => {
        const parts = [];
        let node = el;
        while (node && node.nodeType === 1 && parts.length < 4) {
          let part = node.tagName.toLowerCase();
          if (node.id) {
            parts.unshift(`${part}#${node.id}`);
            break;
          }
          const classes = (node.getAttribute('class') ?? '')
            .trim()
            .split(/\s+/)
            .filter(Boolean)
            .slice(0, 2);
          if (classes.length > 0) part += `.${classes.join('.')}`;
          parts.unshift(part);
          node = node.parentElement;
        }
        return parts.join(' > ');
      };

      /**
       * Background colours painted behind `el`, nearest first, stopping at the
       * first opaque layer. `hasImage` marks a gradient/image that no colour
       * measurement can represent; `translucentAncestor` marks an opacity chain
       * this check does not composite.
       */
      const backgroundOf = (el) => {
        const layers = [];
        let hasImage = false;
        let translucentAncestor = false;
        let node = el.parentElement;
        while (node && node.nodeType === 1) {
          const style = getComputedStyle(node);
          if (style.backgroundImage && style.backgroundImage !== 'none') {
            hasImage = true;
            break;
          }
          const opacity = Number.parseFloat(style.opacity ?? '1');
          if (Number.isFinite(opacity) && opacity < 1) translucentAncestor = true;
          const colour = style.backgroundColor;
          if (colour && colour !== 'rgba(0, 0, 0, 0)' && colour !== 'transparent') {
            layers.push(colour);
            const match = colour.match(/rgba?\(([^)]+)\)/);
            const alpha = match
              ? Number.parseFloat(match[1].split(/[,\s/]+/).filter(Boolean)[3] ?? '1')
              : 1;
            if (!Number.isFinite(alpha) || alpha >= 1) break;
          }
          node = node.parentElement;
        }
        return { layers, hasImage, translucentAncestor };
      };

      const box = (el, kind) => {
        const style = getComputedStyle(el);
        const disabled =
          el.matches(':disabled') ||
          el.getAttribute('aria-disabled') === 'true' ||
          el.closest('fieldset[disabled]') !== null;
        const background = backgroundOf(el);

        const borders = ['Top', 'Right', 'Bottom', 'Left'].map((side) => ({
          width: Number.parseFloat(style[`border${side}Width`]) || 0,
          style: style[`border${side}Style`],
          color: style[`border${side}Color`],
        }));
        // The thinnest painted side decides: a 1px hairline is still the
        // boundary a user has to see.
        const painted = borders.filter(
          (border) => border.width > 0 && border.style !== 'none' && border.style !== 'hidden',
        );
        const border = painted.length > 0
          ? painted.reduce((a, b) => (a.width <= b.width ? a : b))
          : null;

        return {
          selector: describe(el),
          kind,
          tag: el.tagName.toLowerCase(),
          text: (el.innerText || el.getAttribute('aria-label') || '').trim().slice(0, 60),
          border,
          backgroundColor: style.backgroundColor,
          backgroundImage: style.backgroundImage,
          parentLayers: background.layers,
          parentHasImage: background.hasImage,
          parentTranslucent: background.translucentAncestor,
          disabled,
          hasAppearanceOverride: style.appearance === 'none',
          fill: style.fill,
          stroke: style.stroke,
          strokeWidth: style.strokeWidth,
          checked: el.getAttribute('aria-checked') ?? null,
          inputType: el.getAttribute('type'),
        };
      };

      const controls = [];
      for (const el of document.querySelectorAll(controlSelector)) {
        const style = getComputedStyle(el);
        if (style.display === 'none' || style.visibility !== 'visible') continue;
        if (el.getClientRects().length === 0) continue;
        controls.push(box(el, 'control'));
      }

      const icons = [];
      for (const el of document.querySelectorAll(iconSelector)) {
        const style = getComputedStyle(el);
        if (style.display === 'none' || style.visibility !== 'visible') continue;
        if (el.getClientRects().length === 0) continue;
        // `role="img"` on an SVG that is inside a labelled control is usually
        // decorative reinforcement of the control's text.
        if (el.closest('button, a[href], label')) continue;
        icons.push(box(el, 'icon'));
      }

      return { controls, icons };
    },
    { controlSelector: CONTROL_SELECTOR, iconSelector: ICON_SELECTOR },
  );
}

function colourOrNull(value) {
  const parsed = parseCssColor(value);
  return parsed ?? null;
}

/** Is this element's own fill distinguishable from what is behind it? */
function analyseControl(sample) {
  const base = { selector: sample.selector, kind: sample.kind, text: sample.text };

  if (sample.disabled) {
    return { ...base, category: 'notApplicable', reason: 'inactive control — 1.4.11 exempts inactive components' };
  }
  if (sample.parentHasImage) {
    return {
      ...base,
      category: 'manual',
      reason: 'the background behind this control is an image or gradient and cannot be measured',
    };
  }
  if (sample.parentTranslucent) {
    return {
      ...base,
      category: 'manual',
      reason: 'an ancestor has opacity < 1; the composited result is not measured',
    };
  }

  const parentLayers = sample.parentLayers.map(colourOrNull).filter(Boolean);
  if (parentLayers.length !== sample.parentLayers.length) {
    return { ...base, category: 'manual', reason: 'unsupported colour syntax in an ancestor background' };
  }
  const behind = effectiveBackground(parentLayers);

  const borderColor = sample.border ? colourOrNull(sample.border.color) : null;
  const borderPainted = sample.border && borderColor && borderColor.a > 0;
  const fill = colourOrNull(sample.backgroundColor);

  // 1.4.11 asks whether the component is *identifiable*. Either its boundary or
  // its fill can carry that information, so a control passes when **either**
  // reaches 3:1. Testing only the border would flag a control whose fill
  // already distinguishes it.
  const candidates = [];
  if (borderPainted) {
    const colour = borderColor.a < 1 ? compositeOver(borderColor, behind) : borderColor;
    candidates.push({
      paint: 'border',
      colour: toHex(colour),
      ratio: roundRatio(contrastRatio(colour, behind)),
    });
  }
  if (fill && fill.a > 0) {
    const colour = fill.a < 1 ? compositeOver(fill, behind) : fill;
    if (toHex(colour) !== toHex(behind)) {
      candidates.push({
        paint: 'fill',
        colour: toHex(colour),
        ratio: roundRatio(contrastRatio(colour, behind)),
      });
    }
  }

  if (candidates.length > 0) {
    candidates.sort((a, b) => b.ratio - a.ratio);
    const best = candidates[0];
    const measurement = {
      ...best,
      against: toHex(behind),
      required: MIN_RATIO,
      alternatives: candidates.slice(1),
    };
    if (best.ratio + 1e-9 >= MIN_RATIO) return { ...base, category: 'pass', measurement };
    return {
      ...base,
      category: 'fail',
      measurement,
      reason: `${best.paint} contrast ${best.ratio}:1 is below the 3:1 minimum`,
    };
  }

  if (fill && fill.a > 0 && toHex(fill) === toHex(behind)) {
    return {
      ...base,
      category: 'notApplicable',
      reason: 'no painted border and no distinct fill; the control is identified by its text',
    };
  }

  const isField = ['input', 'select', 'textarea'].includes(sample.tag);
  if (isField) {
    return {
      ...base,
      category: 'fail',
      reason: 'form field has no visible border or fill, so its boundary cannot be perceived',
    };
  }

  return {
    ...base,
    category: 'notApplicable',
    reason: 'no border or fill to measure; the control is identified by its text',
  };
}

function analyseIcon(sample) {
  const base = { selector: sample.selector, kind: 'icon', text: sample.text };

  if (sample.parentHasImage) {
    return { ...base, category: 'manual', reason: 'icon over an image or gradient cannot be measured' };
  }
  if (sample.parentTranslucent) {
    return { ...base, category: 'manual', reason: 'an ancestor has opacity < 1' };
  }

  const parentLayers = sample.parentLayers.map(colourOrNull).filter(Boolean);
  if (parentLayers.length !== sample.parentLayers.length) {
    return { ...base, category: 'manual', reason: 'unsupported colour syntax in an ancestor background' };
  }
  const behind = effectiveBackground(parentLayers);

  const candidates = [];
  const fill = colourOrNull(sample.fill);
  const stroke = colourOrNull(sample.stroke);
  if (fill && fill.a > 0 && sample.fill !== 'none') candidates.push({ paint: 'fill', colour: fill });
  if (stroke && stroke.a > 0 && sample.stroke !== 'none' && Number.parseFloat(sample.strokeWidth) > 0) {
    candidates.push({ paint: 'stroke', colour: stroke });
  }

  if (candidates.length === 0) {
    return {
      ...base,
      category: 'manual',
      reason: 'the icon paints with none/currentColor or an inherited value that cannot be resolved here',
    };
  }

  const measured = candidates.map((candidate) => {
    const colour = candidate.colour.a < 1 ? compositeOver(candidate.colour, behind) : candidate.colour;
    return {
      paint: candidate.paint,
      colour: toHex(colour),
      ratio: roundRatio(contrastRatio(colour, behind)),
    };
  });
  // The best-contrasting paint is what the user can actually see.
  measured.sort((a, b) => b.ratio - a.ratio);
  const best = measured[0];
  const measurement = { ...best, against: toHex(behind), required: MIN_RATIO };

  if (best.ratio + 1e-9 >= MIN_RATIO) return { ...base, category: 'pass', measurement };
  return {
    ...base,
    category: 'fail',
    measurement,
    reason: `${best.paint} contrast ${best.ratio}:1 is below the 3:1 minimum`,
  };
}

/**
 * Classify raw samples. Pure: every decision is testable without a browser.
 *
 * @param {{controls: object[], icons: object[]}} samples
 */
/**
 * Collapse repeated identical findings (ten table rows with the same ghost
 * button) into one entry with a count, so the report stays readable without
 * hiding how many elements are affected.
 */
function dedupe(list) {
  const seen = new Map();
  for (const item of list) {
    const key = `${item.selector}|${item.text}|${item.reason}`;
    if (seen.has(key)) {
      seen.get(key).occurrences += 1;
      continue;
    }
    seen.set(key, { ...item, occurrences: 1 });
  }
  return [...seen.values()];
}

export function evaluateSamples(samples) {
  const results = [
    ...(samples.controls ?? []).map(analyseControl),
    ...(samples.icons ?? []).map(analyseIcon),
  ];

  const byCategory = { pass: [], fail: [], manual: [], notApplicable: [] };
  for (const result of results) byCategory[result.category].push(result);

  return {
    total: results.length,
    counts: {
      pass: byCategory.pass.length,
      fail: byCategory.fail.length,
      manual: byCategory.manual.length,
      notApplicable: byCategory.notApplicable.length,
    },
    failures: dedupe(byCategory.fail),
    manualReview: dedupe(byCategory.manual),
  };
}

export async function run({ page, checkConfig }) {
  const samples = await measure(page);
  const outcome = evaluateSamples(samples);

  const evidence = {
    wcag: '1.4.11 Non-text Contrast (AA)',
    confidence: outcome.counts.manual > 0 ? 'partial — some components need manual review' : 'measured',
    counts: outcome.counts,
    failures: outcome.failures.slice(0, 20),
    manualReview: outcome.manualReview.slice(0, 10),
    notApplicable: outcome.counts.notApplicable,
    threshold: MIN_RATIO,
    checkConfig: { enabled: checkConfig?.enabled ?? true },
  };

  if (outcome.total === 0) {
    return { skip: 'No UI components or meaningful icons on this page.', evidence };
  }

  const summary =
    `${outcome.total} component(s)/icon(s) inspected: ${outcome.counts.pass} pass, ` +
    `${outcome.counts.fail} below 3:1, ${outcome.counts.manual} need manual review, ` +
    `${outcome.counts.notApplicable} not applicable.`;

  if (outcome.counts.fail === 0) {
    return { ok: true, message: summary, evidence };
  }

  return {
    ok: false,
    message: summary,
    evidence,
    remediation:
      'Raise the border, fill or icon colour to at least 3:1 against the adjacent background. ' +
      'Decorative separators and inactive controls are exempt — do not darken those. Review the ' +
      'manual-review list separately; it is not counted as a pass.',
  };
}
