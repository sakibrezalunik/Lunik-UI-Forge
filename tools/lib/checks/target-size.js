export const id = 'targetSize';
export const title = 'Target size minimum (WCAG 2.5.8)';

/**
 * WCAG 2.2 Success Criterion 2.5.8 requires pointer targets to be at least
 * 24 × 24 CSS pixels, with two exceptions that this check implements:
 *
 *   - **Spacing**: an undersized target passes if a 24px-diameter circle
 *     centred on it does not intersect another target.
 *   - **Inline**: a target inside a sentence — or one whose height is bounded
 *     by the line-height of surrounding non-target text — is exempt.
 *
 * Two further exceptions in the criterion are not inferred, because a machine
 * cannot tell whether a control is "essential" or drawn by the user agent
 * without modification. Those are handled honestly instead: a target the site
 * deliberately accepts can be excluded with `checks.targetSize.ignore`, and the
 * check reports itself as a warning rather than an error until its reliability
 * is established on real projects.
 *
 * Measurement happens in the page (rendered CSS pixels at the current
 * viewport). Classification is a pure function, so the geometry and exception
 * logic is unit-tested without a browser.
 */

const MIN_SIZE_DEFAULT = 24;
const MIN_SPACING_DEFAULT = 24;

/** Elements that are pointer targets when styled and enabled. */
const CANDIDATE_SELECTOR = [
  'a[href]',
  'button',
  'input:not([type="hidden"])',
  'select',
  'textarea',
  'summary',
  '[role="button"]',
  '[role="link"]',
  '[role="checkbox"]',
  '[role="radio"]',
  '[role="switch"]',
  '[role="tab"]',
  '[role="menuitem"]',
  '[role="option"]',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

/**
 * Collect every candidate target's rendered geometry.
 *
 * Runs in the browser. Returns raw facts only: no verdict, no thresholds. That
 * keeps the interesting logic testable in Node.
 *
 * @param {{minSize: number, minSpacing: number, ignore: string[]}} options
 */
export function measureOptionsFrom(checkConfig = {}) {
  return {
    minSize: Number.isFinite(checkConfig.minSize) ? checkConfig.minSize : MIN_SIZE_DEFAULT,
    minSpacing: Number.isFinite(checkConfig.minSpacing) ? checkConfig.minSpacing : MIN_SPACING_DEFAULT,
    ignore: Array.isArray(checkConfig.ignore) ? checkConfig.ignore.filter((s) => typeof s === 'string') : [],
  };
}

async function measure(page, { ignore }) {
  return page.evaluate(
    ({ selector, ignoreSelectors }) => {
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

      const matchesAny = (el, selectors) => {
        for (const sel of selectors) {
          try {
            if (el.matches(sel) || el.closest(sel)) return true;
          } catch {
            // An invalid selector is reported by config validation; ignore here
            // so one bad pattern cannot take the whole check down.
          }
        }
        return false;
      };

      const hasTextSibling = (el) => {
        const parent = el.parentElement;
        if (!parent) return false;
        for (const node of parent.childNodes) {
          if (node.nodeType === 3 && node.textContent.trim().length > 0) return true;
        }
        return false;
      };

      const lineHeightOf = (el) => {
        const style = getComputedStyle(el);
        const own = Number.parseFloat(style.lineHeight);
        if (Number.isFinite(own)) return own;
        const parent = el.parentElement;
        const inherited = parent ? Number.parseFloat(getComputedStyle(parent).lineHeight) : NaN;
        return Number.isFinite(inherited) ? inherited : null;
      };

      const nodes = (() => {
        try {
          return [...document.querySelectorAll(selector)];
        } catch {
          return [];
        }
      })();

      const candidates = [];
      const skipped = { hidden: [], disabled: [], ignored: 0 };
      const indexByElement = new Map();

      for (const el of nodes) {
        if (matchesAny(el, ignoreSelectors)) {
          skipped.ignored += 1;
          continue;
        }
        if (el.closest('[inert]')) {
          skipped.hidden.push(describe(el));
          continue;
        }
        if (el.matches(':disabled') || el.getAttribute('aria-disabled') === 'true') {
          skipped.disabled.push(describe(el));
          continue;
        }

        const style = getComputedStyle(el);
        if (style.display === 'none' || style.visibility !== 'visible') {
          skipped.hidden.push(describe(el));
          continue;
        }
        if (typeof el.checkVisibility === 'function') {
          try {
            if (!el.checkVisibility({ checkVisibilityCSS: true, checkOpacity: false })) {
              skipped.hidden.push(describe(el));
              continue;
            }
          } catch {
            // Older Chromium: fall back to the style checks above.
          }
        }

        // A checkbox or radio inside a label is clicked through the label, so
        // the label box is the real target. Measuring the input alone would
        // report a failure the user cannot perceive.
        let target = el;
        if (el.matches('input[type="checkbox"], input[type="radio"]')) {
          const label = el.closest('label');
          if (label) target = label;
        }

        const rect = target.getBoundingClientRect();
        if (!(rect.width > 0) || !(rect.height > 0)) {
          skipped.hidden.push(describe(el));
          continue;
        }

        // The inline exception is for a link inside a sentence, so it needs a
        // real inline box in a text flow — not merely an inline-block control
        // whose height happens to match the line. Inline-block buttons keep
        // their normal 24px obligation.
        const display = getComputedStyle(el).display;
        const lineHeight = lineHeightOf(el);
        const inlineInText =
          display === 'inline' &&
          hasTextSibling(el) &&
          (lineHeight === null || rect.height <= lineHeight + 2);

        candidates.push({
          index: candidates.length,
          selector: describe(el),
          tag: el.tagName.toLowerCase(),
          text: (el.innerText || el.getAttribute('aria-label') || el.getAttribute('value') || '')
            .trim()
            .replace(/\s+/g, ' ')
            .slice(0, 60),
          rect: {
            left: rect.left,
            top: rect.top,
            right: rect.right,
            bottom: rect.bottom,
            width: rect.width,
            height: rect.height,
          },
          inlineInText,
          role: el.getAttribute('role') ?? null,
        });
        indexByElement.set(el, candidates.length - 1);
      }

      // Containment pairs let classification tell "nested control" apart from
      // "two neighbours competing for the same pixels".
      const contains = [];
      for (const [el, index] of indexByElement) {
        for (const other of [el, ...el.querySelectorAll(selector)]) {
          const otherIndex = indexByElement.get(other);
          if (otherIndex === undefined || otherIndex === index) continue;
          contains.push([index, otherIndex]);
        }
      }

      return {
        viewport: { width: window.innerWidth, height: window.innerHeight },
        candidates,
        contains,
        skipped,
      };
    },
    { selector: CANDIDATE_SELECTOR, ignoreSelectors: ignore },
  );
}

/** Does a circle intersect an axis-aligned rectangle? */
export function circleIntersectsRect(circle, rect) {
  const nearestX = Math.max(rect.left, Math.min(circle.x, rect.right));
  const nearestY = Math.max(rect.top, Math.min(circle.y, rect.bottom));
  return Math.hypot(circle.x - nearestX, circle.y - nearestY) < circle.radius;
}

/** Do two circles overlap? */
export function circlesIntersect(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y) < a.radius + b.radius;
}

