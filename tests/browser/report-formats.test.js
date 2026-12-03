/**
 * End-to-end tests for the Phase 36 report formats.
 *
 * These drive the real CLI against a real browser, then read the files it wrote.
 * The browser is also used as an independent XML/HTML parser: Playwright's
 * DOMParser is a stricter XML reader than any regex, and loading the report from
 * a `file://` URL with JavaScript disabled is the honest test of "opens locally
 * without a server, readable without JavaScript".
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { cleanupScratch } from '../lib/scratch.js';
import { chromium } from 'playwright';

const PROJECT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const TMP = path.join(PROJECT, 'tests', '.tmp-test');
const REPORTS = 'tests/.tmp-test/reports-formats';
const OUT = 'tests/.tmp-test/report-out';
const CONFIG = 'tests/.tmp-test/config-report-formats.json';

const FAIL_PAGE = {
  id: 'fixture-fail',
  path: '/tests/fixtures/fail/index.html',
  expect: { selectors: ['h1', '[data-metric-card]'] },
  interactions: [
    {
      name: 'opening the panel reveals #panel',
      steps: [{ click: '[data-action="open"]' }, { expectVisible: '#panel' }],
    },
  ],
};

function runCli(args) {
  return spawnSync(process.execPath, ['tools/visual-verify.js', ...args], {
    cwd: PROJECT,
    encoding: 'utf8',
    timeout: 180_000,
  });
}

async function latestReport() {
  return JSON.parse(await readFile(path.join(PROJECT, REPORTS, 'latest.json'), 'utf8'));
}

async function latestRunDir() {
  // report.json has no run id field; the newest run directory is the run just made.
  const entries = await readdir(path.join(PROJECT, REPORTS), { withFileTypes: true });
  const dirs = entries
    .filter((entry) => entry.isDirectory() && /^\d{4}-\d{2}-\d{2}T/.test(entry.name))
    .map((entry) => entry.name)
    .sort();
  assert.ok(dirs.length > 0);
  return dirs[dirs.length - 1];
}

let browser;

before(async () => {
  await mkdir(TMP, { recursive: true });
  await writeFile(
    path.join(PROJECT, CONFIG),
    `${JSON.stringify(
      {
        viewports: [{ name: 'desktop', width: 1440, height: 900 }],
        reportsDir: REPORTS,
        checks: { visual: { enabled: false } },
        pages: [FAIL_PAGE],
      },
      null,
      2,
    )}\n`,
    'utf8',
  );
  browser = await chromium.launch();
});

after(async () => {
  await browser?.close();
  // Deleted after a green run, preserved under artifacts/ci-failure/ after a red one.
  cleanupScratch(path.join(PROJECT, CONFIG), path.join(PROJECT, REPORTS), path.join(PROJECT, OUT));
});

test('a real verification run writes html, junit and sarif reporting the same result', async () => {
  const result = runCli(['--config', CONFIG, '--quiet', '--report', 'all', '--out', OUT]);
  assert.equal(result.status, 1, 'the failing fixture must still exit 1');
  assert.match(result.stdout, /Extra reports:/);
  assert.match(result.stdout, /html\s+tests\/\.tmp-test\/report-out\/report\.html/);
  assert.match(result.stdout, /junit\s+tests\/\.tmp-test\/report-out\/junit\.xml/);
  assert.match(result.stdout, /sarif\s+tests\/\.tmp-test\/report-out\/lunik\.sarif/);

  const report = await latestReport();
  const html = await readFile(path.join(PROJECT, OUT, 'report.html'), 'utf8');
  const xml = await readFile(path.join(PROJECT, OUT, 'junit.xml'), 'utf8');
  const sarif = JSON.parse(await readFile(path.join(PROJECT, OUT, 'lunik.sarif'), 'utf8'));

  // The HTML must reflect the same totals as report.json.
  assert.match(html, new RegExp(`<dt>Total checks<\\/dt><dd>${report.summary.total}<\\/dd>`));
  assert.match(html, new RegExp(`<dt>Failed<\\/dt><dd>${report.summary.fail}<\\/dd>`));
  assert.match(html, /fixture-fail/);
  assert.match(html, /Result: FAIL/);

  // JUnit: parsed by a real XML parser, then checked structurally.
  const page = await browser.newPage();
  const parsed = await page.evaluate((source) => {
    const doc = new DOMParser().parseFromString(source, 'application/xml');
    const suites = Array.from(doc.getElementsByTagName('testsuite'));
    const cases = Array.from(doc.getElementsByTagName('testcase'));
    return {
      parseErrors: doc.getElementsByTagName('parsererror').length,
      root: doc.documentElement.nodeName,
      suites: suites.map((suite) => ({ name: suite.getAttribute('name'), tests: suite.getAttribute('tests') })),
      cases: cases.length,
      failures: doc.getElementsByTagName('failure').length,
      skipped: doc.getElementsByTagName('skipped').length,
      names: cases.map((element) => element.getAttribute('name')),
    };
  }, xml);
  await page.close();

  assert.equal(parsed.parseErrors, 0, 'the JUnit document must be well-formed XML');
  assert.equal(parsed.root, 'testsuites');
  assert.equal(parsed.suites.length, 1);
  assert.equal(parsed.suites[0].name, 'fixture-fail');
  assert.equal(Number(parsed.suites[0].tests), report.summary.total);
  assert.equal(parsed.cases, report.summary.total);
  assert.equal(parsed.failures, report.summary.fail);
  assert.equal(parsed.skipped, report.summary.skipped);
  assert.ok(parsed.names.some((name) => name.startsWith('visual:')));

  // SARIF: valid JSON, correct version, one result per non-passing finding.
  assert.equal(sarif.version, '2.1.0');
  assert.equal(sarif.runs.length, 1);
  const run = sarif.runs[0];
  assert.equal(run.tool.driver.name, 'lunik-ui-forge');
  assert.equal(run.results.length, report.summary.fail + report.summary.warning + report.summary.inconclusive + report.summary.skipped);
  for (const finding of run.results) {
    assert.equal(run.tool.driver.rules[finding.ruleIndex].id, finding.ruleId);
    assert.ok(['none', 'note', 'warning', 'error'].includes(finding.level));
  }
  const contrastResult = run.results.find((finding) => finding.ruleId === 'contrast');
  assert.ok(contrastResult, 'the failing fixture has contrast warnings');
  assert.equal(contrastResult.level, 'warning', 'a warning must never be exported as an error');
  const overflowResult = run.results.find((finding) => finding.ruleId === 'overflow');
  assert.equal(overflowResult.level, 'error');
  assert.equal(overflowResult.ruleId, 'overflow');
});

test('the default run writes report.html and latest.html next to the JSON', async () => {
  const result = runCli(['--config', CONFIG, '--quiet']);
  assert.equal(result.status, 1);

  const runId = await latestRunDir();
  const runHtml = path.join(PROJECT, REPORTS, runId, 'report.html');
  const latestHtml = path.join(PROJECT, REPORTS, 'latest.html');
  assert.ok((await stat(runHtml)).isFile());
  assert.ok((await stat(latestHtml)).isFile());

  // latest.html must reach the same run's images from its own location.
  const latestSource = await readFile(latestHtml, 'utf8');
  assert.match(latestSource, new RegExp(`src="\\./${runId}/screenshots/fixture-fail/desktop\\.png"`));

  const runSource = await readFile(runHtml, 'utf8');
  assert.match(runSource, /src="\.\/screenshots\/fixture-fail\/desktop\.png"/);
});

test('the report opens from file:// and is readable with JavaScript disabled', async () => {
  const runId = await latestRunDir();
  const file = path.join(PROJECT, REPORTS, runId, 'report.html');

  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  await page.goto(pathToFileURL(file).href);

  // The title is the project directory's name (tools/visual-verify.js passes
  // `path.basename(root)` to the reporter). Asserting the literal "Lunik UI Forge"
  // tied this test to one checkout path and failed on every CI runner, whose
  // workspace is .../Lunik-UI-Forge. Compare against the real name instead.
  assert.equal(await page.locator('h1').textContent(), path.basename(PROJECT));
  await assert.doesNotReject(
    page.getByRole('heading', { name: 'Findings', exact: true }).waitFor(),
  );
  // Findings are rendered server-side, not built by script.
  assert.ok((await page.locator('[data-finding]').count()) > 0);
  // The default comparison tab is selected and its panel is visible via CSS.
  await assert.doesNotReject(page.getByText('Side by side', { exact: true }).first().waitFor());
  const screenshot = page.locator('img[src*="screenshots/fixture-fail/desktop.png"]').first();
  assert.ok((await screenshot.evaluate((element) => element.naturalWidth)) > 0, 'the screenshot loads from disk');

  await context.close();
});

test('the severity filter hides non-matching findings', async () => {
  const runId = await latestRunDir();
  const file = path.join(PROJECT, REPORTS, runId, 'report.html');

  const page = await browser.newPage();
  await page.goto(pathToFileURL(file).href);

  const before = await page.locator('[data-finding]:visible').count();
  assert.ok(before > 0);

  await page.selectOption('#filter-status-select', 'warning');
  const warnings = await page.locator('[data-finding]:visible').count();
  assert.ok(warnings > 0, 'the fixture has contrast warnings');
  assert.ok(warnings < before, 'filtering must hide the warnings that are not warnings');
  assert.match(await page.locator('#filter-status').textContent(), /Showing \d+ of \d+ findings\./);

  await page.fill('#filter-search', 'zzzz-no-such-finding');
  assert.equal(await page.locator('[data-finding]:visible').count(), 0);
  assert.match(await page.locator('#filter-status').textContent(), /Showing 0 of/);

  await page.locator('#filter-reset').click();
  await page.waitForFunction(
    () => document.querySelectorAll('[data-finding]:not([hidden])').length > 0,
  );
  assert.equal(await page.locator('[data-finding]:visible').count(), before);

  await page.close();
});
