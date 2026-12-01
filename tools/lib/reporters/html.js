/**
 * Interactive HTML verification report.
 *
 * Design constraints, in order of importance:
 *  1. It only displays data that is in `report.json` (plus the approved baseline
 *     named by `baselines/manifest.json`). No finding, metric, or comparison is
 *     synthesised for presentation.
 *  2. It is one HTML file with inline CSS/JS and no network dependency. Images
 *     are sibling files in the run directory, so the document is not claimed to
 *     be fully self-contained — only the report itself is.
 *  3. It works without JavaScript: every finding is in the document, the
 *     side-by-side comparison is selected by default, and the filters are a
 *     progressive enhancement.
 *  4. It is escaped, not sanitised by removal: every string that came from a
 *     page, a check, or a user config is HTML-escaped, and no string is ever
 *     interpolated into markup unescaped.
 */
import { copyFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import {
  ensureDir,
  pathExists,
  sha256File,
  toPosix,
  writeText,
} from '../fs-utils.js';
import { isRunId } from '../report.js';
import { STATUS } from '../severity.js';
import { collectElements, escapeHtml, sanitizeText, shortHash, slugify } from './common.js';

const A11Y_CHECKS = new Set([
  'a11yNames',
  'labels',
  'contrast',
  'nonTextContrast',
  'focusVisible',
  'headings',
  'landmarks',
  'documentMeta',
  'keyboardSemantics',
  'targetSize',
]);

const STATUS_LABEL = {
  [STATUS.PASS]: 'PASS',
  [STATUS.FAIL]: 'FAIL',
  [STATUS.WARNING]: 'WARN',
  [STATUS.INCONCLUSIVE]: 'INCONCLUSIVE',
  [STATUS.SKIPPED]: 'SKIP',
};

const STATUS_TONE = {
  [STATUS.PASS]: 'pass',
  [STATUS.FAIL]: 'fail',
  [STATUS.WARNING]: 'warn',
  [STATUS.INCONCLUSIVE]: 'inconclusive',
  [STATUS.SKIPPED]: 'skip',
};

/** Comparison vocabulary. Each state is derived from evidence, never guessed. */
const COMPARISON = {
  IDENTICAL: { label: 'Identical to baseline', tone: 'pass' },
  WITHIN: { label: 'Within tolerance', tone: 'warn' },
  DIFFERS: { label: 'Differs beyond tolerance', tone: 'fail' },
  SIZE_MISMATCH: { label: 'Screenshot size changed', tone: 'fail' },
  MISSING_BASELINE: { label: 'No approved baseline', tone: 'fail' },
  INTEGRITY: { label: 'Comparison not usable', tone: 'inconclusive' },
  NOT_COMPARED: { label: 'Not compared', tone: 'skip' },
  DISABLED: { label: 'Visual comparison disabled', tone: 'skip' },
};

const SAFE_SEGMENT = /^[a-z0-9][a-z0-9._-]*$/i;

function labelFor(status) {
  return STATUS_LABEL[status] ?? String(status ?? '').toUpperCase();
}

function toneFor(status) {
  return STATUS_TONE[status] ?? 'skip';
}

function formatMs(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return 'not recorded';
  if (ms < 1000) return `${ms} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

function formatPercent(ratio) {
  if (typeof ratio !== 'number' || !Number.isFinite(ratio)) return null;
  return `${(ratio * 100).toFixed(3)}%`;
}

/**
 * Resolve a project-relative artifact path and return a relative URL from the
 * report's own directory. Returns null when the file is missing, so a broken
 * reference is shown as missing evidence instead of a broken image.
 */
async function imageFrom(absPath, outDir) {
  if (!absPath) return null;
  if (!(await pathExists(absPath))) return null;
  const relative = path.relative(outDir, absPath);
  if (relative === '' || path.isAbsolute(relative)) return null;
  const posix = toPosix(relative);
  // An explicit `./` keeps the link unambiguous in the document source and
  // makes it obvious that the report is referencing a sibling file.
  return posix.startsWith('..') ? posix : `./${posix}`;
}

function artifactsFor(report, pageId, viewport) {
  const results = report.results.filter(
    (result) => result.pageId === pageId && result.viewport === viewport,
  );
  const visual = results.find((result) => result.check === 'visual') ?? null;
  const merged = {};
  for (const result of results) {
    if (result.artifacts && typeof result.artifacts === 'object') {
      for (const [key, value] of Object.entries(result.artifacts)) {
        if (typeof value === 'string' && merged[key] === undefined) merged[key] = value;
      }
    }
  }
  return { visual, results, artifacts: merged };
}

/**
 * Decide what happened to the visual comparison for one page × viewport.
 * Every branch reads a field the runner or the visual check actually wrote.
 */
function comparisonState(visual, expected) {
  if (!visual) return { key: 'NOT_COMPARED', ...COMPARISON.NOT_COMPARED };
  if (visual.status === STATUS.SKIPPED) return { key: 'DISABLED', ...COMPARISON.DISABLED };
  const evidence = visual.evidence;

  // The approval record is the authority for "expected". If the file no longer
  // matches the fingerprint recorded when it was approved, nothing on this page
  // can be trusted as the expected image — regardless of the pixel count.
  if (expected?.integrity === 'mismatch') return { key: 'INTEGRITY', ...COMPARISON.INTEGRITY };

  if (evidence && evidence.expectedBaseline !== undefined) {
    return { key: 'MISSING_BASELINE', ...COMPARISON.MISSING_BASELINE };
  }
  if (evidence?.baseline && typeof evidence.baseline === 'object') {
    return { key: 'SIZE_MISMATCH', ...COMPARISON.SIZE_MISMATCH };
  }
  if (typeof evidence?.diffPixels === 'number') {
    if (evidence.diffPixels === 0) return { key: 'IDENTICAL', ...COMPARISON.IDENTICAL };
    if (
      typeof evidence.diffRatio === 'number' &&
      typeof evidence.maxDiffRatio === 'number' &&
      evidence.diffRatio <= evidence.maxDiffRatio
    ) {
      return { key: 'WITHIN', ...COMPARISON.WITHIN };
    }
    return { key: 'DIFFERS', ...COMPARISON.DIFFERS };
  }
  if (visual.status === STATUS.INCONCLUSIVE) return { key: 'INTEGRITY', ...COMPARISON.INTEGRITY };
  return { key: 'NOT_COMPARED', ...COMPARISON.NOT_COMPARED };
}

/**
 * Copy the approved baseline into the run's asset directory and return its
 * record. The approval manifest is the authority: an entry is used only when its
 * recorded SHA-256 still matches the file on disk, so a baseline edited outside
 * the approval workflow is never presented as "expected".
 */
async function prepareExpected({ manifest, baselinesRoot, reportsDir, runId, pageId, viewport, outDir }) {
  const key = `${pageId}/${viewport}`;
  const entry = manifest?.entries?.[key] ?? null;
  if (!entry) return null;

  if (!SAFE_SEGMENT.test(pageId) || !SAFE_SEGMENT.test(viewport)) return null;
  const file = typeof entry.file === 'string' ? entry.file : `${pageId}/${viewport}.png`;
  const source = path.resolve(baselinesRoot, file);
  const containment = path.relative(path.resolve(baselinesRoot), source);
  if (containment === '' || containment.startsWith('..') || path.isAbsolute(containment)) {
    return null;
  }
  if (!(await pathExists(source))) return null;

  let integrity = 'ok';
  if (typeof entry.sha256 === 'string' && entry.sha256 !== '') {
    const actualHash = await sha256File(source);
    if (actualHash !== entry.sha256) integrity = 'mismatch';
  } else {
    integrity = 'unrecorded';
  }

  let src = null;
  if (integrity === 'ok') {
    const destination = path.join(reportsDir, runId, 'assets', 'expected', pageId, `${viewport}.png`);
    await ensureDir(path.dirname(destination));
    const sameFile = (await pathExists(destination)) && (await sha256File(destination)) === entry.sha256;
    if (!sameFile) await copyFile(source, destination);
    src = await imageFrom(destination, outDir);
  }

  return {
    src,
    integrity,
    file: toPosix(file),
    sha256: typeof entry.sha256 === 'string' ? entry.sha256 : null,
    approvedAt: typeof entry.approvedAt === 'string' ? entry.approvedAt : null,
    approvedBy: typeof entry.approvedBy === 'string' ? entry.approvedBy : null,
    baselineRunId: typeof entry.runId === 'string' ? entry.runId : null,
    pixelThreshold: typeof entry.config?.pixelThreshold === 'number' ? entry.config.pixelThreshold : null,
    width: typeof entry.width === 'number' ? entry.width : null,
    height: typeof entry.height === 'number' ? entry.height : null,
    browserVersion: typeof entry.browserVersion === 'string' ? entry.browserVersion : null,
  };
}

function metricsFor({ state, visual, expected, viewportSize }) {
  const evidence = visual?.evidence ?? {};
  const metrics = [];

  if (typeof evidence.totalPixels === 'number') {
    metrics.push({ label: 'Pixels compared', value: evidence.totalPixels.toLocaleString('en-US') });
  }
  if (typeof evidence.diffPixels === 'number') {
    metrics.push({ label: 'Changed pixels', value: evidence.diffPixels.toLocaleString('en-US') });
  }
  const percent = formatPercent(evidence.diffRatio);
  if (percent !== null) metrics.push({ label: 'Difference', value: percent });
  const tolerance = formatPercent(evidence.maxDiffRatio);
  if (tolerance !== null) metrics.push({ label: 'Tolerance', value: tolerance });
  if (expected?.pixelThreshold !== null && expected?.pixelThreshold !== undefined) {
    metrics.push({ label: 'Pixel colour threshold', value: String(expected.pixelThreshold) });
  }

  const dimensions = (value) =>
    value && typeof value.width === 'number' && typeof value.height === 'number'
      ? `${value.width} × ${value.height}`
      : null;
  const baselineSize = dimensions(evidence.baseline);
  const actualSize = dimensions(evidence.actual);
  if (baselineSize) metrics.push({ label: 'Baseline dimensions', value: baselineSize });
  if (actualSize) metrics.push({ label: 'Current dimensions', value: actualSize });
  if (!baselineSize && viewportSize) {
    metrics.push({
      label: 'Viewport',
      value: `${viewportSize.width} × ${viewportSize.height}`,
    });
  }
  if (expected?.browserVersion) {
    metrics.push({ label: 'Baseline browser', value: expected.browserVersion });
  }
  if (state.key === 'DISABLED' || state.key === 'NOT_COMPARED') return metrics;
  if (expected?.approvedAt) {
    metrics.push({ label: 'Baseline approved', value: expected.approvedAt });
  }
  if (expected?.baselineRunId) {
    metrics.push({ label: 'Baseline run', value: expected.baselineRunId });
  }
  if (expected?.sha256) {
    metrics.push({ label: 'Baseline SHA-256', value: shortHash(expected.sha256), title: expected.sha256 });
  }
  return metrics;
}

/** First-run framing: every failure is a missing baseline, nothing else. */
function missingBaselineFailures(report) {
  const failures = report.results.filter((result) => result.status === STATUS.FAIL);
  if (failures.length === 0) return 0;
  const missing = failures.filter(
    (result) => result.check === 'visual' && String(result.message).startsWith('No approved baseline'),
  );
  return missing.length === failures.length ? missing.length : 0;
}

async function siblingRuns(reportsDir, runId, outDir) {
  let entries;
  try {
    entries = await readdir(reportsDir, { withFileTypes: true });
  } catch {
    return { older: null, newer: null };
  }
  const ids = entries
    .filter((entry) => entry.isDirectory() && isRunId(entry.name))
    .map((entry) => entry.name)
    .sort();
  const index = ids.indexOf(runId);
  if (index === -1) return { older: null, newer: null };

  const link = async (id) => {
    if (!id) return null;
    const file = path.join(reportsDir, id, 'report.html');
    if (!(await pathExists(file))) return null;
    const relative = path.relative(outDir, file);
    if (path.isAbsolute(relative)) return null;
    return { id, href: toPosix(relative) };
  };

  return { older: await link(ids[index - 1]), newer: await link(ids[index + 1]) };
}

/**
 * Build the render model. Async because it verifies which image files exist and
 * copies the approved baseline into the report's asset directory.
 *
 * @param {object} report report.json object
 * @param {object} options
 * @param {string} options.root absolute project root
 * @param {string} options.reportsDir absolute reports directory
 * @param {string} options.runId
 * @param {string} options.outFile absolute path of the HTML file being written
 * @param {string} [options.projectName]
 * @param {object|null} [options.manifest] parsed baselines/manifest.json
 * @param {string} [options.baselinesRoot] absolute baselines directory
 */
export async function buildViewModel(report, options) {
  const {
    root,
    reportsDir,
    runId,
    outFile,
    projectName = null,
    manifest = null,
    baselinesRoot = null,
  } = options;
  const outDir = path.dirname(outFile);
  const resolvedRoot = path.resolve(root);

  const pairs = [];
  const seenPairs = new Set();
  for (const result of report.results) {
    const key = `${result.pageId}\u0000${result.viewport ?? ''}`;
    if (seenPairs.has(key)) continue;
    seenPairs.add(key);
    pairs.push({ pageId: result.pageId, viewport: result.viewport ?? null, result });
  }

  // Viewport sizes come from the results themselves; nothing is assumed.
  const viewports = [];
  const viewportSeen = new Set();
  for (const result of report.results) {
    if (!result.viewport || viewportSeen.has(result.viewport)) continue;
    viewportSeen.add(result.viewport);
    viewports.push({
      name: result.viewport,
      width: result.viewportSize?.width ?? null,
      height: result.viewportSize?.height ?? null,
    });
  }

  const comparisons = [];
  const comparisonByPair = new Map();

  for (const pair of pairs) {
    const { visual, artifacts } = artifactsFor(report, pair.pageId, pair.viewport);
    const expected =
      manifest && baselinesRoot && SAFE_SEGMENT.test(pair.pageId) && SAFE_SEGMENT.test(pair.viewport ?? '')
        ? await prepareExpected({
            manifest,
            baselinesRoot,
            reportsDir,
            runId,
            pageId: pair.pageId,
            viewport: pair.viewport,
            outDir,
          })
        : null;

    const state = comparisonState(visual, expected);
    const screenshotRel = artifacts.screenshot ?? null;
    const diffRel = artifacts.diff ?? null;
    const actual = screenshotRel ? await imageFrom(path.resolve(resolvedRoot, screenshotRel), outDir) : null;
    const diff = diffRel ? await imageFrom(path.resolve(resolvedRoot, diffRel), outDir) : null;

    const id = slugify('compare', pair.pageId, pair.viewport ?? 'all');
    const comparison = {
      id,
      pageId: pair.pageId,
      viewport: pair.viewport,
      viewportSize: pair.result.viewportSize ?? null,
      state,
      metrics: metricsFor({
        state,
        visual,
        expected,
        viewportSize: pair.result.viewportSize ?? null,
      }),
      expected: expected && expected.integrity === 'ok' ? expected : null,
      expectedProblem:
        expected && expected.integrity === 'mismatch'
          ? 'The baseline file does not match the SHA-256 recorded at approval time, so it is not shown as the expected image.'
          : null,
      actual,
      actualRecorded: screenshotRel,
      diff,
      diffRecorded: diffRel,
      message: visual?.message ?? null,
      remediation: visual?.remediation ?? null,
      dimensionsMatch:
        !visual?.evidence?.baseline ||
        !visual?.evidence?.actual ||
        (visual.evidence.baseline.width === visual.evidence.actual.width &&
          visual.evidence.baseline.height === visual.evidence.actual.height),
    };
    comparisons.push(comparison);
    comparisonByPair.set(`${pair.pageId}\u0000${pair.viewport ?? ''}`, comparison);
  }

  const findings = [];
  const passing = [];
  for (const [index, result] of report.results.entries()) {
    const entry = {
      index,
      id: `finding-${index + 1}`,
      result,
      pageId: result.pageId,
      viewport: result.viewport,
      viewportSize: result.viewportSize ?? null,
      check: result.check,
      title: result.title ?? result.check,
      status: result.status,
      severity: result.severity,
      message: result.message ?? '',
      remediation: result.remediation ?? null,
      wcag: typeof result.evidence?.wcag === 'string' ? result.evidence.wcag : null,
      elements: collectElements(result.evidence),
      evidenceHtml: renderEvidence(result.evidence, resolvedRoot),
      comparison: comparisonByPair.get(`${result.pageId}\u0000${result.viewport ?? ''}`) ?? null,
      search: [
        result.pageId,
        result.viewport,
        result.check,
        result.title,
        result.message,
        result.remediation,
        result.evidence?.wcag,
        ...collectElements(result.evidence).flatMap((element) => [element.selector, element.text, element.reason]),
      ]
        .filter((value) => typeof value === 'string')
        .map((value) => sanitizeText(value, resolvedRoot))
        .join(' ')
        .toLowerCase()
        .slice(0, 2000),
    };
    if (result.status === STATUS.PASS) passing.push(entry);
    else findings.push(entry);
  }

  const a11y = report.results
    .filter((result) => A11Y_CHECKS.has(result.check) && result.status !== STATUS.PASS)
    .map((result) => ({
      check: result.check,
      title: result.title ?? result.check,
      status: result.status,
      severity: result.severity,
      message: result.message ?? '',
    }));

  const comparisonCounts = {
    total: comparisons.length,
    compared: comparisons.filter((entry) => ['IDENTICAL', 'WITHIN', 'DIFFERS', 'SIZE_MISMATCH'].includes(entry.state.key)).length,
    identical: comparisons.filter((entry) => entry.state.key === 'IDENTICAL').length,
    withinTolerance: comparisons.filter((entry) => entry.state.key === 'WITHIN').length,
    differs: comparisons.filter((entry) => entry.state.key === 'DIFFERS').length,
    sizeMismatch: comparisons.filter((entry) => entry.state.key === 'SIZE_MISMATCH').length,
    missingBaseline: comparisons.filter((entry) => entry.state.key === 'MISSING_BASELINE').length,
    integrity: comparisons.filter((entry) => entry.state.key === 'INTEGRITY').length,
    disabled: comparisons.filter((entry) => entry.state.key === 'DISABLED').length,
    notCompared: comparisons.filter((entry) => entry.state.key === 'NOT_COMPARED').length,
  };

  const runs = await siblingRuns(reportsDir, runId, outDir);

  return {
    projectName: projectName || path.basename(resolvedRoot) || 'Project',
    report,
    runId,
    summary: report.summary,
    run: report.run,
    tool: report.tool,
    environment: report.environment,
    viewports,
    comparisons,
    comparisonCounts,
    findings,
    passing,
    a11y,
    counts: {
      findings: findings.length,
      skipped: findings.filter((entry) => entry.status === STATUS.SKIPPED).length,
    },
    firstRun: missingBaselineFailures(report),
    neighbours: runs,
  };
}

/* ------------------------------------------------------------------------- */
/* Rendering                                                                  */
/* ------------------------------------------------------------------------- */

const EVIDENCE_ITEM_LIMIT = 25;

function renderPrimitive(value, root) {
  if (value === null) return '<span class="value value--null">null</span>';
  if (typeof value === 'number') return `<span class="value">${escapeHtml(value)}</span>`;
  if (typeof value === 'boolean') return `<span class="value">${value ? 'true' : 'false'}</span>`;
  const text = sanitizeText(value, root);
  if (text === '') return '<span class="value value--null">(empty)</span>';
  return `<code>${escapeHtml(text)}</code>`;
}

/**
 * Render check evidence as escaped HTML. The structure of the input is mirrored
 * (objects as description lists, arrays of objects as tables), capped so one
 * pathological evidence object cannot produce an unreadable page.
 */
export function renderEvidence(evidence, root = null, depth = 0) {
  if (evidence === null || evidence === undefined) {
    return '<p class="muted">No structured evidence was recorded for this check.</p>';
  }
  if (typeof evidence !== 'object') return `<p>${renderPrimitive(evidence, root)}</p>`;
  if (depth > 4) return '<p class="muted">Evidence is nested too deeply to display in full.</p>';

  if (Array.isArray(evidence)) {
    if (evidence.length === 0) return '<p class="muted">Empty list.</p>';
    const shown = evidence.slice(0, EVIDENCE_ITEM_LIMIT);
    const allPrimitive = shown.every(
      (item) => item === null || typeof item !== 'object',
    );
    const more =
      evidence.length > shown.length
        ? `<p class="muted">Showing ${shown.length} of ${evidence.length} entries.</p>`
        : '';

    if (allPrimitive) {
      return `<ul class="plain">${shown
        .map((item) => `<li>${renderPrimitive(item, root)}</li>`)
        .join('')}</ul>${more}`;
    }

    const keys = [];
    for (const item of shown) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      for (const key of Object.keys(item)) {
        if (!keys.includes(key)) keys.push(key);
      }
    }
    if (keys.length > 0 && keys.length <= 8) {
      const head = keys.map((key) => `<th scope="col">${escapeHtml(key)}</th>`).join('');
      const rows = shown
        .map((item) => {
          if (!item || typeof item !== 'object' || Array.isArray(item)) {
            return `<tr><td colspan="${keys.length}">${renderEvidence(item, root, depth + 1)}</td></tr>`;
          }
          const cells = keys
            .map((key) => {
              const value = item[key];
              if (value === undefined) return '<td class="muted">—</td>';
              if (value === null || typeof value !== 'object') {
                return `<td>${renderPrimitive(value, root)}</td>`;
              }
              return `<td>${renderEvidence(value, root, depth + 1)}</td>`;
            })
            .join('');
          return `<tr>${cells}</tr>`;
        })
        .join('');
      return (
        `<div class="table-scroll"><table class="evidence"><thead><tr>${head}</tr></thead>` +
        `<tbody>${rows}</tbody></table></div>${more}`
      );
    }

    return `<ol class="plain">${shown
      .map((item) => `<li>${renderEvidence(item, root, depth + 1)}</li>`)
      .join('')}</ol>${more}`;
  }

  const entries = Object.entries(evidence).slice(0, 40);
  if (entries.length === 0) return '<p class="muted">Empty object.</p>';
  const body = entries
    .map(([key, value]) => {
      const label = `<dt>${escapeHtml(key)}</dt>`;
      const isNested = value !== null && typeof value === 'object';
      if (isNested && depth >= 1) {
        return (
          `${label}<dd><details><summary>${Array.isArray(value) ? `array (${value.length})` : 'object'}` +
          `</summary>${renderEvidence(value, root, depth + 1)}</details></dd>`
        );
      }
      return `${label}<dd>${renderEvidence(value, root, depth + 1)}</dd>`;
    })
    .join('');
  const more =
    Object.keys(evidence).length > entries.length
      ? `<p class="muted">Showing ${entries.length} of ${Object.keys(evidence).length} fields.</p>`
      : '';
  return `<dl class="evidence">${body}</dl>${more}`;
}

function renderElements(elements, root) {
  if (elements.length === 0) return '';
  const rows = elements
    .slice(0, 25)
    .map((element) => {
      const cells = [
        `<td><code>${escapeHtml(sanitizeText(element.selector, root))}</code></td>`,
        `<td>${element.text ? escapeHtml(sanitizeText(element.text, root)) : '<span class="muted">—</span>'}</td>`,
        `<td>${element.reason ? escapeHtml(sanitizeText(element.reason, root)) : '<span class="muted">—</span>'}</td>`,
      ];
      return `<tr>${cells.join('')}</tr>`;
    })
    .join('');
  const more =
    elements.length > 25 ? `<p class="muted">Showing 25 of ${elements.length} elements.</p>` : '';
  return (
    '<h4>Affected elements</h4>' +
    '<div class="table-scroll"><table class="elements">' +
    '<thead><tr><th scope="col">Selector</th><th scope="col">Text</th><th scope="col">Finding</th></tr></thead>' +
    `<tbody>${rows}</tbody></table></div>${more}`
  );
}

function renderFinding(entry, root) {
  const tone = toneFor(entry.status);
  const meta = [
    entry.pageId,
    entry.viewport ?? 'all viewports',
    entry.viewportSize ? `${entry.viewportSize.width} × ${entry.viewportSize.height}` : null,
    `check ${entry.check}`,
    `severity ${entry.severity}`,
    entry.result.durationMs !== null && entry.result.durationMs !== undefined
      ? formatMs(entry.result.durationMs)
      : null,
  ].filter(Boolean);

  return `
<article class="finding" id="${escapeHtml(entry.id)}" data-finding data-status="${escapeHtml(entry.status)}" data-check="${escapeHtml(entry.check)}" data-page="${escapeHtml(entry.pageId)}" data-search="${escapeHtml(entry.search)}">
  <header class="finding__head">
    <span class="badge badge--${tone}">${escapeHtml(labelFor(entry.status))}</span>
    <h3><span class="finding__check">${escapeHtml(entry.check)}</span> · ${escapeHtml(entry.title)}</h3>
  </header>
  <p class="meta">${meta.map((part) => `<span>${escapeHtml(part)}</span>`).join('<span aria-hidden="true"> · </span>')}</p>
  <p class="message">${escapeHtml(sanitizeText(entry.message, root))}</p>
  ${entry.wcag ? `<p class="meta">WCAG: ${escapeHtml(sanitizeText(entry.wcag, root))}</p>` : ''}
  ${renderElements(entry.elements, root)}
  ${entry.remediation ? `<p class="remediation"><strong>Suggested fix:</strong> ${escapeHtml(sanitizeText(entry.remediation, root))}</p>` : ''}
  ${
    entry.comparison
      ? `<p class="meta"><a href="#${escapeHtml(entry.comparison.id)}">Visual evidence for ${escapeHtml(entry.pageId)} at ${escapeHtml(entry.viewport ?? 'all')}</a></p>`
      : ''
  }
  <details class="evidence-block">
    <summary>Measurement and evidence</summary>
    ${entry.evidenceHtml}
  </details>
</article>`;
}

function comparisonNote(comparison, root) {
  switch (comparison.state.key) {
    case 'MISSING_BASELINE':
      return (
        '<p>A screenshot was captured, but no human has approved a baseline for this page and ' +
        'viewport, so there is nothing to compare it against. That is the expected result on a ' +
        'fresh checkout. Approving a baseline is a deliberate, separate action; the report never ' +
        'creates or approves one.</p>'
      );
    case 'INTEGRITY':
      return (
        '<p>This comparison cannot be used: the baseline could not be verified, the browser build ' +
        'changed, or the check could not measure the difference. The reason is in the visual finding ' +
        'below; no expected image is shown here because it could not be vouched for.</p>'
      );
    case 'DISABLED':
      return `<p>${escapeHtml(sanitizeText(comparison.message ?? 'Visual comparison is disabled in this configuration.', root))}</p>`;
    case 'IDENTICAL':
      return '<p>The captured screenshot is pixel-identical to the approved baseline under the configured threshold.</p>';
    case 'WITHIN':
      return '<p>Pixels differ, but the difference is inside the configured tolerance. Review it if the change was not expected.</p>';
    case 'DIFFERS':
      return '<p>The screenshot differs from the approved baseline beyond the configured tolerance.</p>';
    case 'SIZE_MISMATCH':
      return '<p>The baseline and the current screenshot have different dimensions, so a pixel comparison was not performed.</p>';
    default:
      return '<p>No comparison result was recorded for this page and viewport.</p>';
  }
}

function renderComparison(comparison, root) {
  const tone = comparison.state.tone;
  const name = `${comparison.pageId} · ${comparison.viewport ?? 'all'}`;
  const altBase = `Approved baseline of ${comparison.pageId} at ${comparison.viewport ?? 'all viewports'}`;
  const altActual = `Captured screenshot of ${comparison.pageId} at ${comparison.viewport ?? 'all viewports'}`;

  const metrics = comparison.metrics.length
    ? `<dl class="metrics">${comparison.metrics
        .map(
          (metric) =>
            `<div><dt>${escapeHtml(metric.label)}</dt><dd${metric.title ? ` title="${escapeHtml(metric.title)}"` : ''}>${escapeHtml(metric.value)}</dd></div>`,
        )
        .join('')}</dl>`
    : '<p class="muted">No comparison metrics were recorded.</p>';

  const controls = `<div class="zoom" role="group" aria-label="Zoom ${escapeHtml(name)}">
      <button type="button" data-zoom="out" aria-label="Zoom out">−</button>
      <button type="button" data-zoom="reset" aria-label="Reset zoom">Fit</button>
      <button type="button" data-zoom="in" aria-label="Zoom in">+</button>
    </div>`;

  const side = `
    <div class="panel panel--side">
      <div class="pair">
        <figure>
          <figcaption>Expected — approved baseline${
            comparison.expected?.baselineRunId
              ? ` <span class="muted">(run ${escapeHtml(comparison.expected.baselineRunId)})</span>`
              : ''
          }</figcaption>
          ${
            comparison.expected?.src
              ? `<div class="zoomable" data-zoomable>${controls}<img src="${escapeHtml(comparison.expected.src)}" alt="${escapeHtml(altBase)}"${comparison.expected.width && comparison.expected.height ? ` width="${escapeHtml(comparison.expected.width)}" height="${escapeHtml(comparison.expected.height)}"` : ''} loading="lazy" decoding="async"></div>`
              : `<p class="missing">${escapeHtml(comparison.expectedProblem ?? 'No approved baseline image is available.')}</p>`
          }
        </figure>
        <figure>
          <figcaption>Actual — this run <span class="muted">(${escapeHtml(comparison.pageId)}, ${escapeHtml(comparison.viewport ?? 'all')})</span></figcaption>
          ${
            comparison.actual
              ? `<div class="zoomable" data-zoomable>${controls}<img src="${escapeHtml(comparison.actual)}" alt="${escapeHtml(altActual)}" loading="lazy" decoding="async"></div>`
              : `<p class="missing">The captured screenshot is missing${comparison.actualRecorded ? ` (recorded path: ${escapeHtml(sanitizeText(comparison.actualRecorded, root))})` : ''}.</p>`
          }
        </figure>
      </div>
    </div>`;

  const overlay = `
    <div class="panel panel--overlay">
      ${
        comparison.expected?.src && comparison.actual && comparison.dimensionsMatch
          ? `<figure>
               <figcaption>Overlay — actual drawn over expected</figcaption>
               <div class="zoomable" data-zoomable>${controls}
                 <div class="overlay" style="--overlay:0.5">
                   <img class="overlay__base" src="${escapeHtml(comparison.expected.src)}" alt="${escapeHtml(altBase)}" loading="lazy" decoding="async">
                   <img class="overlay__top" data-overlay-top src="${escapeHtml(comparison.actual)}" alt="${escapeHtml(altActual)}" loading="lazy" decoding="async">
                 </div>
               </div>
               <div class="slider">
                 <label for="${escapeHtml(comparison.id)}-opacity">Actual image opacity</label>
                 <input type="range" id="${escapeHtml(comparison.id)}-opacity" min="0" max="100" step="5" value="50" data-opacity>
                 <output>50%</output>
               </div>
             </figure>`
          : `<p class="missing">${escapeHtml(
              !comparison.expected?.src
                ? 'No approved baseline image is available to overlay.'
                : !comparison.actual
                  ? 'The captured screenshot is missing.'
                  : 'The images have different dimensions, so an overlay would misrepresent the change.',
            )}</p>`
      }
    </div>`;

  const diff = `
    <div class="panel panel--diff">
      ${
        comparison.diff
          ? `<figure>
               <figcaption>Difference — pixels that differ under the configured threshold</figcaption>
               <div class="zoomable" data-zoomable>${controls}<img src="${escapeHtml(comparison.diff)}" alt="Difference image for ${escapeHtml(name)}" loading="lazy" decoding="async"></div>
             </figure>`
          : `<p class="missing">No difference image was produced for this comparison.</p>`
      }
      <p class="explain">Changed pixels are the pixels whose colour distance exceeds the pixel
      colour threshold listed above, counted by the same pixel comparison that decides the check.
      This is a measurement of rendering, not an understanding of the interface: text reflow,
      font rasterisation, anti-aliasing, scrollbars and animation frames can all change pixels
      without a defect, and a visual difference says nothing about accessibility or meaning.</p>
    </div>`;

  return `
<article class="compare" id="${escapeHtml(comparison.id)}" data-comparison>
  <header class="compare__head">
    <h3>${escapeHtml(name)}</h3>
    <span class="badge badge--${escapeHtml(tone)}">${escapeHtml(comparison.state.label)}</span>
  </header>
  ${comparisonNote(comparison, root)}
  ${metrics}
  <div class="tabs">
    <input class="tabinput tabinput--side" type="radio" name="${escapeHtml(comparison.id)}-mode" id="${escapeHtml(comparison.id)}-side" checked>
    <label class="tablabel" for="${escapeHtml(comparison.id)}-side">Side by side</label>
    <input class="tabinput tabinput--overlay" type="radio" name="${escapeHtml(comparison.id)}-mode" id="${escapeHtml(comparison.id)}-overlay">
    <label class="tablabel" for="${escapeHtml(comparison.id)}-overlay">Overlay</label>
    <input class="tabinput tabinput--diff" type="radio" name="${escapeHtml(comparison.id)}-mode" id="${escapeHtml(comparison.id)}-diff">
    <label class="tablabel" for="${escapeHtml(comparison.id)}-diff">Difference</label>
    <div class="panels">${side}${overlay}${diff}</div>
  </div>
  ${comparison.remediation ? `<p class="remediation"><strong>Suggested fix:</strong> ${escapeHtml(sanitizeText(comparison.remediation, root))}</p>` : ''}
</article>`;
}

function statCard(label, value, tone = null) {
  return `<div class="stat${tone ? ` stat--${tone}` : ''}"><dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value)}</dd></div>`;
}

/**
 * Render the HTML document from a model built by {@link buildViewModel}.
 *
 * @param {object} model
 * @returns {string}
 */
export function renderHtml(model) {
  const { report, projectName } = model;
  const root = report.__root ?? null;
  const summary = model.summary ?? {};
  const status = model.run?.status ?? STATUS.INCONCLUSIVE;
  const strictNote = model.run?.strict ? 'Strict mode: warnings fail the run.' : 'Strict mode: off.';
  const firstRunNote =
    model.firstRun > 0
      ? `<p class="notice">First run: ${model.firstRun} visual ${model.firstRun === 1 ? 'check has' : 'checks have'} no approved baseline. That is expected on a fresh checkout — a baseline is a claim a human makes.</p>`
      : '';

  const checks = [...new Set(report.results.map((result) => result.check))];
  const pages = [...new Set(report.results.map((result) => result.pageId))];

  const filterOptions = (values) =>
    values
      .map((value) => `<option value="${escapeHtml(value)}">${escapeHtml(value)}</option>`)
      .join('');

  const comparisonSummary = model.comparisons.length
    ? `<ul class="plain tight">
         <li>${model.comparisonCounts.compared} of ${model.comparisonCounts.total} page × viewport pairs compared</li>
         <li>${model.comparisonCounts.identical} identical · ${model.comparisonCounts.withinTolerance} within tolerance · ${model.comparisonCounts.differs} beyond tolerance · ${model.comparisonCounts.sizeMismatch} size mismatch</li>
         <li>${model.comparisonCounts.missingBaseline} missing an approved baseline · ${model.comparisonCounts.integrity} untrusted · ${model.comparisonCounts.disabled} disabled · ${model.comparisonCounts.notCompared} without a visual result</li>
       </ul>`
    : '<p class="muted">No page × viewport pairs were verified in this run.</p>';

  const a11ySummary = model.a11y.length
    ? `<ul class="plain tight">${model.a11y
        .map(
          (entry) =>
            `<li><span class="badge badge--${toneFor(entry.status)}">${escapeHtml(labelFor(entry.status))}</span> ${escapeHtml(entry.check)} — ${escapeHtml(sanitizeText(entry.message, root))}</li>`,
        )
        .join('')}</ul>`
    : '<p>No accessibility findings were recorded for the configured checks.</p>';

  const neighbourLinks = [
    model.neighbours?.older
      ? `<a href="${escapeHtml(model.neighbours.older.href)}">Older run ${escapeHtml(model.neighbours.older.id)}</a>`
      : null,
    model.neighbours?.newer
      ? `<a href="${escapeHtml(model.neighbours.newer.href)}">Newer run ${escapeHtml(model.neighbours.newer.id)}</a>`
      : null,
  ].filter(Boolean);

  return `<!doctype html>
