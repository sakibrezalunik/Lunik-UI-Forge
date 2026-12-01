export const id = 'keyboardSemantics';
export const title = 'Keyboard operation and interactive semantics';

/**
 * Interactive semantics that the other checks do not cover.
 *
 * Scope is deliberately narrow to avoid duplicating existing coverage:
 *   - accessible names are `a11yNames`' job;
 *   - link destinations and placeholder hrefs are `links`' job;
 *   - label association is `labels`' job;
 *   - focus visibility is `focusVisible`' job.
 *
 * What remains here:
 *   - invalid ARIA role values (the role is ignored, so the control silently
 *     becomes a plain div);
 *   - role-based controls that are not keyboard reachable;
 *   - a click handler on an element with no interactive semantics;
 *   - focusable content hidden from assistive technology (`aria-hidden`);
 *   - WCAG 2.5.3 Label in Name mismatches between visible text and the
 *     accessible name.
 *
 * Known limit, stated rather than guessed: an event listener attached with
 * `addEventListener` is invisible to the DOM, so only inline `onclick` can be
 * detected. Controls that are reachable but not operable need a manual pass.
 */

/** ARIA 1.2 roles. A value outside this set is ignored by user agents. */
const VALID_ROLES = new Set([
  'alert', 'alertdialog', 'application', 'article', 'banner', 'blockquote', 'button', 'caption',
  'cell', 'checkbox', 'code', 'columnheader', 'combobox', 'complementary', 'contentinfo',
  'definition', 'deletion', 'dialog', 'directory', 'document', 'emphasis', 'feed', 'figure',
  'form', 'generic', 'grid', 'gridcell', 'group', 'heading', 'img', 'image', 'insertion', 'link',
  'list', 'listbox', 'listitem', 'log', 'main', 'mark', 'marquee', 'math', 'menu', 'menubar',
  'menuitem', 'menuitemcheckbox', 'menuitemradio', 'meter', 'navigation', 'none', 'note',
  'option', 'paragraph', 'presentation', 'progressbar', 'radio', 'radiogroup', 'region', 'row',
  'rowgroup', 'rowheader', 'scrollbar', 'search', 'searchbox', 'section', 'separator', 'slider',
  'spinbutton', 'status', 'strong', 'subscript', 'superscript', 'switch', 'tab', 'table',
  'tablist', 'tabpanel', 'term', 'textbox', 'time', 'timer', 'toolbar', 'tooltip', 'tree',
  'treegrid', 'treeitem',
]);

const INTERACTIVE_ROLES = new Set([
  'button', 'link', 'checkbox', 'radio', 'switch', 'tab', 'menuitem', 'menuitemcheckbox',
  'menuitemradio', 'option', 'slider', 'spinbutton', 'combobox', 'textbox', 'searchbox',
]);

const NATIVE_INTERACTIVE = new Set(['a', 'button', 'input', 'select', 'textarea', 'summary']);

