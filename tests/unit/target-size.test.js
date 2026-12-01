/**
 * The target-size check must not be a browser-only black box: every rule that
 * decides pass/fail is a pure function here, so the exceptions can be tested
 * exactly, including the boundary cases a rendered fixture cannot express.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { defaultConfig, validateConfig } from '../../tools/lib/config.js';
import {
  centerOf,
  circleIntersectsRect,
  circlesIntersect,
  classifyTargets,
  measureOptionsFrom,
  rectsIntersect,
} from '../../tools/lib/checks/target-size.js';

const rect = (left, top, width, height) => ({
  left,
  top,
  right: left + width,
  bottom: top + height,
  width,
  height,
});

const target = (index, box, extra = {}) => ({
  index,
  selector: `target-${index}`,
  tag: 'button',
  text: '',
  rect: box,
  inlineInText: false,
  role: null,
  ...extra,
});

const measurement = (targets, contains = []) => ({
  viewport: { width: 800, height: 600 },
  candidates: targets,
  contains,
  skipped: { hidden: [], disabled: [], ignored: 0 },
});

const classify = (targets, contains = [], options = { minSize: 24, minSpacing: 24 }) =>
  classifyTargets(measurement(targets, contains), options);

test('a circle exactly touching a rectangle edge does not intersect it', () => {
  const circle = { x: 0, y: 10, radius: 12 };

  assert.equal(circleIntersectsRect(circle, rect(12, 0, 20, 20)), false);
  assert.equal(circleIntersectsRect(circle, rect(11.5, 0, 20, 20)), true);
});

test('circles intersect only when their radii overlap', () => {
  assert.equal(circlesIntersect({ x: 0, y: 0, radius: 12 }, { x: 24, y: 0, radius: 12 }), false);
  assert.equal(circlesIntersect({ x: 0, y: 0, radius: 12 }, { x: 23, y: 0, radius: 12 }), true);
});

test('rectsIntersect distinguishes touching from overlapping', () => {
  assert.equal(rectsIntersect(rect(0, 0, 20, 20), rect(20, 0, 20, 20)), false);
  assert.equal(rectsIntersect(rect(0, 0, 20, 20), rect(19, 0, 20, 20)), true);
});

test('exactly 24 × 24 is sufficient', () => {
  const result = classify([target(0, rect(0, 0, 24, 24))]);

  assert.equal(result.violations.length, 0);
  assert.equal(result.exempt.sufficient, 1);
});

test('23.9px is not sufficient, even with nothing nearby', () => {
  const result = classify([target(0, rect(0, 0, 23.9, 24))]);

  // Alone on the page the spacing exception still applies — that is the
  // criterion's own logic, not an oversight. The target is exempt, not
  // "sufficient".
  assert.equal(result.violations.length, 0);
  assert.equal(result.exempt.sufficient, 0);
  assert.equal(result.exempt.spacing, 1);
});

test('a small target with no other target in range is exempt by spacing', () => {
  const result = classify([target(0, rect(0, 0, 16, 16)), target(1, rect(200, 0, 16, 16))]);

  assert.equal(result.violations.length, 0);
  assert.equal(result.exempt.spacing, 2);
});

test('two small targets 18px apart are both reported', () => {
  const result = classify([target(0, rect(0, 0, 16, 16)), target(1, rect(18, 0, 16, 16))]);

  assert.equal(result.violations.length, 2);
  assert.equal(result.violations[0].reason, 'too close to another target');
  assert.equal(result.violations[0].nearestTarget, 'target-1');
});

test('a small target beside a large one is judged by the same 24px circle', () => {
  // 16px box at x=0 has a 12px circle from its centre (8, 8). A large target
  // starting at x=20 is exactly tangent — touching is not intersecting, so the
  // spacing exception still applies.
  const tangent = classify([target(0, rect(0, 0, 16, 16)), target(1, rect(20, 0, 80, 80))]);
  assert.equal(tangent.violations.length, 0);
  assert.equal(tangent.exempt.spacing, 1);

  // One pixel closer and the circle reaches into the large target.
  const overlapping = classify([target(0, rect(0, 0, 16, 16)), target(1, rect(19, 0, 80, 80))]);
  assert.equal(overlapping.violations.length, 1);
  assert.equal(overlapping.violations[0].selector, 'target-0');
});

test('an inline target in a sentence is exempt', () => {
  const result = classify([target(0, rect(0, 0, 40, 19), { inlineInText: true })]);

  assert.equal(result.violations.length, 0);
  assert.equal(result.exempt.inline, 1);
});

test('a nested small control is reported and flagged as nested', () => {
  const outer = target(0, rect(0, 0, 64, 64));
  const inner = target(1, rect(16, 16, 20, 20));

  const result = classify([outer, inner], [[0, 1]]);

  assert.equal(result.violations.length, 1);
  assert.equal(result.violations[0].selector, 'target-1');
  assert.equal(result.violations[0].nested, true);
});

test('partially overlapping targets are named as overlapping', () => {
  const result = classify([target(0, rect(0, 0, 20, 20)), target(1, rect(12, 0, 20, 20))]);

  assert.equal(result.violations.length, 2);
  assert.equal(result.violations[0].reason, 'overlaps another target');
  assert.equal(result.violations[0].overlapping, undefined, 'overlap is a reason, not a flag');
});

test('violations are ordered smallest first so the worst offender leads', () => {
  const result = classify([
    target(0, rect(0, 0, 20, 20)),
    target(1, rect(1, 0, 10, 10)),
  ]);

  assert.deepEqual(
    result.violations.map((v) => v.selector),
    ['target-1', 'target-0'],
  );
});

test('measureOptionsFrom defaults to 24px and filters a malformed ignore list', () => {
  assert.deepEqual(measureOptionsFrom(), { minSize: 24, minSpacing: 24, ignore: [] });
  assert.deepEqual(measureOptionsFrom({ minSize: 32, ignore: ['#admin', 7, null] }), {
    minSize: 32,
    minSpacing: 24,
    ignore: ['#admin'],
  });
});

test('the default config carries targetSize as a warning with 24px thresholds', () => {
  const check = defaultConfig().checks.targetSize;

  assert.equal(check.enabled, true);
  assert.equal(check.severity, 'warning');
  assert.equal(check.minSize, 24);
  assert.equal(check.minSpacing, 24);
});

test('config validation rejects a non-positive threshold and a non-array ignore list', () => {
  const withTargetSize = (targetSize) => {
    const config = defaultConfig();
    config.pages = [{ id: 'page-one', path: '/index.html' }];
    config.checks.targetSize = targetSize;
    return validateConfig(config);
  };

  assert.equal(
    withTargetSize({ enabled: true, severity: 'warning', minSize: 0 }).some((e) =>
      e.includes('checks.targetSize.minSize'),
    ),
    true,
  );
  assert.equal(
    withTargetSize({ enabled: true, severity: 'warning', ignore: '#admin' }).some((e) =>
      e.includes('checks.targetSize.ignore'),
    ),
    true,
  );
  assert.deepEqual(withTargetSize({ enabled: true, severity: 'warning' }), []);
});

test('centerOf returns the circle centre with no radius applied', () => {
  assert.deepEqual(centerOf(rect(10, 20, 40, 60)), { x: 30, y: 50, radius: 0 });
});