<html lang="en" data-report="lunik">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="referrer" content="no-referrer">
<meta name="generator" content="Lunik UI Forge ${escapeHtml(model.tool?.version ?? '')}">
<title>${escapeHtml(projectName)} — Lunik verification report — ${escapeHtml(labelFor(status))}</title>
<style>
:root {
  --bg: #f4f5f7; --surface: #ffffff; --surface-muted: #eef1f5; --border: #e1e5eb;
  --text: #111827; --muted: #5b6475; --accent: #1d4ed8; --accent-subtle: #eaf0fe;
  --success: #15803d; --success-subtle: #e7f6ec; --warning: #a16207; --warning-subtle: #fdf3e0;
  --danger: #b91c1c; --danger-subtle: #fdeaea; --focus: #b45309;
  --skip: #5b6475; --skip-subtle: #eef1f5; --accent-text: #ffffff;
  --radius: 10px; --mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  --sans: system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
}
html[data-theme="dark"] {
  --bg: #0a0f16; --surface: #111823; --surface-muted: #172130; --border: #263141;
  --text: #e9eef6; --muted: #a9b5c7; --accent: #8ab0ff; --accent-subtle: #16253c; --accent-text: #0a1220;
  --success: #4ade80; --success-subtle: #13291c; --warning: #fbbf24; --warning-subtle: #2b2410;
  --danger: #fca5a5; --danger-subtle: #331a1d; --focus: #ffd166;
  --skip: #a9b5c7; --skip-subtle: #172130;
}
@media (prefers-color-scheme: dark) {
  html:not([data-theme="light"]) {
    --bg: #0a0f16; --surface: #111823; --surface-muted: #172130; --border: #263141;
    --text: #e9eef6; --muted: #a9b5c7; --accent: #8ab0ff; --accent-subtle: #16253c; --accent-text: #0a1220;
    --success: #4ade80; --success-subtle: #13291c; --warning: #fbbf24; --warning-subtle: #2b2410;
    --danger: #fca5a5; --danger-subtle: #331a1d; --focus: #ffd166;
    --skip: #a9b5c7; --skip-subtle: #172130;
  }
}
*, *::before, *::after { box-sizing: border-box; }
html { background: var(--bg); color: var(--text); }
body {
  margin: 0 auto; padding: 1.5rem clamp(1rem, 4vw, 3rem) 4rem; max-width: 1240px;
  font: 16px/1.55 var(--sans); background: var(--bg); color: var(--text);
}
h1, h2, h3, h4 { line-height: 1.25; margin: 0 0 .5rem; }
h1 { font-size: clamp(1.4rem, 1rem + 1.6vw, 2rem); }
h2 { font-size: 1.25rem; margin-top: 2.5rem; }
h3 { font-size: 1.05rem; }
h4 { font-size: .95rem; margin-top: .75rem; }
a { color: var(--accent); text-underline-offset: 2px; }
:focus-visible { outline: 3px solid var(--focus); outline-offset: 2px; border-radius: 2px; }
code { font: .85em/1.4 var(--mono); background: var(--surface-muted); padding: .1em .3em; border-radius: 4px; overflow-wrap: anywhere; }
.muted { color: var(--muted); }
.skip-link { position: absolute; left: -9999px; top: 0; background: var(--surface); padding: .5rem 1rem; }
.skip-link:focus { left: .5rem; top: .5rem; z-index: 10; }
.topbar { display: flex; flex-wrap: wrap; gap: .75rem; align-items: center; justify-content: space-between; }
.eyebrow { text-transform: uppercase; letter-spacing: .08em; font-size: .75rem; color: var(--muted); margin: 0; }
.verdict { display: flex; flex-wrap: wrap; gap: .5rem; align-items: center; }
#theme-toggle { font: inherit; font-size: .85rem; padding: .35rem .7rem; border-radius: 999px; border: 1px solid var(--border); background: var(--surface); color: var(--text); cursor: pointer; }
.meta { color: var(--muted); font-size: .85rem; margin: .25rem 0 .75rem; display: flex; flex-wrap: wrap; gap: .25rem; }
.notice { border: 1px solid var(--warning); border-left: 4px solid var(--warning); background: var(--warning-subtle); color: var(--text); padding: .75rem 1rem; border-radius: var(--radius); }
.badge { display: inline-block; font-size: .72rem; font-weight: 700; letter-spacing: .04em; padding: .18em .55em; border-radius: 999px; border: 1px solid transparent; text-transform: uppercase; }
.badge--pass { background: var(--success-subtle); color: var(--success); border-color: var(--success); }
.badge--fail { background: var(--danger-subtle); color: var(--danger); border-color: var(--danger); }
.badge--warn { background: var(--warning-subtle); color: var(--warning); border-color: var(--warning); }
.badge--inconclusive { background: var(--accent-subtle); color: var(--accent); border-color: var(--accent); }
.badge--skip { background: var(--skip-subtle); color: var(--skip); border-color: var(--border); }
.stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: .75rem; margin: 1.25rem 0 0; padding: 0; }
.stat { background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius); padding: .75rem .9rem; }
.stat dt { font-size: .78rem; text-transform: uppercase; letter-spacing: .05em; color: var(--muted); }
.stat dd { margin: .2rem 0 0; font-size: 1.5rem; font-weight: 650; font-variant-numeric: tabular-nums; }
.stat--fail dd { color: var(--danger); }
.stat--warn dd { color: var(--warning); }
.stat--pass dd { color: var(--success); }
.panel-card { background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius); padding: 1rem 1.1rem; margin-top: 1rem; }
.panel-card h3 { margin-top: 0; }
.plain { margin: .25rem 0; padding-left: 1.2rem; }
.plain.tight li { margin: .15rem 0; }
.filters { display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: .75rem; align-items: end; background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius); padding: 1rem; margin: 1rem 0; }
.filters label { display: block; font-size: .8rem; color: var(--muted); }
.filters select, .filters input { width: 100%; margin-top: .25rem; font: inherit; padding: .45rem .5rem; border-radius: 6px; border: 1px solid var(--border); background: var(--bg); color: var(--text); }
.filters button { font: inherit; padding: .5rem .8rem; border-radius: 6px; border: 1px solid var(--border); background: var(--surface-muted); color: var(--text); cursor: pointer; }
.filter-status { font-size: .9rem; color: var(--muted); margin: 0 0 1rem; }
.finding, .compare { background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius); padding: 1rem 1.1rem; margin: 1rem 0; }
.finding__head { display: flex; gap: .6rem; align-items: baseline; flex-wrap: wrap; }
.finding__head h3 { margin: 0; }
.finding__check { font-family: var(--mono); font-size: .85em; color: var(--muted); }
.message { margin: .25rem 0 .5rem; }
.remediation { background: var(--accent-subtle); border-left: 3px solid var(--accent); padding: .5rem .75rem; border-radius: 0 6px 6px 0; }
details.evidence-block { margin-top: .5rem; border-top: 1px dashed var(--border); padding-top: .5rem; }
details.evidence-block summary { cursor: pointer; color: var(--accent); font-size: .9rem; }
dl.evidence { display: grid; grid-template-columns: minmax(120px, max-content) 1fr; gap: .2rem .9rem; font-size: .9rem; margin: .5rem 0; }
dl.evidence dt { font-weight: 600; color: var(--muted); overflow-wrap: anywhere; }
dl.evidence dd { margin: 0; overflow-wrap: anywhere; }
.table-scroll { overflow-x: auto; }
table.evidence, table.elements { border-collapse: collapse; font-size: .85rem; margin: .5rem 0; width: 100%; }
th, td { text-align: left; padding: .3rem .5rem; border-bottom: 1px solid var(--border); vertical-align: top; }
thead th { color: var(--muted); font-size: .75rem; text-transform: uppercase; letter-spacing: .04em; }
.compare__head { display: flex; gap: .6rem; align-items: center; flex-wrap: wrap; }
.metrics { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: .5rem; margin: .75rem 0; padding: .6rem .75rem; background: var(--surface-muted); border-radius: 8px; }
.metrics dt { font-size: .72rem; text-transform: uppercase; letter-spacing: .04em; color: var(--muted); }
.metrics dd { margin: 0; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.tabs { margin-top: .5rem; }
.tabinput { position: absolute; width: 1px; height: 1px; opacity: 0; }
.tablabel { display: inline-block; padding: .4rem .8rem; margin: 0 .25rem .25rem 0; border: 1px solid var(--border); border-radius: 999px; cursor: pointer; font-size: .85rem; background: var(--surface); }
.tabinput:checked + .tablabel { background: var(--accent); color: var(--accent-text); border-color: var(--accent); }
.tabinput:focus-visible + .tablabel { outline: 3px solid var(--focus); outline-offset: 2px; }
.panel { display: none; margin-top: .75rem; }
.tabinput--side:checked ~ .panels > .panel--side,
.tabinput--overlay:checked ~ .panels > .panel--overlay,
.tabinput--diff:checked ~ .panels > .panel--diff { display: block; }
.pair { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 380px), 1fr)); gap: 1rem; align-items: start; }
figure { margin: 0; }
figcaption { font-size: .85rem; color: var(--muted); margin-bottom: .35rem; }
.zoom { display: flex; gap: .25rem; justify-content: flex-end; margin-bottom: .25rem; }
.zoom button { font: inherit; line-height: 1; padding: .3rem .55rem; border: 1px solid var(--border); border-radius: 6px; background: var(--surface-muted); color: var(--text); cursor: pointer; }
.zoomable { overflow: auto; max-height: 70vh; border: 1px solid var(--border); border-radius: 8px; background: var(--surface-muted); }
.zoomable img { display: block; width: calc(var(--zoom, 1) * 100%); max-width: none; height: auto; image-rendering: pixelated; }
.overlay { position: relative; display: block; width: calc(var(--zoom, 1) * 100%); }
.overlay img { display: block; width: 100%; height: auto; }
.overlay__top { position: absolute; inset: 0; opacity: var(--overlay, .5); }
.slider { display: flex; gap: .5rem; align-items: center; margin-top: .5rem; font-size: .85rem; }
.slider input { flex: 1 1 auto; }
.slider output { font-variant-numeric: tabular-nums; min-width: 3.5ch; }
.explain { font-size: .88rem; color: var(--muted); border-left: 3px solid var(--border); padding-left: .75rem; }
.missing { background: var(--warning-subtle); border-left: 3px solid var(--warning); padding: .6rem .75rem; border-radius: 0 6px 6px 0; }
footer { margin-top: 3rem; border-top: 1px solid var(--border); padding-top: 1rem; color: var(--muted); font-size: .85rem; }
[hidden] { display: none !important; }
@media (max-width: 640px) {
  body { padding: 1rem .8rem 3rem; }
  dl.evidence { grid-template-columns: 1fr; }
  dl.evidence dt { margin-top: .4rem; }
  .stat dd { font-size: 1.25rem; }
}
@media (prefers-reduced-motion: reduce) {
  * { transition: none !important; animation: none !important; scroll-behavior: auto !important; }
}
@media print {
  .filters, .zoom, #theme-toggle, .skip-link { display: none !important; }
  .panel { display: block !important; }
  .finding, .compare { break-inside: avoid; }
}
</style>
</head>
<body>
<a class="skip-link" href="#findings">Skip to findings</a>
<header class="topbar">
  <div>
    <p class="eyebrow">Lunik UI Forge · verification report</p>
    <h1>${escapeHtml(projectName)}</h1>
    <p class="meta">
      <span>Run ${escapeHtml(model.runId)}</span><span aria-hidden="true"> · </span>
      <span>Started ${escapeHtml(model.run?.startedAt ?? 'not recorded')}</span><span aria-hidden="true"> · </span>
      <span>Finished ${escapeHtml(model.run?.finishedAt ?? 'not recorded')}</span><span aria-hidden="true"> · </span>
      <span>Duration ${escapeHtml(formatMs(model.run?.durationMs))}</span>
    </p>
    <p class="meta">
      <span>${escapeHtml(model.tool?.name ?? 'lunik-ui-forge')} ${escapeHtml(model.tool?.version ?? '')}</span><span aria-hidden="true"> · </span>
      <span>Node ${escapeHtml(model.environment?.node ?? 'unknown')}</span><span aria-hidden="true"> · </span>
      <span>${escapeHtml(model.environment?.platform ?? '')}/${escapeHtml(model.environment?.arch ?? '')}</span><span aria-hidden="true"> · </span>
      <span>${escapeHtml(model.environment?.browser?.name ?? 'browser')} ${escapeHtml(model.environment?.browser?.version ?? '')}</span><span aria-hidden="true"> · </span>
      <span>colour scheme ${escapeHtml(model.environment?.colorScheme ?? 'not recorded')}</span>
    </p>
  </div>
  <div class="verdict">
    <span class="badge badge--${toneFor(status)}">Result: ${escapeHtml(labelFor(status))}</span>
    ${neighbourLinks.length ? `<span class="meta">${neighbourLinks.join(' · ')}</span>` : ''}
    <button id="theme-toggle" type="button" hidden>Toggle theme</button>
  </div>
