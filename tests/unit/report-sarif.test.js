import assert from 'node:assert/strict';
import { test } from 'node:test';
import { artifactLocationFor, buildSarif, sarifLevel } from '../../tools/lib/reporters/sarif.js';
import { buildReport } from '../../tools/lib/report.js';
import { STATUS } from '../../tools/lib/severity.js';

function result(overrides) {
  return {
    pageId: 'saas-dashboard',
    pageUrl: 'http://127.0.0.1:51000/examples/saas-dashboard/index.html',
    viewport: 'desktop',
    viewportSize: { width: 1440, height: 900 },
    check: 'contrast',
    title: 'Text contrast',
    severity: 'error',
    status: STATUS.PASS,
    message: 'All measured text meets the ratio.',
    evidence: null,
    remediation: null,
    artifacts: null,
    durationMs: 100,
    ...overrides,
  };
}

function makeReport(results, overrides = {}) {
  return buildReport({
    tool: { name: 'lunik-ui-forge', version: '0.1.0' },
    environment: {
      node: 'v24.0.0',
      platform: 'test',
      arch: 'x64',
      browser: { name: 'chromium', version: '1', channel: null },
    },
    startedAt: '2026-01-01T00:00:00.000Z',
    finishedAt: '2026-01-01T00:00:01.000Z',
    configPath: '/project/lunik.config.json',
    pages: ['saas-dashboard'],
    viewports: ['desktop'],
    results,
    ...overrides,
  });
}

const FAIL = result({
  status: STATUS.FAIL,
  message: '2 of 9 text elements fall below the WCAG AA ratio.',
  remediation: 'Darken the text.',
  evidence: {
    wcag: '1.4.3 Contrast (Minimum) (AA)',
    confidence: 'measured',
    failures: [{ selector: 'p.lede', text: 'Revenue', reason: 'ratio 3.1' }],
  },
});

test('sarif produces a 2.1.0 log with tool driver and rules', () => {
  const sarif = buildSarif(makeReport([FAIL]), { runId: '2026-01-01T00-00-00-000Z' });
  assert.equal(sarif.version, '2.1.0');
  assert.match(sarif.$schema, /sarif\/v2\.1\.0\/cs01\/schemas\/sarif-schema-2\.1\.0\.json$/);
  assert.equal(sarif.runs.length, 1);

  const driver = sarif.runs[0].tool.driver;
  assert.equal(driver.name, 'lunik-ui-forge');
  assert.equal(driver.version, '0.1.0');
  assert.ok(driver.rules.length >= 1);

  const contrast = driver.rules.find((rule) => rule.id === 'contrast');
  assert.equal(contrast.name, 'TextContrast');
  assert.ok(contrast.shortDescription.text.length > 0);
  assert.ok(contrast.properties.tags.includes('wcag-1.4.3'));
  assert.equal(contrast.helpUri, 'https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum');
});

test('sarif result references the rule by index and id', () => {
  const sarif = buildSarif(makeReport([FAIL]));
  const run = sarif.runs[0];
  assert.equal(run.results.length, 1);
  const [finding] = run.results;
  assert.equal(finding.ruleId, 'contrast');
  assert.equal(run.tool.driver.rules[finding.ruleIndex].id, 'contrast');
  assert.equal(finding.kind, 'fail');
  assert.equal(finding.level, 'error');
  assert.equal(finding.message.text, FAIL.message);
  assert.equal(finding.properties.severity, 'error');
  assert.equal(finding.properties.confidence, 'measured');
  assert.equal(finding.properties.wcag[0], '1.4.3 Contrast (Minimum) (AA)');
});

test('sarif keeps warnings as warnings even in strict mode', () => {
  const warning = result({
    check: 'headings',
    severity: 'warning',
    status: STATUS.WARNING,
    message: 'Heading order skips a level.',
  });
  const relaxed = buildSarif(makeReport([warning]));
  assert.equal(relaxed.runs[0].results[0].level, 'warning');

  const strict = buildSarif(makeReport([warning], { strict: true }));
  assert.equal(strict.runs[0].results[0].level, 'warning');
  assert.equal(strict.runs[0].results[0].kind, 'fail');
  assert.equal(strict.runs[0].invocations[0].executionSuccessful, false);
});

