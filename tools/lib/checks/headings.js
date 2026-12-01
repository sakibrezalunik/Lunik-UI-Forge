export const id = 'headings';
export const title = 'Heading hierarchy';

/**
 * Heading structure.
 *
 * The distinction that keeps this check useful:
 *
 *   **violations** are accessibility defects — a heading that exists but conveys
 *   nothing (empty), `role="heading"` without the required `aria-level`, or a
 *   document with no level-1 heading at all.
 *
 *   **advisories** are structure recommendations. A skipped level (h2 → h4) is
 *   not automatically a WCAG 2.2 failure; it is weak structure worth fixing. So
 *   is a second h1, or a document that starts at h3. None of these fail the run.
 *
 * Reports are evaluated before scripted interactions, so content rendered only
 * after a user action is not included — that limit is stated in the report
 * rather than guessed around.
 */

async function measure(page) {
  return page.evaluate(() => {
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

    const visible = (el) => {
      const style = getComputedStyle(el);
      if (style.display === 'none' || style.visibility !== 'visible') return false;
      return el.getClientRects().length > 0;
    };

    const entries = [];
    for (const el of document.querySelectorAll('h1, h2, h3, h4, h5, h6, [role="heading"]')) {
      if (!visible(el)) continue;
      const tagLevel = /^h([1-6])$/.exec(el.tagName.toLowerCase())?.[1];
      const rawLevel = el.getAttribute('aria-level');
      const ariaLevel = rawLevel === null ? null : Number(rawLevel);
      const text = (el.textContent ?? '').replace(/\s+/g, ' ').trim();
      const hasName =
        text !== '' ||
        (el.getAttribute('aria-label') ?? '').trim() !== '' ||
        el.querySelector('img[alt]:not([alt=""])') !== null;

      entries.push({
        selector: describe(el),
        tag: el.tagName.toLowerCase(),
        level: tagLevel ? Number(tagLevel) : ariaLevel,
        explicitLevel: tagLevel ? Number(tagLevel) : ariaLevel,
        ariaLevel,
        role: el.getAttribute('role'),
        text: text.slice(0, 100),
        hasName,
        isHeadingElement: Boolean(tagLevel),
      });
    }

    // Elements that look like headings but are not marked up as headings. This
    // is a heuristic and is reported as low-confidence, never as a failure.
    const suspicious = [];
    for (const el of document.querySelectorAll('body *')) {
      if (suspicious.length >= 5) break;
      if (el.closest('h1, h2, h3, h4, h5, h6, [role="heading"], button, a, label, nav, svg')) continue;
      if (el.closest('table, figure, form, ul, ol, dl, aside, [role="list"], [role="table"]')) continue;
      // A heading sits at the top level of a section. Requiring that position is
      // what keeps large metric numbers and card labels out of this heuristic.
      const parent = el.parentElement;
      const parentTag = parent?.tagName.toLowerCase();
      if (!parentTag || !['main', 'section', 'article', 'header', 'footer', 'div'].includes(parentTag)) continue;
      if (parentTag === 'div' && !['main', 'section', 'article'].includes(parent.parentElement?.tagName.toLowerCase())) continue;
      const style = getComputedStyle(el);
      const size = Number.parseFloat(style.fontSize);
      const weight = Number.parseInt(style.fontWeight, 10) || 400;
      if (!(size >= 20) || weight < 600) continue;
      const ownText = Array.from(el.childNodes)
        .filter((node) => node.nodeType === 3)
        .map((node) => node.textContent.trim())
        .join(' ')
        .trim();
      if (ownText.length < 2 || ownText.length > 80) continue;
      suspicious.push({
        selector: describe(el),
        text: ownText.slice(0, 80),
        fontSize: Math.round(size * 10) / 10,
        fontWeight: weight,
      });
    }

    return { entries, suspicious, title: document.title };
  });
}

/**
 * Analyse collected headings. Pure, so every rule is testable.
 *
 * @param {Array<object>} entries headings in document order
 */
