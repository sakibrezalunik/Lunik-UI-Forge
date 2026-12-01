/**
 * Tests for the interactive HTML report.
 *
 * The report is examined as text plus a real file tree, because that is what it
 * is: one document whose images are sibling files. No browser is needed to check
 * content, escaping, or links, and the assertions deliberately look for raw
 * unescaped markup so an injection regression fails loudly.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { PNG } from 'pngjs';
import { buildReport } from '../../tools/lib/report.js';
import { writeHtmlReport } from '../../tools/lib/reporters/html.js';
import { STATUS } from '../../tools/lib/severity.js';

const RUN_ID = '2026-02-03T04-05-06-789Z';

async function makePng(file, width, height, rgba = [30, 40, 50, 255]) {
  await mkdir(path.dirname(file), { recursive: true });
  const png = new PNG({ width, height });
  for (let i = 0; i < width * height; i += 1) {
    png.data.set(rgba, i * 4);
  }
  await writeFile(file, PNG.sync.write(png));
  return file;
}

async function sha256(file) {
  return createHash('sha256').update(await readFile(file)).digest('hex');
}

function result(overrides) {
  return {
    pageId: 'page-one',
    pageUrl: 'http://127.0.0.1:4000/examples/page-one/index.html',
    viewport: 'desktop',
    viewportSize: { width: 1440, height: 900 },
    check: 'overflow',
    title: 'Horizontal overflow',
    severity: 'error',
    status: STATUS.PASS,
    message: 'No horizontal overflow.',
    evidence: { viewportWidth: 1440, documentWidth: 1440 },
    remediation: null,
    artifacts: null,
    durationMs: 80,
    ...overrides,
  };
}

const VISUAL = result({
  check: 'visual',
  title: 'Visual regressions',
  status: STATUS.FAIL,
  severity: 'error',
  message: '12 px differ (0.120%), above the 0.10% tolerance.',
  remediation: 'If the change is intentional, approve the new baseline deliberately.',
  evidence: {
    baseline: 'page-one/desktop.png',
    diffPixels: 12,
    totalPixels: 10000,
    diffRatio: 0.0012,
    maxDiffRatio: 0.001,
  },
  artifacts: {
    screenshot: `reports/${RUN_ID}/screenshots/page-one/desktop.png`,
    diff: `reports/${RUN_ID}/diffs/page-one/desktop.png`,
  },
});

/**
 * Build a project-shaped fixture: reports/<run>/screenshots/..., diffs/...,
 * baselines/page-one/desktop.png and a report.json object.
 */
async function fixture({
  results = [VISUAL],
  manifest = null,
  withApproval = false,
  createImages = true,
  projectName = 'Northwind',
  pages = ['page-one'],
} = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'lunik-html-'));
  const reportsDir = path.join(root, 'reports');
  const runDir = path.join(reportsDir, RUN_ID);
  const baselinesDir = path.join(root, 'baselines');

  if (createImages) {
    await makePng(path.join(runDir, 'screenshots', 'page-one', 'desktop.png'), 20, 10);
    await makePng(path.join(runDir, 'diffs', 'page-one', 'desktop.png'), 20, 10, [255, 0, 0, 255]);
    await makePng(path.join(baselinesDir, 'page-one', 'desktop.png'), 20, 10);
  }

  const approval = withApproval ? await approvalFor(baselinesDir) : manifest;

  const report = buildReport({
    tool: { name: 'lunik-ui-forge', version: '0.1.0' },
    environment: {
      node: 'v24.0.0',
      platform: 'test',
      arch: 'x64',
      browser: { name: 'chromium', version: '156', channel: null },
      colorScheme: 'light',
    },
    startedAt: '2026-02-03T04:05:06.789Z',
    finishedAt: '2026-02-03T04:05:09.000Z',
    configPath: path.join(root, 'lunik.config.json'),
    pages,
    viewports: ['desktop'],
    results,
  });

  const outFile = path.join(runDir, 'report.html');
  const written = await writeHtmlReport(report, {
    root,
    reportsDir,
    runId: RUN_ID,
    outFile,
    projectName,
    manifest: approval,
    baselinesRoot: baselinesDir,
  });
  const html = await readFile(outFile, 'utf8');
  return { root, reportsDir, runDir, baselinesDir, outFile, written, html, report };
}

