/**
 * Report format orchestration.
 *
 * One verification run already produces `report.json` and `report.md`. This
 * module turns the same in-memory report into the optional deliverables:
 *
 *   report.html   interactive report (default)
 *   junit.xml     JUnit XML for CI test reporters
 *   lunik.sarif   SARIF 2.1.0 for code scanning and code review tools
 *
 * Nothing here re-runs a check, edits a baseline, or deletes an existing file.
 * Writes go to explicit paths inside the run directory (or `--out`), and a
 * previous report is only replaced by a newer report of the same name.
 */
import path from 'node:path';
import { readManifest } from '../baseline.js';
import { ensureDir, toPosix, writeText } from '../fs-utils.js';
import { writeHtmlReport } from './html.js';
import { buildJunitXml } from './junit.js';
import { buildSarif } from './sarif.js';

/** Formats a caller may request, in the order they are written. */
export const FORMATS = Object.freeze(['html', 'junit', 'sarif']);

/** File names written into the run directory (or `--out`). */
export const FORMAT_FILES = Object.freeze({
  html: 'report.html',
  junit: 'junit.xml',
  sarif: 'lunik.sarif',
});

/**
 * Parse `--report` values.
 *
 * `--report all` expands to every format, `--report none` to none, and repeated
 * flags or comma-separated lists are accepted so both
 * `--report html --report sarif` and `--report html,sarif` work.
 *
 * @param {string[]} values raw flag values
 * @returns {{formats: string[], unknown: string[]}}
 */
export function parseFormats(values) {
  if (values.length === 0) return { formats: ['html'], unknown: [] };

  const requested = values
    .flatMap((value) => String(value).split(','))
    .map((value) => value.trim().toLowerCase())
    .filter((value) => value !== '');

  const formats = [];
  const unknown = [];
  let none = false;

  for (const value of requested) {
    if (value === 'all') {
      for (const format of FORMATS) if (!formats.includes(format)) formats.push(format);
      continue;
    }
    if (value === 'none') {
      none = true;
      continue;
    }
    if (!FORMATS.includes(value)) {
      unknown.push(value);
      continue;
    }
    if (!formats.includes(value)) formats.push(value);
  }

  if (none) return { formats: [], unknown };
  return { formats, unknown };
}

function relativeTo(root, target) {
  return toPosix(path.relative(root, target));
}

/**
 * Write the requested formats for a completed verification run.
 *
 * @param {object} report report.json object
 * @param {object} options
 * @param {string[]} options.formats formats from {@link parseFormats}
 * @param {string} options.root absolute project root
 * @param {string} options.reportsDir absolute reports directory
 * @param {string} options.runId
 * @param {string} options.projectName
 * @param {string} [options.outDir] absolute directory overriding the run directory
 * @param {string} [options.baselinesDir] absolute baselines directory
 * @returns {Promise<{written: Array<{format: string, file: string}>, latestHtml: string|null, comparisons: number|null}>}
 */
export async function writeReportFormats(report, options) {
  const {
    formats,
    root,
    reportsDir,
    runId,
    projectName,
    outDir = null,
    baselinesDir = null,
  } = options;

  if (!Array.isArray(formats) || formats.length === 0) {
    return { written: [], latestHtml: null, comparisons: null };
  }

  const runDir = path.join(reportsDir, runId);
  const targetDir = outDir ?? runDir;
  await ensureDir(targetDir);

  const written = [];
  let comparisons = null;
  let latestHtml = null;

  if (formats.includes('html')) {
    let manifest = null;
    if (baselinesDir) {
      // Already validated once by the runner before any check ran; reading it
      // again here keeps the export honest about which baseline is approved.
      manifest = await readManifest(baselinesDir);
    }

    const outFile = path.join(targetDir, FORMAT_FILES.html);
    const result = await writeHtmlReport(report, {
      root,
      reportsDir,
      runId,
      outFile,
      projectName,
      manifest,
      baselinesRoot: baselinesDir,
    });
    comparisons = result.comparisons;
    written.push({ format: 'html', file: outFile });

    if (!outDir) {
      // `latest.html` is a convenience pointer for humans; it is rendered for its
      // own location so its image links resolve without a server or a symlink.
      const latestFile = path.join(reportsDir, 'latest.html');
      await writeHtmlReport(report, {
        root,
        reportsDir,
        runId,
        outFile: latestFile,
        projectName,
        manifest,
        baselinesRoot: baselinesDir,
      });
      latestHtml = latestFile;
    }
  }

  if (formats.includes('junit')) {
    const file = path.join(targetDir, FORMAT_FILES.junit);
    await writeText(
      file,
      buildJunitXml(report, { name: projectName, packageName: report.tool?.name, runId }),
    );
    written.push({ format: 'junit', file });
  }

  if (formats.includes('sarif')) {
    const file = path.join(targetDir, FORMAT_FILES.sarif);
    const sarif = buildSarif(report, {
      runId,
      name: report.tool?.name,
      version: report.tool?.version,
    });
    await writeText(file, `${JSON.stringify(sarif, null, 2)}\n`);
    written.push({ format: 'sarif', file });
  }

  return {
    written: written.map((entry) => ({ ...entry, relative: relativeTo(root, entry.file) })),
    latestHtml: latestHtml ? relativeTo(root, latestHtml) : null,
    comparisons,
  };
}
