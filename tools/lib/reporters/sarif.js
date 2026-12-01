/**
 * SARIF 2.1.0 export.
 *
 * Only findings the project actually produced are exported: one rule per check
 * that appears in the report, one result per non-passing (and skipped) result.
 *
 * Rules that are followed literally here:
 *  - Warnings stay warnings. A `warning`-severity violation is level `warning`;
 *    only a `fail` result is level `error`.
 *  - No invented source locations. A physical location is emitted only when the
 *    page URL is a loopback URL served by this project, in which case the served
 *    path is the artifact URI. No line or column is ever written, because the
 *    checks interrogate a live DOM, not a source file.
 *  - Elements are logical locations (`kind: "element"`), which is what SARIF
 *    offers for a CSS selector, rather than fake physical coordinates.
 *  - WCAG references come from the check's own evidence when present, otherwise
 *    from the documented mapping below.
 *  - Absolute filesystem paths are never emitted: artifacts are project-relative
 *    URIs, and no `originalUriBaseIds` entry is produced.
 */
import { createHash } from 'node:crypto';
import { STATUS } from '../severity.js';
import { collectElements } from './common.js';

const SARIF_SCHEMA =
  'https://docs.oasis-open.org/sarif/sarif/v2.1.0/cs01/schemas/sarif-schema-2.1.0.json';
const SARIF_VERSION = '2.1.0';
const REPOSITORY_URL = 'https://github.com/sakibrezalunik/Lunik-UI-Forge';

const WCAG_URLS = {
  '1.3.1': 'https://www.w3.org/WAI/WCAG22/Understanding/info-and-relationships',
  '1.4.3': 'https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum',
  '1.4.10': 'https://www.w3.org/WAI/WCAG22/Understanding/reflow',
  '1.4.11': 'https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast',
  '2.1.1': 'https://www.w3.org/WAI/WCAG22/Understanding/keyboard',
  '2.4.1': 'https://www.w3.org/WAI/WCAG22/Understanding/bypass-blocks',
  '2.4.2': 'https://www.w3.org/WAI/WCAG22/Understanding/page-titled',
  '2.4.7': 'https://www.w3.org/WAI/WCAG22/Understanding/focus-visible',
  '2.4.11': 'https://www.w3.org/WAI/WCAG22/Understanding/focus-not-obscured-minimum',
  '2.4.13': 'https://www.w3.org/WAI/WCAG22/Understanding/focus-appearance',
  '2.5.3': 'https://www.w3.org/WAI/WCAG22/Understanding/label-in-name',
  '2.5.8': 'https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum',
  '3.1.1': 'https://www.w3.org/WAI/WCAG22/Understanding/language-of-page',
  '3.3.2': 'https://www.w3.org/WAI/WCAG22/Understanding/labels-or-instructions',
  '4.1.2': 'https://www.w3.org/WAI/WCAG22/Understanding/name-role-value',
};

/**
 * Static rule metadata. `wcag` lists the success criteria the check measures or
 * directly relates to; it is not a conformance claim, and a result's own
 * evidence overrides it when the check reported something more specific.
 */