async function approvalFor(baselinesDir, overrides = {}) {
  const file = path.join(baselinesDir, 'page-one', 'desktop.png');
  return {
    entries: {
      'page-one/desktop': {
        pageId: 'page-one',
        viewport: 'desktop',
        file: 'page-one/desktop.png',
        sha256: await sha256(file),
        width: 20,
        height: 10,
        approvedAt: '2026-01-01T00:00:00.000Z',
        approvedBy: 'human',
        browserVersion: '156',
        runId: '2026-01-01T00-00-00-000Z',
        config: { pixelThreshold: 0.1 },
        ...overrides,
      },
    },
  };
}

const count = (html, pattern) => (html.match(pattern) ?? []).length;

test('html shows the run summary and overall result', async () => {
  const results = [
    VISUAL,
    result({ check: 'contrast', severity: 'warning', status: STATUS.WARNING, message: 'One row fails.' }),
    result({ check: 'visual', status: STATUS.SKIPPED, message: 'Disabled.' }),
    result({ check: 'overflow' }),
  ];
  const { html, root } = await fixture({ results });
  await rm(root, { recursive: true, force: true });

  assert.match(html, /Report: FAIL|Result: FAIL/);
  assert.match(html, /<dt>Total checks<\/dt><dd>4<\/dd>/);
  assert.match(html, /<dt>Passed<\/dt><dd>1<\/dd>/);
  assert.match(html, /<dt>Failed<\/dt><dd>1<\/dd>/);
  assert.match(html, /<dt>Warnings<\/dt><dd>1<\/dd>/);
  assert.match(html, /<dt>Skipped<\/dt><dd>1<\/dd>/);
  assert.match(html, /Run 2026-02-03T04-05-06-789Z/);
  assert.match(html, /Started 2026-02-03T04:05:06\.789Z/);
  assert.match(html, /Accessibility findings/);
});

test('html lists every finding with filter metadata and a search index', async () => {
  const results = [
    VISUAL,
    result({ check: 'headings', severity: 'warning', status: STATUS.WARNING, message: 'Outline skips h2.' }),
    result({ check: 'overflow' }),
  ];
  const { html, root } = await fixture({ results });
  await rm(root, { recursive: true, force: true });

  assert.equal(count(html, /data-finding(?=[\s>])/g), 2);
  assert.match(html, /data-check="visual" data-page="page-one" data-search="[^"]*12 px differ/);
  assert.match(html, /<option value="visual">visual<\/option>/);
  assert.match(html, /<option value="headings">headings<\/option>/);
  assert.match(html, /<option value="page-one">page-one<\/option>/);
  assert.match(html, /id="filter-search"/);
  assert.match(html, /role="status" aria-live="polite"/);
  assert.match(html, /<noscript><p class="notice">Filters need JavaScript/);
  // Passing checks are available but folded away.
  assert.match(html, /Passing checks \(1\)/);
});