test('sarif maps inconclusive to review/note and skipped to notApplicable/none', () => {
  const inconclusive = result({
    status: STATUS.INCONCLUSIVE,
    message: 'The browser build changed.',
  });
  const skipped = result({
    check: 'interactions',
    status: STATUS.SKIPPED,
    message: 'No interactions are configured.',
  });
  const sarif = buildSarif(makeReport([inconclusive, skipped]));
  const [first, second] = sarif.runs[0].results;
  assert.equal(first.kind, 'review');
  assert.equal(first.level, 'note');
  assert.equal(second.kind, 'notApplicable');
  assert.equal(second.level, 'none');

  assert.equal(sarifLevel({ status: STATUS.FAIL, severity: 'error' }), 'error');
  assert.equal(sarifLevel({ status: STATUS.WARNING, severity: 'warning' }), 'warning');
});

test('sarif omits passing checks but still documents every rule', () => {
  const pass = result({ status: STATUS.PASS });
  const sarif = buildSarif(makeReport([pass, FAIL]));
  assert.equal(sarif.runs[0].results.length, 1);
  assert.ok(sarif.runs[0].tool.driver.rules.some((rule) => rule.id === 'contrast'));
});

test('sarif only emits a physical location for a loopback page URL', () => {
  const local = buildSarif(makeReport([FAIL])).runs[0].results[0];
  assert.equal(local.locations[0].physicalLocation.artifactLocation.uri, 'examples/saas-dashboard/index.html');
  // No line or column is invented.
  assert.equal(local.locations[0].physicalLocation.region, undefined);

  const external = buildSarif(
    makeReport([result({ ...FAIL, pageUrl: 'https://example.com/app' })]),
  ).runs[0].results[0];
  assert.equal(external.locations, undefined);

  assert.equal(artifactLocationFor('not a url'), null);
  assert.equal(artifactLocationFor('https://example.com/app'), null);
  assert.deepEqual(artifactLocationFor('http://localhost:3000/a/b.html'), { uri: 'a/b.html' });
});

test('sarif represents element selectors as logical locations, de-duplicated', () => {
  const finding = result({
    status: STATUS.FAIL,
    evidence: {
      violations: [{ selector: 'button.primary', text: 'Save' }, { selector: 'button.primary' }],
      culprit: 'unrelated string',
    },
  });
  const sarif = buildSarif(makeReport([finding])).runs[0].results[0];
  assert.equal(sarif.logicalLocations.length, 1);
  assert.equal(sarif.logicalLocations[0].kind, 'element');
  assert.equal(sarif.logicalLocations[0].fullyQualifiedName, 'button.primary');
});

test('sarif never emits an absolute local path', () => {
  const withArtifacts = result({
    status: STATUS.FAIL,
    evidence: { expectedBaseline: 'E:\\Projects\\App\\baselines\\saas-dashboard\\desktop.png' },
    artifacts: {
      screenshot: 'reports/2026-01-01T00-00-00-000Z/screenshots/saas-dashboard/desktop.png',
      diff: 'E:\\Projects\\App\\reports\\run\\diffs\\desktop.png',
    },
  });
  const json = JSON.stringify(buildSarif(makeReport([withArtifacts])));
  assert.doesNotMatch(json, /E:\\\\/);
  const run = buildSarif(makeReport([withArtifacts])).runs[0];
  assert.deepEqual(run.results[0].properties.evidence, [
    'reports/2026-01-01T00-00-00-000Z/screenshots/saas-dashboard/desktop.png',
  ]);
  assert.ok(run.artifacts.some((artifact) => artifact.location.uri.endsWith('desktop.png')));
});

test('sarif is valid JSON and deterministic', () => {
  const report = makeReport([FAIL]);
  const first = JSON.stringify(buildSarif(report), null, 2);
  const second = JSON.stringify(buildSarif(report), null, 2);
  assert.equal(first, second);
  assert.doesNotThrow(() => JSON.parse(first));
});

test('sarif gives an unknown check a rule instead of dropping the finding', () => {
  const novel = result({ check: 'futureCheck', status: STATUS.FAIL, message: 'Something new.' });
  const sarif = buildSarif(makeReport([novel]));
  const rule = sarif.runs[0].tool.driver.rules.find((entry) => entry.id === 'futureCheck');
  assert.ok(rule);
  assert.equal(sarif.runs[0].results[0].ruleId, 'futureCheck');
});