</header>

<main>
  <section id="overview" aria-labelledby="overview-heading">
    <h2 id="overview-heading">Overview</h2>
    <p class="meta">${escapeHtml(strictNote)} ${escapeHtml(summary.pass ?? 0)} of ${escapeHtml(summary.total ?? 0)} checks passed. Exit code ${escapeHtml(model.run?.exitCode ?? 'not recorded')}.</p>
    ${firstRunNote}
    <dl class="stats">
      ${statCard('Total checks', String(summary.total ?? 0))}
      ${statCard('Passed', String(summary.pass ?? 0), 'pass')}
      ${statCard('Failed', String(summary.fail ?? 0), 'fail')}
      ${statCard('Warnings', String(summary.warning ?? 0), 'warn')}
      ${statCard('Inconclusive', String(summary.inconclusive ?? 0))}
      ${statCard('Skipped', String(summary.skipped ?? 0))}
    </dl>
  </section>

  <section class="panel-card" aria-labelledby="visual-heading">
    <h3 id="visual-heading">Visual comparison summary</h3>
    ${comparisonSummary}
  </section>

  <section class="panel-card" aria-labelledby="a11y-heading">
    <h3 id="a11y-heading">Accessibility findings</h3>
    ${a11ySummary}
  </section>

  <section class="panel-card" aria-labelledby="viewports-heading">
    <h3 id="viewports-heading">Viewports</h3>
    ${
      model.viewports.length
        ? `<ul class="plain tight">${model.viewports
            .map(
              (viewport) =>
                `<li><code>${escapeHtml(viewport.name)}</code>${viewport.width !== null ? ` — ${escapeHtml(viewport.width)} × ${escapeHtml(viewport.height)}` : ''}</li>`,
            )
            .join('')}</ul>`
        : '<p class="muted">No viewport information was recorded.</p>'
    }
  </section>

  <section id="visual" aria-labelledby="visual-evidence-heading">
    <h2 id="visual-evidence-heading">Visual evidence</h2>
    <p>One comparison per page and viewport, in the order the run produced them. Expected images
    are the approved baselines recorded in <code>baselines/manifest.json</code>; actual images are
    the screenshots captured by this run.</p>
    ${model.comparisons.map((comparison) => renderComparison(comparison, root)).join('\n')}
  </section>

  <section id="findings" aria-labelledby="findings-heading">
    <h2 id="findings-heading">Findings</h2>
    ${
      model.findings.length
        ? `<form class="filters" id="filters" role="search" aria-label="Filter findings">
             <label>Status
               <select id="filter-status-select">
                 <option value="">All statuses</option>
                 <option value="${STATUS.FAIL}">Fail</option>
                 <option value="${STATUS.WARNING}">Warning</option>
                 <option value="${STATUS.INCONCLUSIVE}">Inconclusive</option>
                 <option value="${STATUS.SKIPPED}">Skipped</option>
               </select>
             </label>
             <label>Check
               <select id="filter-check-select">
                 <option value="">All checks</option>
                 ${filterOptions(checks)}
               </select>
             </label>
             <label>Page
               <select id="filter-page-select">
                 <option value="">All pages</option>
                 ${filterOptions(pages)}
               </select>
             </label>
             <label>Search
               <input id="filter-search" type="search" placeholder="Description, selector, check…" autocomplete="off">
             </label>
             <button id="filter-reset" type="reset">Reset filters</button>
           </form>
           <p class="filter-status" id="filter-status" role="status" aria-live="polite">Showing all ${model.findings.length} findings.</p>
           <noscript><p class="notice">Filters need JavaScript. Every finding is listed below.</p></noscript>`
        : '<p>No findings were recorded in this run.</p>'
    }
    <div id="finding-list">
      ${model.findings.map((entry) => renderFinding(entry, root)).join('\n')}
    </div>
  </section>

  ${
    model.passing.length
      ? `<details class="panel-card" id="passing">
           <summary>Passing checks (${model.passing.length})</summary>
           <ul class="plain tight">
             ${model.passing
               .map(
                 (entry) =>
                   `<li><code>${escapeHtml(entry.pageId)}</code> · ${escapeHtml(entry.viewport ?? 'all')} · ${escapeHtml(entry.check)} — ${escapeHtml(sanitizeText(entry.message, root))}</li>`,
               )
               .join('')}
           </ul>
         </details>`
      : ''
  }

  <section id="notes" aria-labelledby="notes-heading">
    <h2 id="notes-heading">How to read this report</h2>
    <ul class="plain">
      <li>Every finding comes from this verification run. Nothing is generated for presentation.</li>
      <li><strong>Warning</strong> findings are measured violations of checks configured with warning
      severity; they do not fail the run unless strict mode is on.</li>
      <li><strong>Inconclusive</strong> means the check ran but could not produce a trustworthy
      answer. It is never a pass.</li>
      <li><strong>Skipped</strong> means the check did not apply or was disabled in the configuration.</li>
      <li>Pixel differences describe rendering. They do not establish that a change is a defect, and
      they say nothing about accessibility or semantics.</li>
      <li>Baselines are human-approved and bound to a SHA-256 fingerprint; this report never creates,
      approves, or edits one.</li>
      <li>This document is a single local HTML file with inline styles and scripts; its images are
      separate files in the same run directory. It opens without a server.</li>
    </ul>
  </section>
