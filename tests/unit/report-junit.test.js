import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildJunitXml, escapeXml } from '../../tools/lib/reporters/junit.js';
import { buildReport } from '../../tools/lib/report.js';
import { STATUS } from '../../tools/lib/severity.js';

function result(overrides) {
  return {
    pageId: 'page-one',
    pageUrl: 'http://127.0.0.1:1/index.html',
    viewport: 'desktop',
    viewportSize: { width: 1440, height: 900 },
    check: 'overflow',
    title: 'Horizontal overflow',
    severity: 'error',
    status: STATUS.PASS,
    message: 'No horizontal overflow.',
    evidence: null,
    remediation: null,
    artifacts: null,
    durationMs: 120,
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
    finishedAt: '2026-01-01T00:00:03.000Z',
    configPath: '/project/lunik.config.json',
    pages: ['page-one'],
    viewports: ['desktop'],
    results,
    ...overrides,
  });
}

const PASS = result({});
const FAIL = result({
  check: 'contrast',
  title: 'Text contrast',
  status: STATUS.FAIL,
  severity: 'error',
  message: '2 of 9 text elements fall below the ratio.',
  remediation: 'Darken the text.',
  durationMs: 250,
});
const INCONCLUSIVE = result({
  check: 'visual',
  title: 'Visual regressions',
  status: STATUS.INCONCLUSIVE,
  message: 'The baseline file does not match the hash recorded at approval time.',
  durationMs: 30,
});
const WARNING = result({
  check: 'headings',
  title: 'Heading structure',
  severity: 'warning',
  status: STATUS.WARNING,
  message: '2 heading levels are skipped.',
  remediation: 'Keep the outline consecutive.',
});
const SKIPPED = result({
  check: 'interactions',
  title: 'Interaction flows',
  status: STATUS.SKIPPED,
  message: 'No interactions are configured.',
  durationMs: 0,
});

test('junit declares suites, counts, and the real run timestamp', () => {
  const xml = buildJunitXml(makeReport([PASS, FAIL, WARNING, SKIPPED, INCONCLUSIVE]), {
    name: 'Northwind',
    runId: '2026-01-01T00-00-00-000Z',
  });

  assert.match(xml, /^<\?xml version="1\.0" encoding="UTF-8"\?>\n/);
  assert.match(
    xml,
    /<testsuites name="Northwind" tests="5" failures="1" errors="1" skipped="1" time="[\d.]+" timestamp="2026-01-01T00:00:00\.000Z">/,
  );
  assert.match(xml, /<testsuite name="page-one" tests="5" failures="1" errors="1" skipped="1"/);
  assert.ok(xml.endsWith('</testsuites>\n'));
  // No generation-time timestamp: the only timestamp is the run's own.
  assert.equal((xml.match(/timestamp=/g) ?? []).length, 2);
});

test('junit maps failures to <failure> with message and remediation', () => {
  const xml = buildJunitXml(makeReport([FAIL]));
  assert.match(xml, /<failure message="2 of 9 text elements fall below the ratio\." type="failure">/);
  assert.match(xml, /remediation: Darken the text\./);
  assert.match(xml, /severity: error/);
});

test('junit represents an inconclusive check as <error>, never a pass', () => {
  const xml = buildJunitXml(makeReport([INCONCLUSIVE]));
  assert.match(xml, /<error message="The baseline file does not match the hash recorded at approval time\." type="inconclusive">/);
  assert.match(xml, /status: inconclusive/);
  assert.match(xml, /failures="0" errors="1" skipped="0"/);
});

test('junit represents skipped checks with <skipped>', () => {
  const xml = buildJunitXml(makeReport([SKIPPED]));
  assert.match(xml, /<skipped message="No interactions are configured\."\/>/);
  assert.match(xml, /skipped="1"/);
});

test('junit does not turn warnings into failures unless the run was strict', () => {
  const relaxed = buildJunitXml(makeReport([WARNING]));
  assert.doesNotMatch(relaxed, /<failure/);
  assert.match(relaxed, /failures="0"/);
  assert.match(relaxed, /<system-out>warning \(not fatal in this run\): 2 heading levels are skipped\./);

  const strict = buildJunitXml(makeReport([WARNING], { strict: true }));
  assert.match(strict, /<failure message="2 heading levels are skipped\." type="warning">/);
  assert.match(strict, /strict mode: warnings are treated as failures in this run/);
  assert.match(strict, /failures="1"/);
});

test('junit escapes XML-significant characters in names, messages and evidence', () => {
  const nasty = result({
    pageId: 'page-one',
    check: 'elements',
    title: 'Expected <elements> & "text"',
    status: STATUS.FAIL,
    message: `Selector [data-x='a&b'] <missing> "quoted"`,
    evidence: { selector: `div[data-v="<&>"]` },
  });
  const xml = buildJunitXml(makeReport([nasty]));

  assert.match(xml, /name="elements: Expected &lt;elements&gt; &amp; &quot;text&quot; \[desktop\]"/);
  assert.match(xml, /message="Selector \[data-x=&apos;a&amp;b&apos;\] &lt;missing&gt; &quot;quoted&quot;"/);
  assert.match(xml, /&lt;&amp;&gt;/);
  // Raw markup from the finding must never appear as markup.
  assert.doesNotMatch(xml, /<missing>/);
  assert.equal(escapeXml('&<>\'"'), '&amp;&lt;&gt;&apos;&quot;');
});

test('junit strips control characters that XML cannot represent', () => {
  const xml = buildJunitXml(
    makeReport([result({ status: STATUS.FAIL, message: 'bell\u0007 and nul\u0000 here' })]),
  );
  assert.match(xml, /message="bell and nul here"/);
});

test('junit emits an empty testsuite for a configured page with no results', () => {
  const xml = buildJunitXml(makeReport([PASS], { pages: ['page-one', 'page-two'] }));
  assert.match(xml, /<testsuite name="page-two" tests="0" failures="0" errors="0" skipped="0" time="0\.000"/);
});

test('junit output is deterministic for the same report', () => {
  const report = makeReport([PASS, FAIL, WARNING]);
  assert.equal(buildJunitXml(report), buildJunitXml(report));
});
