/**
 * Decision rules for the Phase 34 accessibility checks.
 *
 * The in-page measurement is covered by the browser suites; these tests pin the
 * pure logic that decides between a failure, a recommendation and "cannot say".
 * That boundary is the whole point of the phase, so it is tested without a
 * browser and without fixtures.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { analyseHeadings } from '../../tools/lib/checks/headings.js';
import { analyseLandmarks } from '../../tools/lib/checks/landmarks.js';
import { analyseMetadata } from '../../tools/lib/checks/document-meta.js';
import { analyseSemantics } from '../../tools/lib/checks/keyboard-semantics.js';
import { evaluateSamples } from '../../tools/lib/checks/non-text-contrast.js';
import { summarise } from '../../tools/lib/checks/focus-visible.js';
import {
  compositeOver,
  contrastRatio,
  parseCssColor,
  roundRatio,
  toHex,
} from '../../tools/lib/color.js';

// ---------------------------------------------------------------------------
// Shared colour maths
// ---------------------------------------------------------------------------

test('colour parsing accepts the formats a computed style returns', () => {
  assert.deepEqual(parseCssColor('#ffffff'), { r: 255, g: 255, b: 255, a: 1 });
  assert.deepEqual(parseCssColor('rgb(118, 118, 118)'), { r: 118, g: 118, b: 118, a: 1 });
  assert.deepEqual(parseCssColor('rgba(0, 0, 0, 0.5)'), { r: 0, g: 0, b: 0, a: 0.5 });
  assert.equal(parseCssColor('transparent').a, 0);
  assert.equal(parseCssColor('not-a-colour'), null);
});

test('contrast ratios match the WCAG reference values', () => {
  const white = parseCssColor('#ffffff');
  const black = parseCssColor('#000000');
  assert.equal(roundRatio(contrastRatio(white, black)), 21);
  assert.equal(roundRatio(contrastRatio(parseCssColor('#767676'), white)), 4.54);
  assert.equal(roundRatio(contrastRatio(parseCssColor('#e1e5eb'), white)), 1.26);
});

test('translucent colours are composited before measuring', () => {
  const half = compositeOver(parseCssColor('rgba(0, 0, 0, 0.5)'), parseCssColor('#ffffff'));
  assert.deepEqual(toHex(half), '#808080');
});

// ---------------------------------------------------------------------------
// Headings
// ---------------------------------------------------------------------------

const heading = (level, over = {}) => ({
  selector: `h${level}`,
  tag: `h${level}`,
  text: `Heading ${level}`,
  hasName: true,
  role: 'heading',
  isHeadingElement: true,
  ariaLevel: null,
  explicitLevel: level,
  ...over,
});

test('a nested outline has no defects and no recommendations', () => {
  const result = analyseHeadings([heading(1), heading(2), heading(3)]);

  assert.deepEqual(result.violations, []);
  assert.deepEqual(result.advisories, []);
  assert.equal(result.h1Count, 1);
});

test('a skipped level is advice, never a defect', () => {
  const result = analyseHeadings([heading(1), heading(2), heading(4)]);

  assert.equal(result.violations.length, 0);
  assert.equal(result.advisories[0].reason, 'skipped heading level');
  assert.equal(result.advisories[0].measured, 'h2 → h4');
});

test('a page without h1 is a defect, with an advisory about starting mid-outline', () => {
  const result = analyseHeadings([heading(2), heading(3)]);

  assert.deepEqual(
    result.violations.map((entry) => entry.reason),
    ['no level-1 heading'],
  );
  assert.deepEqual(
    result.advisories.map((entry) => entry.reason),
    ['document starts below level 1'],
  );
});

test('several h1 elements are a recommendation', () => {
  const result = analyseHeadings([heading(1), heading(2), heading(1)]);

  assert.equal(result.violations.length, 0);
  assert.equal(result.h1Count, 2);
  assert.equal(result.advisories[0].reason, 'multiple level-1 headings');
});

test('an empty heading is a defect even when the outline is otherwise valid', () => {
  const result = analyseHeadings([heading(1), heading(2, { hasName: false })]);

  assert.equal(result.violations[0].reason, 'empty heading');
});

test('role="heading" needs a usable aria-level', () => {
  const noLevel = analyseHeadings([
    heading(1),
    heading(2, { tag: 'div', role: 'heading', isHeadingElement: false, explicitLevel: Number.NaN }),
  ]);
  assert.equal(noLevel.violations[0].reason, 'role="heading" without aria-level');

  const zero = analyseHeadings([
    heading(1),
    heading(2, {
      tag: 'div',
      role: 'heading',
      isHeadingElement: false,
      ariaLevel: 0,
      explicitLevel: 0,
    }),
  ]);
  assert.equal(zero.violations[0].reason, 'invalid aria-level');
});

// ---------------------------------------------------------------------------
// Landmarks
// ---------------------------------------------------------------------------

const landmark = (role, over = {}) => ({
  selector: `[data-role=${role}]`,
  role,
  name: '',
  explicitRole: false,
  insideSectioning: null,
  nestedIn: null,
  ...over,
});

test('a complete landmark structure has no findings', () => {
  const result = analyseLandmarks([
    landmark('banner'),
    landmark('navigation', { name: 'Primary' }),
    landmark('main'),
    landmark('contentinfo'),
  ]);

  assert.deepEqual(result.violations, []);
  assert.deepEqual(result.advisories, []);
});

test('missing and duplicated main landmarks are distinct defects', () => {
  assert.equal(
    analyseLandmarks([landmark('navigation', { name: 'Primary' })]).violations[0].reason,
    'no main landmark',
  );
  assert.equal(
    analyseLandmarks([landmark('main'), landmark('main')]).violations[0].reason,
    'multiple main landmarks',
  );
});

test('repeated landmarks must be named, and distinct names are accepted', () => {
  const unnamed = analyseLandmarks([
    landmark('main'),
    landmark('navigation'),
    landmark('navigation'),
  ]);
  assert.equal(unnamed.violations[0].reason, '2 navigation landmarks, 2 unnamed');

  const named = analyseLandmarks([
    landmark('main'),
    landmark('navigation', { name: 'Sections' }),
    landmark('navigation', { name: 'Pagination' }),
  ]);
  assert.deepEqual(named.violations, []);
});

test('duplicate landmark names are reported', () => {
  const result = analyseLandmarks([
    landmark('main'),
    landmark('navigation', { name: 'Sections' }),
    landmark('navigation', { name: 'Sections' }),
  ]);

  assert.match(result.violations[0].observed, /also used by/);
});

test('an explicit banner inside sectioning content is reported', () => {
  const result = analyseLandmarks([
    landmark('main'),
    landmark('banner', { explicitRole: true, insideSectioning: 'main', nestedIn: 'main' }),
  ]);

  assert.equal(result.violations[0].reason, 'banner role nested inside main');
});

// ---------------------------------------------------------------------------
// Document metadata
// ---------------------------------------------------------------------------

const meta = (over = {}) => ({
  title: 'Northwind — Revenue overview',
  rawTitleElement: true,
  lang: 'en',
  langAttributeExists: true,
  characterSet: 'UTF-8',
  charsetDeclared: true,
  viewportDeclared: true,
  h1: 'Revenue overview',
  ...over,
});

test('complete metadata has no findings', () => {
  const result = analyseMetadata(meta());

  assert.deepEqual(result.violations, []);
  assert.deepEqual(result.advisories, []);
});

test('a missing title element is a defect and an empty title is a different one', () => {
  assert.equal(
    analyseMetadata(meta({ rawTitleElement: false, title: '' })).violations[0].reason,
    'missing <title>',
  );
  assert.equal(analyseMetadata(meta({ title: '   ' })).violations[0].reason, 'empty <title>');
});

test('a placeholder title is advice, not a defect', () => {
  const result = analyseMetadata(meta({ title: 'App' }));

  assert.equal(result.violations.length, 0);
  assert.equal(result.advisories[0].reason, 'title looks like a placeholder');
});

test('language absence is a defect; an implausible tag is advice', () => {
  const missing = analyseMetadata(meta({ langAttributeExists: false, lang: '' }));
  assert.equal(missing.violations[0].reason, 'missing document language');
  assert.equal(missing.violations[0].wcag, '3.1.1 Language of Page (A)');

  const odd = analyseMetadata(meta({ lang: 'english' }));
  assert.equal(odd.violations.length, 0);
  assert.equal(odd.advisories[0].reason, 'lang is not a plausible BCP-47 tag');
});

test('charset and viewport absence are hygiene advice only', () => {
  const result = analyseMetadata(meta({ charsetDeclared: false, viewportDeclared: false }));

  assert.equal(result.violations.length, 0);
  assert.equal(result.advisories.length, 2);
});

// ---------------------------------------------------------------------------
// Keyboard and interactive semantics
// ---------------------------------------------------------------------------

const semantics = (over = {}) => ({
  interactiveCount: 3,
  invalidRoles: [],
  notFocusable: [],
  clickOnly: [],
  hiddenFocusable: [],
  labelInName: [],
  conflictingNames: [],
  ...over,
});

test('clean semantics produce no findings', () => {
  const result = analyseSemantics(semantics());

  assert.deepEqual(result.violations, []);
  assert.deepEqual(result.advisories, []);
});

test('each measured defect becomes its own violation with an AC reference', () => {
  const cases = [
    ['invalidRoles', 'invalid ARIA role'],
    ['notFocusable', 'role-based control is not keyboard reachable'],
    ['clickOnly', 'click handler on a non-interactive element'],
    ['hiddenFocusable', 'focusable element hidden from assistive technology'],
    ['labelInName', 'visible label is not part of the accessible name'],
  ];

  for (const [field, reason] of cases) {
    const result = analyseSemantics(semantics({ [field]: [{ selector: 'div#x', observed: 'x' }] }));
    assert.equal(result.violations.length, 1, `${field} produced ${result.violations.length}`);
    assert.equal(result.violations[0].reason, reason);
    assert.match(result.violations[0].wcag, /\(A\)/);
  }
});

test('click-only detection states its own limitation', () => {
  const result = analyseSemantics(
    semantics({ clickOnly: [{ selector: 'span#x', observed: 'onclick attribute' }] }),
  );

  assert.match(result.violations[0].confidence, /inline handlers only/);
});

test('conflicting accessible names are advice, not a defect', () => {
  const result = analyseSemantics(
    semantics({ conflictingNames: [{ selector: 'button#x', observed: 'both' }] }),
  );

  assert.equal(result.violations.length, 0);
  assert.equal(result.advisories[0].reason, 'aria-label and aria-labelledby both present');
});

// ---------------------------------------------------------------------------
// Non-text contrast categories
// ---------------------------------------------------------------------------

const control = (over = {}) => ({
  selector: 'input#name',
  kind: 'control',
  text: '',
  tag: 'input',
  disabled: false,
  parentHasImage: false,
  parentTranslucent: false,
  parentLayers: ['rgb(255, 255, 255)'],
  backgroundColor: 'rgb(255, 255, 255)',
  border: { color: 'rgb(118, 118, 118)', width: '1px', style: 'solid' },
  ...over,
});

const evaluate = (...controls) => evaluateSamples({ controls });

test('a 4.54:1 boundary passes and a 1.28:1 boundary fails', () => {
  assert.equal(evaluate(control()).counts.pass, 1);

  const failed = evaluate(control({ border: { color: 'rgb(225, 229, 235)', width: '1px' } }));
  assert.equal(failed.counts.fail, 1);
  assert.equal(failed.failures[0].measurement.ratio, 1.26);
});

test('either the boundary or the fill may carry the contrast', () => {
  const byFill = evaluate(
    control({
      border: { color: 'rgb(225, 229, 235)', width: '1px' },
      backgroundColor: 'rgb(29, 78, 216)',
    }),
  );

  assert.equal(byFill.counts.fail, 0);
  assert.equal(byFill.failures.length, 0);
  assert.ok(byFill.total === 1);
});

test('a gradient background and a translucent ancestor need manual review', () => {
  const gradient = evaluate(control({ parentHasImage: true }));
  assert.equal(gradient.counts.manual, 1);
  assert.equal(gradient.counts.fail, 0);

  const translucent = evaluate(control({ parentTranslucent: true }));
  assert.equal(translucent.counts.manual, 1);
  assert.equal(translucent.counts.fail, 0);
});

test('inactive and text-only controls are not applicable', () => {
  const result = evaluate(
    control({ disabled: true }),
    control({
      tag: 'button',
      border: null,
      backgroundColor: 'rgba(0, 0, 0, 0)',
    }),
  );

  assert.equal(result.counts.notApplicable, 2);
  assert.equal(result.counts.fail, 0);
});

test('a form field with neither border nor fill is reported as a defect', () => {
  const result = evaluate(control({ border: null, backgroundColor: 'rgba(0, 0, 0, 0)' }));

  assert.equal(result.counts.fail, 1);
  assert.match(result.failures[0].reason, /no visible border or fill/);
});

test('repeated identical findings are collapsed with a count', () => {
  const failing = { border: { color: 'rgb(225, 229, 235)', width: '1px' } };
  const result = evaluate(control(failing), control(failing), control(failing));

  assert.equal(result.counts.fail, 3, 'the raw count is preserved');
  assert.equal(result.failures.length, 1);
  assert.equal(result.failures[0].occurrences, 3);
});

// ---------------------------------------------------------------------------
// Focus visibility decisions
// ---------------------------------------------------------------------------

const focusRecord = (over = {}) => {
  const paint = {
    backgroundColor: 'rgb(255, 255, 255)',
    color: 'rgb(0, 0, 0)',
    borderTopColor: 'rgb(118, 118, 118)',
    borderTopWidth: '1px',
    boxShadow: 'none',
  };
  return {
    selector: 'button',
    text: 'Save',
    outline: { visible: true, width: 3, offset: 2, color: 'rgb(180, 83, 9)' },
    shadow: { visible: false, value: 'none' },
    paint,
    baseline: { ...paint },
    ownBackground: 'rgb(255, 255, 255)',
    parentLayers: ['rgb(255, 255, 255)'],
    obscured: { value: false, by: null, points: 5, covered: 0 },
    clipped: { value: false, by: null },
    ...over,
  };
};

test('the four indicator mechanisms are counted', () => {
  const result = summarise({
    records: [
      focusRecord(),
      focusRecord({ outline: { visible: false, width: 0, offset: 0, color: 'rgb(0, 0, 0)' }, shadow: { visible: true, value: 'ring' } }),
      focusRecord({
        outline: { visible: false, width: 0, offset: 0, color: 'rgb(0, 0, 0)' },
        baseline: { ...focusRecord().paint, backgroundColor: 'rgb(29, 78, 216)' },
      }),
      focusRecord({ outline: { visible: false, width: 0, offset: 0, color: 'rgb(0, 0, 0)' } }),
    ],
  });

  assert.deepEqual(result.evidence.mechanisms, { outline: 1, 'box-shadow': 1, paint: 1, none: 1 });
});

test('an unchanged focused element fails 2.4.7', () => {
  const result = summarise({
    records: [focusRecord({ outline: { visible: false, width: 0, offset: 0, color: 'rgb(0, 0, 0)' } })],
  });

  assert.equal(result.ok, false);
  assert.equal(result.evidence.violations[0].reason, 'no visible focus indicator');
  assert.equal(result.evidence.violations[0].wcag, '2.4.7 Focus Visible (AA)');
});

test('obscured and clipped indicators fail 2.4.11, not 2.4.7', () => {
  const obscured = summarise({
    records: [focusRecord({ obscured: { value: true, by: 'div.overlay', points: 5, covered: 5 } })],
  });
  assert.equal(obscured.evidence.violations[0].reason, 'focus indicator obscured');
  assert.equal(obscured.evidence.violations[0].wcag, '2.4.11 Focus Not Obscured (Minimum) (AA)');

  const clipped = summarise({
    records: [focusRecord({ clipped: { value: true, by: 'div.clip' } })],
  });
  assert.equal(clipped.evidence.violations[0].reason, 'focus indicator clipped');
});

test('thin and low-contrast indicators are advisories, never failures', () => {
  const thin = summarise({
    records: [focusRecord({ outline: { visible: true, width: 1, offset: 0, color: 'rgb(180, 83, 9)' } })],
  });
  assert.equal(thin.ok, true);
  assert.equal(thin.evidence.advisories[0].reason, 'thin focus outline');

  const faint = summarise({
    records: [focusRecord({ outline: { visible: true, width: 3, offset: 2, color: 'rgb(254, 254, 254)' } })],
  });
  assert.equal(faint.ok, true);
  assert.equal(faint.evidence.advisories[0].reason, 'low-contrast focus indicator');
});

test('no reachable tab stops is a skip, never a pass', () => {
  const result = summarise({ records: [], tabStops: 0 });

  assert.equal(result.ok, undefined);
  assert.match(result.skip, /No keyboard-focusable elements/);
});