async function measure(page) {
  return page.evaluate(
    ({ validRoles, interactiveRoles, nativeInteractive }) => {
      const valid = new Set(validRoles);
      const interactive = new Set(interactiveRoles);
      const native = new Set(nativeInteractive);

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

      const focusable = (el) => {
        if (el.tabIndex >= 0) return true;
        if (el.matches('a[href], button, input, select, textarea, summary')) return true;
        return el.isContentEditable === true;
      };

      const accessibleName = (el) => {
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
        const value = el.getAttribute('value');
        if (native.has(el.tagName.toLowerCase()) && value) return value.trim();
        return (el.innerText ?? '').replace(/\s+/g, ' ').trim();
      };

      const invalidRoles = [];
      const notFocusable = [];
      const clickOnly = [];
      const hiddenFocusable = [];
      const conflictingNames = [];
      const labelInName = [];
      let interactiveCount = 0;

      for (const el of document.querySelectorAll('[role], [onclick], button, a[href], input, select, textarea, summary, [tabindex]')) {
        if (!visible(el)) continue;
        const tag = el.tagName.toLowerCase();
        const roleAttribute = (el.getAttribute('role') ?? '').trim();
        const firstRole = roleAttribute ? roleAttribute.split(/\s+/)[0] : '';

        if (firstRole && !valid.has(firstRole)) {
          invalidRoles.push({
            selector: describe(el),
            observed: `role="${roleAttribute}"`,
            tag,
          });
        }

        const isInteractiveRole = interactive.has(firstRole);
        if (isInteractiveRole || native.has(tag)) interactiveCount += 1;

        if (isInteractiveRole && !native.has(tag) && !focusable(el)) {
          notFocusable.push({
            selector: describe(el),
            observed: `role="${firstRole}" on <${tag}> with no tabindex`,
            tag,
            role: firstRole,
          });
        }

        // A click handler with no semantics at all is unreachable and unannounced.
        const inlineClick = el.hasAttribute('onclick');
        if (inlineClick && !isInteractiveRole && !native.has(tag) && el.tabIndex < 0) {
          clickOnly.push({
            selector: describe(el),
            observed: `<${tag}> with an onclick attribute, no role and no tabindex`,
            tag,
          });
        }

        if (el.getAttribute('aria-hidden') === 'true' && focusable(el)) {
          hiddenFocusable.push({
            selector: describe(el),
            observed: `aria-hidden="true" on a focusable <${tag}>`,
            tag,
          });
        }

        const ariaLabel = (el.getAttribute('aria-label') ?? '').trim();
        const ariaLabelledBy = (el.getAttribute('aria-labelledby') ?? '').trim();
        if (ariaLabel && ariaLabelledBy) {
          conflictingNames.push({
            selector: describe(el),
            observed: `aria-label="${ariaLabel}" and aria-labelledby="${ariaLabelledBy}" are both present`,
            tag,
          });
        }

        // WCAG 2.5.3: the accessible name must contain the visible label text.
        if (ariaLabel && (native.has(tag) || isInteractiveRole)) {
          const visibleText = (el.innerText ?? '').replace(/\s+/g, ' ').trim();
          // Only words can be spoken. An icon button whose visible content is
          // "×" or "→" is not a Label-in-Name problem, even when its
          // accessible name is "Close" or "Next".
          if (visibleText.length > 0 && /[\p{L}\p{N}]/u.test(visibleText)) {
            const name = accessibleName(el).toLowerCase();
            const label = visibleText.toLowerCase();
            if (!name.includes(label)) {
              labelInName.push({
                selector: describe(el),
                observed: `visible text “${visibleText.slice(0, 40)}” is not part of the accessible name “${ariaLabel.slice(0, 60)}”`,
                tag,
              });
            }
          }
        }
      }

      return {
        invalidRoles,
        notFocusable,
        clickOnly,
        hiddenFocusable,
        conflictingNames,
        labelInName,
        interactiveCount,
      };
    },
    {
      validRoles: [...VALID_ROLES],
      interactiveRoles: [...INTERACTIVE_ROLES],
      nativeInteractive: [...NATIVE_INTERACTIVE],
    },
  );
}

/**
 * Turn measurements into findings. Pure and exported for unit tests.
 */