</main>

<footer>
  Generated by ${escapeHtml(model.tool?.name ?? 'lunik-ui-forge')} ${escapeHtml(model.tool?.version ?? '')} from
  <code>report.json</code> in the run directory, together with the verification run it describes.
</footer>

<script>
(function () {
  'use strict';
  var root = document.documentElement;
  var toggle = document.getElementById('theme-toggle');
  var media = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;

  function effectiveTheme() {
    return root.getAttribute('data-theme') || (media && media.matches ? 'dark' : 'light');
  }
  if (toggle) {
    toggle.hidden = false;
    toggle.addEventListener('click', function () {
      root.setAttribute('data-theme', effectiveTheme() === 'dark' ? 'light' : 'dark');
    });
  }

  // Filters: hide cards that do not match. No markup is built from data, so
  // nothing here can inject HTML.
  var list = document.getElementById('finding-list');
  var statusSelect = document.getElementById('filter-status-select');
  var checkSelect = document.getElementById('filter-check-select');
  var pageSelect = document.getElementById('filter-page-select');
  var search = document.getElementById('filter-search');
  var statusLine = document.getElementById('filter-status');
  var form = document.getElementById('filters');

  if (list && statusSelect && checkSelect && pageSelect && search) {
    var cards = Array.prototype.slice.call(list.querySelectorAll('[data-finding]'));
    var apply = function () {
      var status = statusSelect.value;
      var check = checkSelect.value;
      var page = pageSelect.value;
      var term = search.value.trim().toLowerCase();
      var shown = 0;
      cards.forEach(function (card) {
        var matches =
          (!status || card.getAttribute('data-status') === status) &&
          (!check || card.getAttribute('data-check') === check) &&
          (!page || card.getAttribute('data-page') === page) &&
          (!term || (card.getAttribute('data-search') || '').indexOf(term) !== -1);
        card.hidden = !matches;
        if (matches) shown += 1;
      });
      if (statusLine) {
        statusLine.textContent =
          shown === cards.length
            ? 'Showing all ' + cards.length + ' findings.'
            : 'Showing ' + shown + ' of ' + cards.length + ' findings.';
      }
    };
    [statusSelect, checkSelect, pageSelect].forEach(function (select) {
      select.addEventListener('change', apply);
    });
    search.addEventListener('input', apply);
    if (form) {
      form.addEventListener('reset', function () {
        window.setTimeout(apply, 0);
      });
    }
  }

  // Zoom: multiplies the rendered width of the screenshot inside its scroll box.
  Array.prototype.forEach.call(document.querySelectorAll('[data-zoomable]'), function (box) {
    var zoom = 1;
    var set = function (value) {
      zoom = Math.min(4, Math.max(0.25, value));
      box.style.setProperty('--zoom', String(zoom));
    };
    Array.prototype.forEach.call(box.querySelectorAll('[data-zoom]'), function (button) {
      button.addEventListener('click', function () {
        var action = button.getAttribute('data-zoom');
        if (action === 'in') set(zoom + 0.25);
        else if (action === 'out') set(zoom - 0.25);
        else set(1);
      });
    });
  });

  // Overlay opacity.
  Array.prototype.forEach.call(document.querySelectorAll('[data-opacity]'), function (slider) {
    var figure = slider.closest('figure');
    var top = figure ? figure.querySelector('[data-overlay-top]') : null;
    var output = figure ? figure.querySelector('output') : null;
    var container = figure ? figure.querySelector('.overlay') : null;
    if (!container) return;
    var update = function () {
      var value = Number(slider.value);
      container.style.setProperty('--overlay', String(value / 100));
      if (output) output.textContent = value + '%';
    };
    slider.addEventListener('input', update);
    update();
  });
})();
</script>
</body>
</html>
`;
}

/**
 * Write the HTML report.
 *
 * @param {object} report report.json object
 * @param {object} options see {@link buildViewModel}
 * @returns {Promise<{file: string, comparisons: number, expected: number}>}
 */
export async function writeHtmlReport(report, options) {
  const model = await buildViewModel(report, options);
  // `renderHtml` needs the root for display-only path scrubbing; it is not
  // serialised, so it cannot leak into the report.
  model.report = { ...report, __root: path.resolve(options.root) };
  const html = renderHtml(model);
  await writeText(options.outFile, html);
  return {
    file: options.outFile,
    comparisons: model.comparisons.length,
    expected: model.comparisons.filter((comparison) => comparison.expected?.src).length,
  };
}
