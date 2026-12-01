export const id = 'documentMeta';
export const title = 'Document title and language';

/**
 * Document-level metadata, read from the rendered document rather than the
 * source file, because the title and lang can be changed by script.
 *
 *   **violations** are AC-level requirements:
 *     - 2.4.2 Page Titled — a missing or empty <title>;
 *     - 3.1.1 Language of Page — a missing or empty `lang` on <html>.
 *
 *   **advisories** are hygiene, not WCAG failures: a placeholder-looking title,
 *   a `lang` value that is not a plausible BCP-47 tag, and a missing
 *   `<meta charset>` or viewport declaration.
 *
 * A `lang` value can be syntactically valid and semantically wrong. This check
 * cannot detect that, and says so rather than implying it verified the language.
 */

const PLACEHOLDER_TITLES = /^(untitled|document|new page|todo|page|test|app)$/i;
const LANG_TAG = /^[a-z]{2,3}(-[a-z0-9]{2,8})*$/i;

async function measure(page) {
  return page.evaluate(() => {
    const charset = document.querySelector('meta[charset]');
    const httpEquiv = document.querySelector('meta[http-equiv="content-type" i]');
    const viewport = document.querySelector('meta[name="viewport" i]');
    const lang = document.documentElement.getAttribute('lang');
    const firstHeading = document.querySelector('h1');
    return {
      title: document.title ?? '',
      rawTitleElement: document.querySelector('title') !== null,
      lang,
      langAttributeExists: document.documentElement.hasAttribute('lang'),
      langIsOnHtml: true,
      characterSet: document.characterSet ?? null,
      charsetDeclared: charset !== null || httpEquiv !== null,
      charsetValue: charset?.getAttribute('charset') ?? httpEquiv?.getAttribute('content') ?? null,
      viewportDeclared: viewport !== null,
      contentType: document.contentType ?? null,
      h1: (firstHeading?.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 100),
    };
  });
}

/**
 * Analyse the metadata. Pure and exported for unit tests.
 */
export function analyseMetadata(meta) {
  const violations = [];
  const advisories = [];

  const title = (meta.title ?? '').trim();
  if (!meta.rawTitleElement) {
    violations.push({
      selector: 'document',
      reason: 'missing <title>',
      observed: 'the document has no title element',
      wcag: '2.4.2 Page Titled (A)',
      why: 'The browser tab, history entry and screen-reader window list all show the title; without it every page is “untitled”.',
      remediation: 'Add a <title> that names the page and, ideally, the product.',
      confidence: 'measured',
    });
  } else if (title === '') {
    violations.push({
      selector: 'title',
      reason: 'empty <title>',
      observed: 'the title element contains only whitespace',
      wcag: '2.4.2 Page Titled (A)',
      why: 'An empty title is announced as nothing and cannot distinguish this page from any other.',
      remediation: 'Write a short, specific page title.',
      confidence: 'measured',
    });
  } else if (title.length < 3 || PLACEHOLDER_TITLES.test(title)) {
    advisories.push({
      selector: 'title',
      reason: 'title looks like a placeholder',
      measured: `“${title}”`,
      wcag: '2.4.2 (recommendation)',
      note: 'A specific title helps users tell tabs and history entries apart.',
    });
  }

  const lang = (meta.lang ?? '').trim();
  if (!meta.langAttributeExists || lang === '') {
    violations.push({
      selector: 'html',
      reason: 'missing document language',
      observed: meta.langAttributeExists ? 'lang=""' : 'no lang attribute on <html>',
      wcag: '3.1.1 Language of Page (A)',
      why: 'A screen reader picks a pronunciation dictionary from the declared language; without it the page may be read with the wrong accent or phonetics.',
      remediation: 'Set lang on the <html> element, for example lang="en".',
      confidence: 'measured',
    });
  } else if (!LANG_TAG.test(lang)) {
    advisories.push({
      selector: 'html',
      reason: 'lang is not a plausible BCP-47 tag',
      measured: `lang="${lang}"`,
      wcag: '3.1.1 (recommendation)',
      note: 'Use a language subtag such as “en”, “en-GB” or “bn”. A valid-looking tag can still be the wrong language — that needs a human.',
    });
  }

  if (!meta.charsetDeclared) {
    advisories.push({
      selector: 'head',
      reason: 'no character encoding declaration',
      measured: `document.characterSet = ${meta.characterSet ?? 'unknown'}`,
      wcag: 'not a WCAG failure (encoding hygiene)',
      note: 'Modern browsers default to UTF-8, but declaring <meta charset="utf-8"> avoids mojibake on servers that omit the header.',
    });
  }

  if (!meta.viewportDeclared) {
    advisories.push({
      selector: 'head',
      reason: 'no viewport declaration',
      measured: 'meta[name="viewport"] is absent',
      wcag: '1.4.10 Reflow (AA) / 1.4.4 Resize Text (AA) — indirect',
      note: 'Without a viewport tag mobile browsers assume a 980px layout and zoom out, which breaks reflow and text resizing.',
    });
  }

  return { violations, advisories };
}

export async function run({ page }) {
  const measurement = await measure(page);
  const outcome = analyseMetadata(measurement);

  const evidence = {
    wcag: '2.4.2 Page Titled (A); 3.1.1 Language of Page (A)',
    confidence: 'measured metadata — correctness of the declared language is not verifiable automatically',
    document: {
      title: measurement.title,
      lang: measurement.lang,
      characterSet: measurement.characterSet,
      charsetDeclared: measurement.charsetDeclared,
      viewportDeclared: measurement.viewportDeclared,
      h1: measurement.h1,
    },
    violations: outcome.violations,
    advisories: outcome.advisories,
  };

  const summary =
    `title ${measurement.title ? `“${measurement.title}”` : '(missing)'}, ` +
    `lang ${measurement.lang ? `“${measurement.lang}”` : '(missing)'}; ` +
    `${outcome.violations.length} defect(s), ${outcome.advisories.length} advisory/advisories.`;

  if (outcome.violations.length === 0) return { ok: true, message: summary, evidence };

  return {
    ok: false,
    message: summary,
    evidence,
    remediation:
      'Give every page a unique, descriptive <title> and declare the document language on <html>. ' +
      'Have a human confirm that the declared language matches the content.',
  };
}