/** Do two rectangles share area? */
export function rectsIntersect(a, b) {
  return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
}

export function centerOf(rect) {
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, radius: 0 };
}

/**
 * Decide which measured targets violate 2.5.8.
 *
 * Pure: no DOM, no browser. Every rule that decides pass/fail lives here.
 *
 * @param {object} measurement output of {@link measure}
 * @param {{minSize: number, minSpacing: number}} options
 * @returns {object}
 */
export function classifyTargets(measurement, { minSize, minSpacing }) {
  const targets = measurement.candidates ?? [];
  const contains = new Set((measurement.contains ?? []).map(([a, b]) => `${a}:${b}`));
  const nested = (a, b) => contains.has(`${a}:${b}`) || contains.has(`${b}:${a}`);
  const radius = minSpacing / 2;

  const violations = [];
  const exempt = { sufficient: 0, spacing: 0, inline: 0 };

  for (const target of targets) {
    if (target.rect.width >= minSize && target.rect.height >= minSize) {
      exempt.sufficient += 1;
      continue;
    }
    if (target.inlineInText) {
      exempt.inline += 1;
      continue;
    }

    const circle = { ...centerOf(target.rect), radius };
    const collisions = [];
    let overlapping = false;

    for (const other of targets) {
      if (other.index === target.index) continue;
      // Nesting is recorded, not exempted. A small *control* nested inside a
      // larger target still competes for the same pixels, and 2.5.8's spacing
      // exception requires the circle to avoid every other target — including
      // the one it sits inside. Non-interactive decoration (an icon inside a
      // button) is never a candidate, so this does not flag ordinary buttons.
      const circleHit = circleIntersectsRect(circle, other.rect);
      const otherCircle = { ...centerOf(other.rect), radius };
      const otherUndersized = other.rect.width < minSize || other.rect.height < minSize;
      const circleVsCircle = otherUndersized && circlesIntersect(circle, otherCircle);

      if (circleHit || circleVsCircle) {
        collisions.push({
          selector: other.selector,
          distancePx: Number(
            Math.hypot(circle.x - otherCircle.x, circle.y - otherCircle.y).toFixed(1),
          ),
        });
      }
      if (!overlapping && rectsIntersect(target.rect, other.rect)) overlapping = true;
    }

    if (collisions.length === 0) {
      exempt.spacing += 1;
      continue;
    }

    violations.push({
      selector: target.selector,
      text: target.text,
      width: Number(target.rect.width.toFixed(1)),
      height: Number(target.rect.height.toFixed(1)),
      reason: overlapping ? 'overlaps another target' : 'too close to another target',
      nearestTarget: collisions[0].selector,
      nearestDistancePx: collisions[0].distancePx,
      collisions: collisions.length,
      nested: targets.some((other) => nested(target.index, other.index)),
    });
  }

  violations.sort((a, b) => a.width * a.height - b.width * b.height);

  return {
    violations,
    exempt,
    measured: targets.length,
    skipped: measurement.skipped ?? { hidden: [], disabled: [], ignored: 0 },
    viewport: measurement.viewport ?? null,
  };
}

