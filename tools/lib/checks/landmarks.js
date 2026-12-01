export const id = 'landmarks';
export const title = 'Landmark structure';

/**
 * Landmarks let assistive-technology users jump between regions instead of
 * reading from the top. The rules enforced here are the ones with a real
 * user impact:
 *
 *   - exactly one `main`, not nested in another landmark;
 *   - repeated landmarks of the same role carry distinct accessible names;
 *   - `role="banner"`/`role="contentinfo"` are not nested where they stop being
 *     exposed as landmarks.
 *
 * Deliberately not flagged: `<header>` inside `<main>`, which is correct usage
 * (a section header, not a page banner), and pages that use ARIA landmarks
 * instead of native elements. Both are valid; the check reads the resulting
 * role, not the tag name.
 */

const IMPLICIT = new Map([
  ['main', 'main'],
  ['nav', 'navigation'],
  ['aside', 'complementary'],
  ['header', 'banner'],
  ['footer', 'contentinfo'],
]);

const LANDMARK_ROLES = new Set([
  'main',
  'navigation',
  'banner',
  'contentinfo',
  'complementary',
  'region',
  'search',
  'form',
]);

async function measure(page) {
  return page.evaluate(
    ({ implicitEntries, landmarkRoles }) => {
      const implicit = new Map(implicitEntries);
      const landmarks = new Set(landmarkRoles);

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

      const nameOf = (el) => {
        const labelledBy = (el.getAttribute('aria-labelledby') ?? '').trim();
        if (labelledBy) {
          const text = labelledBy
            .split(/\s+/)
            .map((id) => document.getElementById(id)?.textContent ?? '')
            .join(' ')
            .replace(/\s+/g, ' ')
            .trim();
          if (text) return text;
        }
        const label = (el.getAttribute('aria-label') ?? '').trim();
        if (label) return label;
        return '';
      };

      const SECTIONING = new Set(['main', 'section', 'article', 'aside', 'nav']);
      const insideSectioning = (el) => {
        let node = el.parentElement;
        while (node && node.nodeType === 1) {
          const tag = node.tagName.toLowerCase();
          if (SECTIONING.has(tag)) return tag;
          if (node.getAttribute('role') === 'main') return 'main';
          node = node.parentElement;
        }
        return null;
      };

      const entries = [];
      for (const el of document.querySelectorAll(
        'main, nav, aside, header, footer, form, section, [role]',
      )) {
        const style = getComputedStyle(el);
        if (style.display === 'none' || style.visibility !== 'visible') continue;
        if (el.getClientRects().length === 0) continue;

        const explicit = (el.getAttribute('role') ?? '').trim().split(/\s+/)[0] ?? '';
        const tag = el.tagName.toLowerCase();
        let role;
        if (explicit) {
          // `role="presentation"`/`"none"` removes the element from the tree.
          if (!landmarks.has(explicit)) continue;
          role = explicit;
        } else {
          role = implicit.get(tag);
          if (!role) {
            // form/section only become landmarks when they are named.
            if (tag === 'form' && nameOf(el) !== '') role = 'form';
            else if (tag === 'section' && nameOf(el) !== '') role = 'region';
            else continue;
          }
          // A header/footer inside sectioning content is not a page banner.
          if ((tag === 'header' || tag === 'footer') && insideSectioning(el)) continue;
        }

        entries.push({
          selector: describe(el),
          tag,
          explicitRole: explicit || null,
          role,
          name: nameOf(el),
          insideMain: insideSectioning(el) === 'main',
          insideSectioning: insideSectioning(el),
          nestedIn: el.parentElement ? describe(el.parentElement) : null,
        });
      }

      return { entries };
    },
    { implicitEntries: [...IMPLICIT], landmarkRoles: [...LANDMARK_ROLES] },
  );
}

/**
 * Analyse collected landmarks. Pure and exported for unit tests.
 *
 * @param {Array<object>} entries
 */