test('html renders expected, actual and difference evidence side by side', async () => {
  const { html, root, baselinesDir } = await fixture({ manifest: null });
  const manifest = await approvalFor(baselinesDir);
  await rm(root, { recursive: true, force: true });

  // The first generation had no manifest: the report must say so.
  assert.match(html, /No approved baseline/);
  assert.doesNotMatch(html, /assets\/expected/);

  // Regenerate with an approval record in a fresh fixture.
  const second = await fixture({ manifest });
  assert.match(second.html, /Expected — approved baseline/);
  assert.match(second.html, /Actual — this run/);
  assert.match(second.html, /Side by side/);
  assert.match(second.html, /Overlay/);
  assert.match(second.html, /Difference/);
  assert.match(second.html, /src="\.\/assets\/expected\/page-one\/desktop\.png"/);
  assert.match(second.html, /src="\.\/screenshots\/page-one\/desktop\.png"/);
  assert.match(second.html, /src="\.\/diffs\/page-one\/desktop\.png"/);
  assert.match(second.html, /<dt>Changed pixels<\/dt><dd>12<\/dd>/);
  assert.match(second.html, /<dt>Pixels compared<\/dt><dd>10,000<\/dd>/);
  assert.match(second.html, /<dt>Difference<\/dt><dd>0\.120%<\/dd>/);
  assert.match(second.html, /<dt>Tolerance<\/dt><dd>0\.100%<\/dd>/);
  assert.match(second.html, /<dt>Pixel colour threshold<\/dt><dd>0\.1<\/dd>/);
  assert.equal(second.written.expected, 1);

  const copied = path.join(second.reportsDir, RUN_ID, 'assets', 'expected', 'page-one', 'desktop.png');
  assert.ok((await stat(copied)).isFile(), 'the approved baseline is copied once into the run assets');

  await rm(second.root, { recursive: true, force: true });
});

test('html reports a missing screenshot instead of a broken image', async () => {
  const { html, root } = await fixture({ createImages: false });
  await rm(root, { recursive: true, force: true });

  assert.doesNotMatch(html, /src="\.\/screenshots/);
  assert.match(html, /The captured screenshot is missing/);
  assert.match(html, /recorded path: reports\/2026-02-03T04-05-06-789Z\/screenshots\/page-one\/desktop\.png/);
});

test('html does not present a baseline whose hash no longer matches', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'lunik-html-bad-'));
  const reportsDir = path.join(root, 'reports');
  const runDir = path.join(reportsDir, RUN_ID);
  const baselinesDir = path.join(root, 'baselines');
  await makePng(path.join(runDir, 'screenshots', 'page-one', 'desktop.png'), 20, 10);
  await makePng(path.join(runDir, 'diffs', 'page-one', 'desktop.png'), 20, 10, [255, 0, 0, 255]);
  await makePng(path.join(baselinesDir, 'page-one', 'desktop.png'), 20, 10);

  const manifest = {
    entries: {
      'page-one/desktop': {
        file: 'page-one/desktop.png',
        sha256: 'f'.repeat(64),
        runId: '2026-01-01T00-00-00-000Z',
      },
    },
  };

  await writeHtmlReport(
    buildReport({
      tool: { name: 'lunik-ui-forge', version: '0.1.0' },
      environment: { node: 'v24', platform: 'test', arch: 'x64', browser: { name: 'chromium', version: '1' } },
      startedAt: '2026-02-03T04:05:06.789Z',
      finishedAt: '2026-02-03T04:05:09.000Z',
      configPath: path.join(root, 'lunik.config.json'),
      pages: ['page-one'],
      viewports: ['desktop'],
      results: [VISUAL],
    }),
    {
      root,
      reportsDir,
      runId: RUN_ID,
      outFile: path.join(runDir, 'report.html'),
      projectName: 'Northwind',
      manifest,
      baselinesRoot: baselinesDir,
    },
  );

  const html = await readFile(path.join(runDir, 'report.html'), 'utf8');
  assert.match(html, /Comparison not usable/);
  assert.doesNotMatch(html, /assets\/expected/);
  assert.match(html, /does not match the SHA-256 recorded at approval time/);
  await rm(root, { recursive: true, force: true });
});

test('html escapes finding content and never emits raw markup from a page', async () => {
  const attack = result({
    status: STATUS.FAIL,
    message: '<img src=x onerror="alert(1)"> & </article><script>alert(2)</script>',
    remediation: '</script><script>alert(3)</script>',
    evidence: { selector: 'div[data-x="<b>bold</b>"]', note: '<svg onload=alert(4)>' },
  });
  const { html, root } = await fixture({ results: [attack] });
  await rm(root, { recursive: true, force: true });

  assert.doesNotMatch(html, /<img src=x onerror/);
  assert.doesNotMatch(html, /<script>alert\(2\)<\/script>/);
  assert.doesNotMatch(html, /<svg onload=/);
  assert.match(html, /&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt;/);
  assert.match(html, /&lt;\/article&gt;&lt;script&gt;alert\(2\)&lt;\/script&gt;/);
  // Exactly one script element: the report's own, with no injected sibling.
  assert.equal(count(html, /<script/g), 1);
});

