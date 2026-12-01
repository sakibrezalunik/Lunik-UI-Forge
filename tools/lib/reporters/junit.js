/**
 * JUnit XML export.
 *
 * Consumes the same `report.json` object the markdown and JSON reporters use, so
 * the XML can never disagree with the human report. One `<testsuite>` per page;
 * one `<testcase>` per check and viewport.
 *
 * Mapping, and why:
 *  - `fail`            -> `<failure>` (a measured violation)
 *  - `warning`         -> `<failure>` only when the run was strict, otherwise a
 *                         passing case with the warning in `<system-out>`. A
 *                         warning must not silently become a CI failure.
 *  - `inconclusive`    -> `<error>` (the check could not produce an answer; CI
 *                         must treat it as a problem, not a pass)
 *  - `skipped`         -> `<skipped>`
 *  - `pass`            -> `<testcase>` with no child element
 *
 * Output is deterministic: suites follow the configured page order, cases follow
 * the report order, and the only timestamp is the run's real start time.
 */
import { STATUS } from '../severity.js';

/**
 * Escape text for XML 1.0.
 *
 * XML has no escape for most C0 control characters, so they are dropped rather
 * than turned into an ill-formed document. `\r\n` is normalised to `\n` first,
 * which is what an XML processor does anyway.
 */