const RULES = {
  console: {
    name: 'ConsoleExceptions',
    shortDescription: 'Uncaught exceptions and console errors raised by the page',
    fullDescription:
      'The page raised an uncaught exception or wrote to console.error while it was loaded and interacted with.',
    wcag: [],
  },
  network: {
    name: 'NetworkRequests',
    shortDescription: 'Failed requests and error HTTP statuses',
    fullDescription:
      'A request made while the page was observed failed, returned an error status, or never received a response within the configured observation window.',
    wcag: [],
  },
  overflow: {
    name: 'HorizontalOverflow',
    shortDescription: 'Content wider than the viewport',
    fullDescription:
      'The document is wider than the viewport at the configured size, so content requires horizontal scrolling.',
    wcag: ['1.4.10'],
  },
  a11yNames: {
    name: 'AccessibleNames',
    shortDescription: 'Controls and images without an accessible name',
    fullDescription:
      'A control, link, or image has no accessible name computed from its label, aria attributes, or content.',
    wcag: ['4.1.2'],
  },
  labels: {
    name: 'FormLabels',
    shortDescription: 'Form controls without a label',
    fullDescription:
      'A form control has no associated label, and no aria-label, aria-labelledby or title alternative.',
    wcag: ['3.3.2', '4.1.2'],
  },
  contrast: {
    name: 'TextContrast',
    shortDescription: 'Text contrast below the WCAG AA ratio',
    fullDescription:
      'Measured text foreground and background colours fall below 4.5:1 for normal text or 3:1 for large text.',
    wcag: ['1.4.3'],
  },
  nonTextContrast: {
    name: 'NonTextContrast',
    shortDescription: 'Control, border and icon contrast below 3:1',
    fullDescription:
      'Measured boundaries, states, or graphical objects fall below the 3:1 minimum for non-text contrast.',
    wcag: ['1.4.11'],
  },
  focusVisible: {
    name: 'FocusVisible',
    shortDescription: 'Missing, obscured, or low-contrast keyboard focus indicators',
    fullDescription:
      'A keyboard tab stop has no visible focus indicator, an obscured indicator, or an indicator below the configured thickness or contrast.',
    wcag: ['2.4.7', '2.4.11', '2.4.13'],
  },
  headings: {
    name: 'HeadingStructure',
    shortDescription: 'Heading outline problems',
    fullDescription:
      'The heading outline has no level-one heading, multiple level-one headings, skipped levels, or empty headings.',
    wcag: ['1.3.1'],
  },
  landmarks: {
    name: 'LandmarkStructure',
    shortDescription: 'Missing, duplicate, or unnamed landmarks',
    fullDescription:
      'Required regions are missing, a landmark type appears more than once without a distinguishing name, or a landmark has no accessible name.',
    wcag: ['1.3.1', '2.4.1'],
  },
  documentMeta: {
    name: 'DocumentMetadata',
    shortDescription: 'Title, language, and viewport metadata',
    fullDescription:
      'The document title or language metadata is missing or placeholder-looking, or the viewport metadata prevents zooming.',
    wcag: ['2.4.2', '3.1.1'],
  },
  keyboardSemantics: {
    name: 'KeyboardSemantics',
    shortDescription: 'Keyboard reachability and role semantics',
    fullDescription:
      'An interactive element is unreachable or unusable from the keyboard, a hidden element still takes focus, a role is invalid for its element, or the accessible name does not contain the visible label.',
    wcag: ['2.1.1', '4.1.2', '2.5.3'],
  },
  targetSize: {
    name: 'TargetSize',
    shortDescription: 'Pointer targets below the minimum size',
    fullDescription:
      'A pointer target is smaller than the configured minimum and is not exempt by spacing, inline usage, or another documented exception.',
    wcag: ['2.5.8'],
  },
  links: {
    name: 'Links',
    shortDescription: 'Broken links and placeholder destinations',
    fullDescription:
      'A link target does not exist, an in-page fragment has no matching element, or a link is a placeholder destination.',
    wcag: [],
  },
  elements: {
    name: 'ExpectedElements',
    shortDescription: 'Expected elements missing, invisible, or with wrong text',
    fullDescription:
      'A selector declared in the page configuration is missing, invisible, or renders text other than the expected text.',
    wcag: [],
  },
  interactions: {
    name: 'InteractionFlows',
    shortDescription: 'Declared interaction flows that did not complete',
    fullDescription:
      'A configured interaction step did not produce the expected visibility, text, or element count.',
    wcag: [],
  },
  visual: {
    name: 'VisualRegression',
    shortDescription: 'Screenshot differs from the approved baseline',
    fullDescription:
      'The captured screenshot differs from the human-approved baseline beyond the configured tolerance, or no approved baseline exists yet.',
    wcag: [],
  },
  navigation: {
    name: 'PageNavigation',
    shortDescription: 'The page could not be loaded',
    fullDescription: 'Navigation returned no response, an error status, or failed outright.',
    wcag: [],
  },
};

/** Level for a result. Warnings never become errors. */
export function sarifLevel(result) {
  if (result.status === STATUS.INCONCLUSIVE) return 'note';
  if (result.status === STATUS.SKIPPED) return 'none';
  if (result.status === STATUS.FAIL) {
    return result.severity === 'warning' ? 'warning' : 'error';
  }
  if (result.status === STATUS.WARNING) return 'warning';
  return 'note';
}

function sarifKind(result) {
  if (result.status === STATUS.INCONCLUSIVE) return 'review';
  if (result.status === STATUS.SKIPPED) return 'notApplicable';
  return 'fail';
}

/**
 * A source artifact for the page, only when the URL is loopback and therefore
 * provably served from this project's root.
 *
 * @returns {{uri: string}|null}
 */