export function analyseSemantics(measurement) {
  const violations = [];
  const advisories = [];

  for (const entry of measurement.invalidRoles ?? []) {
    violations.push({
      selector: entry.selector,
      reason: 'invalid ARIA role',
      observed: entry.observed,
      wcag: '4.1.2 Name, Role, Value (A)',
      why: 'An unknown role is ignored: the element is exposed as a plain container, so the control disappears for AT.',
      remediation: 'Use a role from the ARIA specification, or use the native element that already carries it.',
      confidence: 'measured',
    });
  }

  for (const entry of measurement.notFocusable ?? []) {
    violations.push({
      selector: entry.selector,
      reason: 'role-based control is not keyboard reachable',
      observed: entry.observed,
      wcag: '2.1.1 Keyboard (A) / 4.1.2 Name, Role, Value (A)',
      why: 'The control advertises a role but cannot receive focus, so keyboard users cannot reach it.',
      remediation: 'Add tabindex="0", or replace it with a <button>. Give it a visible focus style too.',
      confidence: 'measured',
    });
  }

  for (const entry of measurement.clickOnly ?? []) {
    violations.push({
      selector: entry.selector,
      reason: 'click handler on a non-interactive element',
      observed: entry.observed,
      wcag: '2.1.1 Keyboard (A) / 4.1.2 Name, Role, Value (A)',
      why: 'A clickable element without a role is not announced as a control and cannot be activated from the keyboard.',
      remediation: 'Use a <button>, or add role, tabindex="0" and Enter/Space key handling.',
      confidence: 'measured — inline handlers only; addEventListener cannot be detected',
    });
  }

  for (const entry of measurement.hiddenFocusable ?? []) {
    violations.push({
      selector: entry.selector,
      reason: 'focusable element hidden from assistive technology',
      observed: entry.observed,
      wcag: '1.3.1 Info and Relationships (A) / 4.1.2 Name, Role, Value (A)',
      why: 'The control can receive keyboard focus but is removed from the accessibility tree, so focus appears to vanish.',
      remediation: 'Remove aria-hidden from focusable content, or make it non-focusable while it is hidden.',
      confidence: 'measured',
    });
  }

  for (const entry of measurement.labelInName ?? []) {
    violations.push({
      selector: entry.selector,
      reason: 'visible label is not part of the accessible name',
      observed: entry.observed,
      wcag: '2.5.3 Label in Name (A)',
      why: 'Speech-input users say what they see. If the accessible name does not contain the visible text, the command does not match.',
      remediation: 'Start the accessible name with the visible label text, for example aria-label="Close dialog" on a control labelled “Close”.',
      confidence: 'measured',
    });
  }

  for (const entry of measurement.conflictingNames ?? []) {
    advisories.push({
      selector: entry.selector,
      reason: 'aria-label and aria-labelledby both present',
      measured: 'aria-labelledby wins; the aria-label is silently ignored',
      wcag: '4.1.2 (recommendation)',
      note: 'Keep one source of truth so the name a developer reads is the name AT announces.',
    });
  }

  return { violations, advisories };
}

export async function run({ page }) {
  const measurement = await measure(page);
  const outcome = analyseSemantics(measurement);

  const evidence = {
    wcag:
      '2.1.1 Keyboard (A); 2.5.3 Label in Name (A); 4.1.2 Name, Role, Value (A). ' +
      'Accessible names are covered by a11yNames, link targets by links, labels by labels, and focus visibility by focusVisible.',
    confidence:
      'measured for DOM-visible handlers — programmatic event listeners and custom widget key handling need manual review',
    interactiveCount: measurement.interactiveCount,
    counts: {
      invalidRoles: measurement.invalidRoles.length,
      notFocusable: measurement.notFocusable.length,
      clickOnly: measurement.clickOnly.length,
      hiddenFocusable: measurement.hiddenFocusable.length,
      labelInName: measurement.labelInName.length,
      conflictingNames: measurement.conflictingNames.length,
    },
    violations: outcome.violations.slice(0, 20),
    advisories: outcome.advisories.slice(0, 10),
    manualReview: [
      'Controls that are keyboard reachable but not operable (custom key handling).',
      'Click handlers attached with addEventListener rather than an inline attribute.',
    ],
  };

  if (outcome.violations.length === 0) {
    return {
      ok: true,
      message:
        `${measurement.interactiveCount} interactive element(s): no invalid roles, unreachable controls, ` +
        `hidden focusable content or label-in-name mismatches; ${outcome.advisories.length} advisory/advisories.`,
      evidence,
    };
  }

  return {
    ok: false,
    message:
      `${outcome.violations.length} semantic defect(s) across ${measurement.interactiveCount} interactive element(s); ` +
      `${outcome.advisories.length} advisory/advisories.`,
    evidence,
    remediation:
      'Prefer native elements. When a custom widget is unavoidable, give it a valid role, a tabindex, ' +
      'Enter/Space handling and a name that contains the visible label.',
  };
}