export function escapeXml(value) {
  const text = String(value ?? '').replace(/\r\n?/g, '\n');
  return text
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function seconds(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return null;
  return Number((ms / 1000).toFixed(3));
}

function formatSeconds(total) {
  return Number(total.toFixed(3)).toFixed(3);
}

/**
 * @param {object} result report result
 * @param {boolean} strict whether warnings are fatal for this run
 */
function outcomeFor(result, strict) {
  if (result.status === STATUS.FAIL) return 'failure';
  if (result.status === STATUS.WARNING) return strict ? 'failure' : 'pass';
  if (result.status === STATUS.INCONCLUSIVE) return 'error';
  if (result.status === STATUS.SKIPPED) return 'skipped';
  return 'pass';
}

function failureBody(result, strict) {
  const lines = [result.message ?? ''];
  lines.push(`status: ${result.status}`);
  lines.push(`severity: ${result.severity}`);
  if (strict && result.status === STATUS.WARNING) {
    lines.push('strict mode: warnings are treated as failures in this run');
  }
  if (result.remediation) lines.push(`remediation: ${result.remediation}`);
  lines.push(`page: ${result.pageId} @ ${result.viewport ?? 'all'}`);
  if (result.evidence && Object.keys(result.evidence).length > 0) {
    lines.push('', 'evidence:', JSON.stringify(result.evidence, null, 2));
  }
  return lines.join('\n');
}

function caseName(result) {
  const viewport = result.viewport ? ` [${result.viewport}]` : '';
  return `${result.check}: ${result.title ?? result.check}${viewport}`;
}

/**
 * Build a JUnit XML document from a report.
 *
 * @param {object} report report.json object
 * @param {{name?: string, packageName?: string, runId?: string|null}} [options]
 *   `name` labels the top-level suites, `packageName` prefixes each test case's
 *   `classname` (defaults to the tool name, which is a stable, machine-safe id).
 * @returns {string} XML text ending in a newline
 */
export function buildJunitXml(report, options = {}) {
  const strict = report.run?.strict === true;
  const suiteName = options.name ?? report.tool?.name ?? 'lunik-ui-forge';
  const packageName = options.packageName ?? report.tool?.name ?? 'lunik-ui-forge';
  const results = Array.isArray(report.results) ? report.results : [];

  // Page order: the configured order, then any page that only appears in
  // results (a filtered run or a future check), so nothing is dropped.
  const pageOrder = [];
  for (const id of report.config?.pages ?? []) {
    if (!pageOrder.includes(id)) pageOrder.push(id);
  }
  for (const result of results) {
    if (!pageOrder.includes(result.pageId)) pageOrder.push(result.pageId);
  }

  const suites = pageOrder.map((pageId) => {
    const cases = results.filter((result) => result.pageId === pageId);
    let failures = 0;
    let errors = 0;
    let skipped = 0;
    let time = 0;

    const rendered = cases.map((result) => {
      const outcome = outcomeFor(result, strict);
      if (outcome === 'failure') failures += 1;
      if (outcome === 'error') errors += 1;
      if (outcome === 'skipped') skipped += 1;
      const caseTime = seconds(result.durationMs);
      if (caseTime !== null) time += caseTime;

      const attributes = [
        `classname="${escapeXml(`${packageName}.${result.pageId}`)}"`,
        `name="${escapeXml(caseName(result))}"`,
      ];
      if (caseTime !== null) attributes.push(`time="${formatSeconds(caseTime)}"`);

      const children = [];
      if (outcome === 'failure') {
        children.push(
          `<failure message="${escapeXml(result.message ?? '')}" ` +
            `type="${escapeXml(result.status === STATUS.WARNING ? 'warning' : 'failure')}">` +
            `${escapeXml(failureBody(result, strict))}</failure>`,
        );
      } else if (outcome === 'error') {
        children.push(
          `<error message="${escapeXml(result.message ?? '')}" type="inconclusive">` +
            `${escapeXml(failureBody(result, strict))}</error>`,
        );
      } else if (outcome === 'skipped') {
        children.push(`<skipped message="${escapeXml(result.message ?? '')}"/>`);
      }

      if (outcome === 'pass') {
        const notes = [];
        if (result.status === STATUS.WARNING) {
          notes.push(`warning (not fatal in this run): ${result.message ?? ''}`);
        }
        if (result.remediation) notes.push(`remediation: ${result.remediation}`);
        if (notes.length > 0) children.push(`<system-out>${escapeXml(notes.join('\n'))}</system-out>`);
      }

      if (children.length === 0) return `    <testcase ${attributes.join(' ')}/>`;
      return `    <testcase ${attributes.join(' ')}>\n      ${children.join('\n      ')}\n    </testcase>`;
    });

    const properties = [
      ['lunik.page.id', pageId],
      ['lunik.report.schemaVersion', String(report.schemaVersion ?? '')],
      ['lunik.tool.version', String(report.tool?.version ?? '')],
      ['lunik.run.status', String(report.run?.status ?? '')],
      ['lunik.run.strict', String(strict)],
      ...(options.runId ? [['lunik.run.id', options.runId]] : []),
    ]
      .map(([name, value]) => `      <property name="${escapeXml(name)}" value="${escapeXml(value)}"/>`)
      .join('\n');

    const counts = [
      `tests="${cases.length}"`,
      `failures="${failures}"`,
      `errors="${errors}"`,
      `skipped="${skipped}"`,
      `time="${formatSeconds(time)}"`,
    ];
    if (report.run?.startedAt) counts.push(`timestamp="${escapeXml(report.run.startedAt)}"`);

    return [
      `  <testsuite name="${escapeXml(pageId)}" ${counts.join(' ')}>`,
      '    <properties>',
      properties,
      '    </properties>',
      ...rendered,
      '  </testsuite>',
    ].join('\n');
  });

  const totals = { tests: 0, failures: 0, errors: 0, skipped: 0, time: 0 };
  for (const pageId of pageOrder) {
    for (const result of results.filter((entry) => entry.pageId === pageId)) {
      const outcome = outcomeFor(result, strict);
      totals.tests += 1;
      if (outcome === 'failure') totals.failures += 1;
      if (outcome === 'error') totals.errors += 1;
      if (outcome === 'skipped') totals.skipped += 1;
      const caseTime = seconds(result.durationMs);
      if (caseTime !== null) totals.time += caseTime;
    }
  }

  const rootAttributes = [
    `name="${escapeXml(suiteName)}"`,
    `tests="${totals.tests}"`,
    `failures="${totals.failures}"`,
    `errors="${totals.errors}"`,
    `skipped="${totals.skipped}"`,
    `time="${formatSeconds(totals.time)}"`,
  ];
  if (report.run?.startedAt) rootAttributes.push(`timestamp="${escapeXml(report.run.startedAt)}"`);

  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    `<testsuites ${rootAttributes.join(' ')}>\n` +
    `${suites.join('\n')}\n` +
    '</testsuites>\n'
  );
}