/**
 * Run the check for one page at one viewport.
 *
 * The runner already iterates configured viewports, so a target that is 48px at
 * desktop and 20px at mobile is measured at each size and reported only where
 * it actually fails. That is the responsive behaviour, without guessing at
 * viewports the project has not configured.
 */
export async function run({ page, checkConfig }) {
  const options = measureOptionsFrom(checkConfig);

  if (typeof page.evaluate !== 'function') {
    return { skip: 'No page to measure.' };
  }

  const measurement = await measure(page, options);
  const result = classifyTargets(measurement, options);

  if (result.measured === 0) {
    return {
      skip: 'No interactive targets on this page.',
      evidence: {
        minSize: options.minSize,
        minSpacing: options.minSpacing,
        skipped: result.skipped,
      },
    };
  }

  const summary =
    `${result.measured} interactive target(s) measured at ${options.minSize}×${options.minSize}px minimum: ` +
    `${result.exempt.sufficient} sufficient, ${result.exempt.spacing} exempt by spacing, ` +
    `${result.exempt.inline} exempt as inline text, ${result.violations.length} undersized without an exception.`;

  const evidence = {
    minSize: options.minSize,
    minSpacing: options.minSpacing,
    viewport: result.viewport,
    counts: {
      measured: result.measured,
      sufficient: result.exempt.sufficient,
      exemptSpacing: result.exempt.spacing,
      exemptInline: result.exempt.inline,
      violations: result.violations.length,
      skippedHidden: result.skipped.hidden.length,
      skippedDisabled: result.skipped.disabled.length,
      skippedIgnored: result.skipped.ignored,
    },
    violations: result.violations.slice(0, 20),
    skippedHidden: result.skipped.hidden.slice(0, 10),
    skippedDisabled: result.skipped.disabled.slice(0, 10),
  };

  if (result.violations.length === 0) return { ok: true, message: summary, evidence };

  return {
    ok: false,
    message: summary,
    evidence,
    remediation:
      'Give each target at least 24×24 CSS pixels, or space it so a 24px circle centred on it ' +
      'does not touch another target. Inline links inside a sentence are exempt; controls that ' +
      'are genuinely exempt can be excluded with checks.targetSize.ignore.',
  };
}