export function analyseHeadings(entries) {
  const violations = [];
  const advisories = [];

  for (const entry of entries) {
    const base = { selector: entry.selector, text: entry.text, level: entry.explicitLevel };

    if (!entry.hasName) {
      violations.push({
        ...base,
        reason: 'empty heading',
        observed: 'the heading element has no text, aria-label, or image with alt text',
        wcag: '1.3.1 Info and Relationships (A)',
        why: 'A screen-reader user navigating by heading lands on an element that announces nothing.',
        remediation: 'Remove the empty heading, or give it text that describes the section.',
        confidence: 'measured',
      });
      continue;
    }

    if (entry.role === 'heading' && !entry.isHeadingElement) {
      if (entry.ariaLevel === null || !Number.isFinite(entry.ariaLevel)) {
        violations.push({
          ...base,
          reason: 'role="heading" without aria-level',
          observed: `role="heading" on <${entry.tag}> with no aria-level`,
          wcag: '1.3.1 Info and Relationships (A)',
          why: 'The element is exposed as a heading but its level is unknown, so heading navigation is unreliable.',
          remediation: 'Add aria-level="1..6", or use a real <h1>–<h6> element.',
          confidence: 'measured',
        });
        continue;
      }
      if (entry.ariaLevel < 1) {
        violations.push({
          ...base,
          reason: 'invalid aria-level',
          observed: `aria-level="${entry.ariaLevel}"`,
          wcag: '1.3.1 Info and Relationships (A)',
          why: 'aria-level must be 1 or greater; zero or negative levels produce an unusable heading.',
          remediation: 'Use an aria-level between 1 and 6.',
          confidence: 'measured',
        });
        continue;
      }
    }
  }

  const usable = entries.filter((entry) => entry.hasName && Number.isFinite(entry.explicitLevel));
  const h1s = usable.filter((entry) => entry.explicitLevel === 1);

  if (usable.length > 0 && h1s.length === 0) {
    violations.push({
      selector: 'document',
      reason: 'no level-1 heading',
      observed: `the highest heading level on the page is h${Math.min(...usable.map((e) => e.explicitLevel))}`,
      wcag: '1.3.1 Info and Relationships (A) / 2.4.1 Bypass Blocks (A)',
      why: 'The page has no programmatic title, so heading navigation starts mid-outline and the document has no single primary topic.',
      remediation: 'Add one <h1> that names the page, then nest sections beneath it.',
      confidence: 'measured',
    });
  }

  if (h1s.length > 1) {
    advisories.push({
      selector: 'document',
      reason: 'multiple level-1 headings',
      measured: `${h1s.length} h1 elements`,
      wcag: '1.3.1 (recommendation)',
      note: 'Valid HTML, but it makes the page’s primary topic ambiguous. One h1 per page is the safer structure.',
    });
  }

  if (usable.length > 0) {
    const first = usable[0];
    if (first.explicitLevel > 1) {
      advisories.push({
        selector: first.selector,
        reason: 'document starts below level 1',
        measured: `first heading is h${first.explicitLevel}`,
        wcag: '1.3.1 (recommendation)',
        note: 'The outline begins inside a section that was never announced.',
      });
    }

    for (let i = 1; i < usable.length; i += 1) {
      const previous = usable[i - 1];
      const current = usable[i];
      if (current.explicitLevel > previous.explicitLevel + 1) {
        advisories.push({
          selector: current.selector,
          reason: 'skipped heading level',
          measured: `h${previous.explicitLevel} → h${current.explicitLevel}`,
          wcag: '1.3.1 (recommendation)',
          note: 'A skipped level is not automatically a WCAG failure, but it makes the outline harder to follow.',
        });
      }
    }
  }

  return { violations, advisories, h1Count: h1s.length, usable: usable.length };
}

export async function run({ page }) {
  const measurement = await measure(page);
  const outcome = analyseHeadings(measurement.entries);

  const evidence = {
    wcag: '1.3.1 Info and Relationships (A); heading order is a recommendation, not a failure',
    confidence: 'measured structure — automated order checks cannot judge whether the outline matches the visual design',
    headingCount: measurement.entries.length,
    h1Count: outcome.h1Count,
    headings: measurement.entries.slice(0, 30).map((entry) => ({
      level: entry.explicitLevel,
      selector: entry.selector,
      text: entry.text,
    })),
    violations: outcome.violations,
    advisories: outcome.advisories.slice(0, 15),
    looksLikeHeading: measurement.suspicious,
    limitation:
      'Evaluated on the page as loaded. Content revealed by scripted interactions is not re-checked.',
  };

  if (measurement.entries.length === 0) {
    return {
      ok: false,
      message: 'The page has no headings at all.',
      evidence,
      remediation: 'Give the page an <h1> and mark each section with the correct heading level.',
    };
  }

  const summary =
    `${measurement.entries.length} heading(s): ${outcome.h1Count} h1, ` +
    `${outcome.violations.length} defect(s), ${outcome.advisories.length} recommendation(s).` +
    (measurement.suspicious.length > 0
      ? ` ${measurement.suspicious.length} large/bold element(s) look like headings but are not marked up as such (low confidence).`
      : '');

  if (outcome.violations.length === 0) return { ok: true, message: summary, evidence };

  return {
    ok: false,
    message: summary,
    evidence,
    remediation:
      'Give the page one <h1>, remove empty headings, and give role="heading" a valid aria-level. ' +
      'Fix skipped levels where practical — that part is a recommendation, not a failure.',
  };
}