export function artifactLocationFor(pageUrl) {
  if (typeof pageUrl !== 'string') return null;
  let url;
  try {
    url = new URL(pageUrl);
  } catch {
    return null;
  }
  if (!['127.0.0.1', 'localhost', '::1', '[::1]'].includes(url.hostname)) return null;
  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    pathname = url.pathname;
  }
  const relative = pathname.replace(/^\/+/, '');
  if (relative === '') return null;
  return { uri: relative };
}

/** WCAG criteria for a result: the check's own evidence wins over the table. */
export function wcagFor(result, rule) {
  const reported = result.evidence?.wcag;
  if (typeof reported === 'string' && reported.trim() !== '') return [reported.trim()];
  if (Array.isArray(reported)) {
    const values = reported.filter((entry) => typeof entry === 'string' && entry.trim() !== '');
    if (values.length > 0) return values.map((entry) => entry.trim());
  }
  return rule?.wcag ?? [];
}

function helpUriFor(criteria) {
  for (const criterion of criteria) {
    const match = /^\s*(\d+(?:\.\d+)+)/.exec(criterion);
    if (match && WCAG_URLS[match[1]]) return WCAG_URLS[match[1]];
  }
  return undefined;
}

function fingerprintFor(result) {
  const stable = [result.pageId, result.viewport, result.check, result.message]
    .map((part) => String(part ?? ''))
    .join('|');
  return { 'lunikFinding/v1': createHash('sha256').update(stable).digest('hex').slice(0, 40) };
}

function ruleFor(checkId) {
  const known = RULES[checkId];
  if (!known) {
    return {
      id: checkId,
      name: checkId,
      shortDescription: { text: `Findings from the ${checkId} check` },
      defaultConfiguration: { level: 'warning' },
      properties: { tags: ['ui-quality'] },
    };
  }

  const criteria = known.wcag;
  const rule = {
    id: checkId,
    name: known.name,
    shortDescription: { text: known.shortDescription },
    fullDescription: { text: known.fullDescription },
    defaultConfiguration: { level: 'error' },
    help: {
      text: known.fullDescription,
      markdown: `${known.fullDescription}\n\nRun \`node tools/visual-verify.js --help\` for the reporting options.`,
    },
    properties: {
      tags: ['ui-quality', ...criteria.map((entry) => `wcag-${entry}`)],
    },
  };
  const helpUri = helpUriFor(criteria);
  if (helpUri) rule.helpUri = helpUri;
  if (criteria.length > 0) rule.properties.wcag = criteria;
  return rule;
}

/**
 * Build a SARIF 2.1.0 log for the non-passing findings in a report.
 *
 * @param {object} report report.json object
 * @param {{runId?: string|null, name?: string, version?: string, informationUri?: string}} [options]
 * @returns {object} SARIF log
 */