test('html is keyboard operable and responsive without positive tabindex', async () => {
  const { html, root } = await fixture({ withApproval: true });
  await rm(root, { recursive: true, force: true });

  assert.match(html, /<html lang="en"/);
  assert.match(html, /<meta name="viewport" content="width=device-width, initial-scale=1">/);
  assert.match(html, /class="skip-link" href="#findings"/);
  assert.match(html, /\.skip-link:focus/);
  assert.match(html, /:focus-visible \{ outline: 3px solid/);
  assert.match(html, /@media \(max-width: 640px\)/);
  assert.match(html, /@media \(prefers-reduced-motion: reduce\)/);
  assert.match(html, /type="radio"/);
  assert.match(html, /type="range"/);
  assert.doesNotMatch(html, /tabindex="[1-9]/);
});

test('html keeps absolute project paths out of the document', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'lunik-html-paths-'));
  const reportsDir = path.join(root, 'reports');
  const runDir = path.join(reportsDir, RUN_ID);
  await makePng(path.join(runDir, 'screenshots', 'page-one', 'desktop.png'), 4, 4);

  const leaky = result({
    status: STATUS.FAIL,
    message: `Missing baseline at ${path.join(root, 'baselines', 'page-one', 'desktop.png')}`,
    evidence: { expectedBaseline: path.join(root, 'baselines', 'page-one', 'desktop.png') },
  });

  await writeHtmlReport(
    buildReport({
      tool: { name: 'lunik-ui-forge', version: '0.1.0' },
      environment: { node: 'v24', platform: 'test', arch: 'x64', browser: { name: 'chromium', version: '1' } },
      startedAt: '2026-02-03T04:05:06.789Z',
      finishedAt: '2026-02-03T04:05:09.000Z',
      configPath: path.join(root, 'lunik.config.json'),
      pages: ['page-one'],
      viewports: ['desktop'],
      results: [leaky],
    }),
    {
      root,
      reportsDir,
      runId: RUN_ID,
      outFile: path.join(runDir, 'report.html'),
      projectName: 'Northwind',
      manifest: null,
      baselinesRoot: path.join(root, 'baselines'),
    },
  );

  const html = await readFile(path.join(runDir, 'report.html'), 'utf8');
  assert.ok(!html.includes(root), 'the absolute project root must not be rendered');
  const normalized = html.replace(/\\/g, '/');
  assert.match(normalized, /\.\/baselines\/page-one\/desktop\.png/);
  await rm(root, { recursive: true, force: true });
});

test('html caps very large evidence lists', async () => {
  const big = result({
    status: STATUS.FAIL,
    evidence: { items: Array.from({ length: 100 }, (_, index) => ({ selector: `#item-${index}` })) },
  });
  const { html, root } = await fixture({ results: [big] });
  await rm(root, { recursive: true, force: true });

  assert.match(html, /Showing 25 of 100 entries\./);
  assert.match(html, /#item-0/);
  assert.match(html, /#item-24/);
  assert.doesNotMatch(html, /#item-99/);
});

test('html output is stable for the same report and project', async () => {
  const first = await fixture({ manifest: null });
  const firstHtml = first.html;
  await writeHtmlReport(first.report, {
    root: first.root,
    reportsDir: first.reportsDir,
    runId: RUN_ID,
    outFile: first.outFile,
    projectName: 'Northwind',
    manifest: null,
    baselinesRoot: first.baselinesDir,
  });
  const secondHtml = await readFile(first.outFile, 'utf8');
  await rm(first.root, { recursive: true, force: true });

  assert.equal(firstHtml, secondHtml);
});