export function analyseLandmarks(entries) {
  const violations = [];
  const advisories = [];

  const byRole = (role) => entries.filter((entry) => entry.role === role);

  const mains = byRole('main');
  if (mains.length === 0) {
    violations.push({
      selector: 'document',
      reason: 'no main landmark',
      observed: 'no <main> element and no role="main"',
      wcag: '1.3.1 Info and Relationships (A) / 2.4.1 Bypass Blocks (A)',
      why: 'A screen-reader user has no one-step way to reach the page content, and every page starts with the navigation.',
      remediation: 'Wrap the primary content in a single <main> (or role="main").',
      confidence: 'measured',
    });
  } else if (mains.length > 1) {
    violations.push({
      selector: 'document',
      reason: 'multiple main landmarks',
      observed: `${mains.length} main landmarks: ${mains.map((m) => m.selector).join(', ')}`,
      wcag: '1.3.1 Info and Relationships (A)',
      why: '“Skip to main content” becomes ambiguous and AT lists several primary regions.',
      remediation: 'Keep exactly one <main>; convert the others to <section> or a named region.',
      confidence: 'measured',
    });
  }

  for (const main of mains) {
    if (main.insideSectioning === 'main') {
      violations.push({
        selector: main.selector,
        reason: 'main landmark nested inside another main',
        observed: `nested inside ${main.nestedIn}`,
        wcag: '1.3.1 Info and Relationships (A)',
        why: 'A nested main is not exposed as a separate landmark and produces an invalid document outline.',
        remediation: 'Flatten the structure so only the page-level <main> exists.',
        confidence: 'measured',
      });
    } else if (main.insideSectioning) {
      advisories.push({
        selector: main.selector,
        reason: 'main landmark nested inside a sectioning element',
        measured: `inside <${main.insideSectioning}>`,
        wcag: '1.3.1 (recommendation)',
        note: 'Valid in HTML, but the main landmark should be a direct child of the body-level structure.',
      });
    }
  }

  // Repeated landmarks must be distinguishable. This is the rule that actually
  // breaks navigation: three navs all called "Navigation" are one nav to a user.
  for (const role of ['navigation', 'complementary', 'region', 'form', 'search']) {
    const group = byRole(role);
    if (group.length <= 1) continue;

    const unnamed = group.filter((entry) => entry.name === '');
    if (unnamed.length > 0) {
      violations.push({
        selector: unnamed[0].selector,
        reason: `${group.length} ${role} landmarks, ${unnamed.length} unnamed`,
        observed: group.map((entry) => `${entry.selector}${entry.name ? ` (“${entry.name}”)` : ' (no name)'}`).join(', '),
        wcag: '1.3.1 Info and Relationships (A) / 2.4.6 Headings and Labels (AA)',
        why: 'When several landmarks share a role, their accessible names are the only way to choose between them.',
        remediation:
          role === 'navigation'
            ? 'Give each <nav> a distinct aria-label, for example “Primary” and “Breadcrumb”.'
            : `Give each ${role} landmark a distinct aria-label describing its content.`,
        confidence: 'measured',
      });
      continue;
    }

    const seen = new Map();
    for (const entry of group) {
      const key = entry.name.trim().toLowerCase();
      if (seen.has(key)) {
        violations.push({
          selector: entry.selector,
          reason: `duplicate ${role} landmark name`,
          observed: `“${entry.name}” is also used by ${seen.get(key)}`,
          wcag: '1.3.1 Info and Relationships (A)',
          why: 'Two landmarks with the same name are indistinguishable in a landmark list.',
          remediation: 'Rename one of them so each name describes that region specifically.',
          confidence: 'measured',
        });
      } else {
        seen.set(key, entry.selector);
      }
    }
  }

  // An explicit banner/contentinfo inside sectioning content is not exposed as
  // a landmark at all, so the author's intent silently does not happen.
  for (const entry of entries) {
    if (!['banner', 'contentinfo'].includes(entry.role)) continue;
    if (!entry.explicitRole) continue;
    if (!entry.insideSectioning) continue;
    violations.push({
      selector: entry.selector,
      reason: `${entry.role} role nested inside ${entry.insideSectioning}`,
      observed: `explicit role="${entry.role}" inside <${entry.insideSectioning}>`,
      wcag: '1.3.1 Info and Relationships (A)',
      why: 'A banner or contentinfo nested in sectioning content is not exposed as that landmark.',
      remediation: 'Move the element to the top level of the page, or remove the explicit role.',
      confidence: 'measured',
    });
  }

  return { violations, advisories };
}

export async function run({ page }) {
  const measurement = await measure(page);
  const outcome = analyseLandmarks(measurement.entries);

  const counts = {};
  for (const entry of measurement.entries) {
    counts[entry.role] = (counts[entry.role] ?? 0) + 1;
  }

  const evidence = {
    wcag: '1.3.1 Info and Relationships (A); 2.4.1 Bypass Blocks (A)',
    confidence: 'measured structure — whether the regions are the *right* regions is a design judgement',
    counts,
    landmarks: measurement.entries.slice(0, 30),
    totalViolations: outcome.violations.length,
    violations: outcome.violations.slice(0, 15),
    advisories: outcome.advisories.slice(0, 10),
  };

  if (measurement.entries.length === 0) {
    return {
      ok: false,
      message: 'The page exposes no landmarks at all.',
      evidence,
      remediation: 'Add <header>, <nav>, <main> and <footer> (or equivalent ARIA roles).',
    };
  }

  const summary =
    `${measurement.entries.length} landmark(s): ` +
    `${Object.entries(counts).map(([role, count]) => `${count} ${role}`).join(', ')}; ` +
    `${outcome.violations.length} defect(s), ${outcome.advisories.length} advisory/advisories.`;

  if (outcome.violations.length === 0) return { ok: true, message: summary, evidence };

  return {
    ok: false,
    message: summary,
    evidence,
    remediation:
      'Provide exactly one main landmark and give repeated landmarks distinct accessible names. ' +
      'Keep banner and contentinfo at the page level.',
  };
}