export function buildSarif(report, options = {}) {
  const results = Array.isArray(report.results) ? report.results : [];
  const exported = results.filter(
    (result) => result.status !== STATUS.PASS && result.status !== undefined,
  );

  const checkOrder = [];
  for (const result of exported) {
    if (!checkOrder.includes(result.check)) checkOrder.push(result.check);
  }
  // A rule for every check in the report, so a clean run still documents its
  // ruleset rather than returning an empty `rules` array.
  for (const result of results) {
    if (result.check && !checkOrder.includes(result.check)) checkOrder.push(result.check);
  }

  const rules = checkOrder.map(ruleFor);
  const ruleIndex = new Map(rules.map((rule, index) => [rule.id, index]));

  const artifacts = new Map();
  const addArtifact = (uri, description) => {
    if (typeof uri !== 'string' || uri === '' || uri.includes('://') || /^[A-Za-z]:/.test(uri)) {
      return;
    }
    const normalized = uri.replace(/\\/g, '/');
    if (!artifacts.has(normalized)) artifacts.set(normalized, { location: { uri: normalized }, description });
  };

  const sarifResults = exported.map((result) => {
    const rule = rules[ruleIndex.get(result.check)];
    const criteria = wcagFor(result, RULES[result.check]);
    const elements = collectElements(result.evidence);
    const location = artifactLocationFor(result.pageUrl);

    const output = {
      ruleId: result.check,
      ruleIndex: ruleIndex.get(result.check),
      kind: sarifKind(result),
      level: sarifLevel(result),
      message: { text: result.message ?? `${result.title ?? result.check} reported a finding.` },
      partialFingerprints: fingerprintFor(result),
      properties: {
        check: result.check,
        status: result.status,
        severity: result.severity,
        pageId: result.pageId,
        viewport: result.viewport,
        viewportSize: result.viewportSize,
        title: result.title,
        // Automated measurement is the default for every check; a check that
        // says it also needs a human says so in `confidence`.
        detection: 'automated',
      },
    };

    if (typeof result.evidence?.confidence === 'string') {
      output.properties.confidence = result.evidence.confidence;
      if (/manual|review|judgement|judgment/i.test(result.evidence.confidence)) {
        output.properties.requiresManualReview = true;
      }
    }
    if (result.remediation) output.properties.remediation = result.remediation;
    if (criteria.length > 0) output.properties.wcag = criteria;

    const evidence = result.evidence;
    if (evidence && typeof evidence === 'object') {
      if (typeof evidence.diffPixels === 'number') output.properties.diffPixels = evidence.diffPixels;
      if (typeof evidence.totalPixels === 'number') output.properties.totalPixels = evidence.totalPixels;
      if (typeof evidence.diffRatio === 'number') output.properties.diffRatio = evidence.diffRatio;
      if (typeof evidence.maxDiffRatio === 'number') output.properties.maxDiffRatio = evidence.maxDiffRatio;
    }

    if (location) {
      output.locations = [{ physicalLocation: { artifactLocation: location } }];
    }
    if (elements.length > 0) {
      output.logicalLocations = elements.map((element) => {
        const entry = { name: element.selector, fullyQualifiedName: element.selector, kind: 'element' };
        if (element.text) entry.decoratedName = element.text;
        return entry;
      });
      const [first, ...rest] = elements;
      if (rest.length > 0) {
        output.relatedLocations = rest.slice(0, 24).map((element, index) => ({
          id: index + 2,
          message: { text: element.reason ?? element.text ?? `Element ${element.selector}` },
          logicalLocations: [
            { name: element.selector, fullyQualifiedName: element.selector, kind: 'element' },
          ],
        }));
      }
      if (first.reason) output.properties.elementFinding = first.reason;
    }

    if (result.artifacts && typeof result.artifacts === 'object') {
      const evidenceUris = [];
      for (const [key, value] of Object.entries(result.artifacts)) {
        if (typeof value !== 'string') continue;
        if (/^[A-Za-z]:/.test(value) || value.startsWith('/')) continue;
        addArtifact(value, `Lunik UI Forge ${key} image`);
        evidenceUris.push(value.replace(/\\/g, '/'));
      }
      if (evidenceUris.length > 0) output.properties.evidence = evidenceUris;
    }

    return output;
  });

  const summary = report.summary ?? {};
  const exitCode = typeof report.run?.exitCode === 'number' ? report.run.exitCode : undefined;

  const run = {
    tool: {
      driver: {
        name: options.name ?? report.tool?.name ?? 'lunik-ui-forge',
        fullName: 'Lunik UI Forge',
        version: options.version ?? report.tool?.version ?? '0.0.0',
        informationUri: options.informationUri ?? REPOSITORY_URL,
        rules,
      },
    },
    invocations: [
      {
        executionSuccessful: report.run?.status === STATUS.PASS || report.run?.status === STATUS.WARNING,
        ...(report.run?.startedAt ? { startTimeUtc: report.run.startedAt } : {}),
        ...(report.run?.finishedAt ? { endTimeUtc: report.run.finishedAt } : {}),
        ...(exitCode === undefined ? {} : { exitCode }),
        ...(options.runId ? { properties: { runId: options.runId } } : {}),
      },
    ],
    results: sarifResults,
    properties: {
      reportSchemaVersion: report.schemaVersion ?? null,
      status: report.run?.status ?? null,
      strict: report.run?.strict === true,
      summary: {
        total: summary.total ?? results.length,
        pass: summary.pass ?? 0,
        fail: summary.fail ?? 0,
        warning: summary.warning ?? 0,
        inconclusive: summary.inconclusive ?? 0,
        skipped: summary.skipped ?? 0,
      },
      viewports: report.config?.viewports ?? [],
    },
  };

  if (artifacts.size > 0) {
    run.artifacts = [...artifacts.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([uri, artifact]) => ({
        location: artifact.location,
        description: { text: artifact.description },
      }));
  }

  return {
    $schema: SARIF_SCHEMA,
    version: SARIF_VERSION,
    runs: [run],
  };
}
