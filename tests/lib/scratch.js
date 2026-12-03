/**
 * Failure-aware scratch cleanup for the test suites.
 *
 * Every test file writes its reports, screenshots and fixtures into a scratch
 * directory and removes it in an `after()` hook. That is correct for a green run
 * and wrong for a red one: the evidence a CI failure needs is deleted by the very
 * hook that runs after the failure. Phase 37.2 measured the effect — a failing
 * browser test left zero files, so the hosted "upload verification reports on
 * failure" step had nothing to upload.
 *
 * `after()` cannot fix this by itself: while it runs, `process.exitCode` is still
 * `undefined`, so the file does not yet know whether it failed. The `exit` event
 * does (`0` on success, non-zero on failure), and a test file is its own process
 * under `node --test`, so a per-file verdict is available there and nowhere
 * earlier.
 *
 * Each test file therefore replaces its teardown `rm()` with `cleanupScratch()`.
 * That only registers the path; the decision happens once, at exit:
 *
 *   - green  → delete the scratch directory, exactly as before;
 *   - red    → copy a narrow allowlist of diagnostic files into
 *              `artifacts/ci-failure/<suite>/<run-id>/`, write a summary, then
 *              delete the scratch directory;
 *   - unknown (no numeric exit code) → treat as a failure and preserve.
 *
 * Only paths proven to live inside `tests/.tmp-test/` are eligible. Everything
 * else — an external directory, an unresolvable path, a symlink or a Windows
 * junction that leaves the tree — is refused before any traversal: it is never
 * copied, never summarised by its absolute path, and never deleted. A mistaken
 * registration therefore cannot destroy user data outside the repository.
 *
 * Preservation runs in the exit handler, so it is synchronous, per process, and
 * free of the cross-file races that a shared cleanup pass in the runner would
 * have. A copied artifact is byte-identical to the original; nothing is
 * generated, rewritten or line-ending-normalised. The artifact run directory is
 * created only once at least one eligible file is about to be copied, so an
 * empty or fully-filtered scratch leaves no directory behind.
 *
 * Deliberately not done here: retrying, pruning older runs, uploading, or reading
 * the environment. The artifact directory is written and left alone.
 */
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Project root, derived from this file's location. */
export const PROJECT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/**
 * The single canonical scratch area. Only a path that resolves inside this
 * directory may be deleted or copied; see `approve()`.
 */
export const SCRATCH_ROOT = path.join(PROJECT, 'tests', '.tmp-test');

/** File types that can carry diagnostic value. Everything else is dropped. */
const ALLOWED_EXTENSIONS = new Set([
  '.json',
  '.md',
  '.html',
  '.htm',
  '.xml',
  '.sarif',
  '.txt',
  '.log',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
]);

/**
 * Names that are never preserved, whatever their extension.
 *
 * These are the plausible carriers of secrets in a browser test's output:
 * dotenv files, key material, package-registry credentials, HAR exports (they
 * contain request headers) and Playwright storage state (cookies and tokens).
 */
const DENIED_PATTERNS = [
  /(^|\/)\.env(\..*)?$/i,
  /\.(pem|key|p12|pfx|jks|keystore)$/i,
  /(^|\/)\.npmrc$/i,
  /(^|\/)\.netrc$/i,
  /(^|\/)id_(rsa|ed25519)[^/]*$/i,
  /cookie/i,
  /storage[-_]?state/i,
  /\.har$/i,
];

/** Per-file and per-run size ceilings, so a runaway screenshot cannot fill a runner. */
const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_TOTAL_BYTES = 50 * 1024 * 1024;

/** Scratch paths registered by this process, in registration order. */
const pending = new Set();
let installed = false;

/**
 * Print one line of last words from the exit handler.
 *
 * `process.stderr.write()` cannot be used here: a pipe is asynchronous on
 * Windows, and a write queued while the process is exiting is dropped. A direct
 * descriptor write is synchronous, so the note survives into the parent's log.
 *
 * @param {string} message
 */
function note(message) {
  try {
    writeSync(2, `${message}\n`);
  } catch {
    // Nothing useful left to do if even the descriptor write fails.
  }
}

/** `artifacts/ci-failure`, overridable so tests never write into the real tree. */
export function artifactRoot() {
  const override = process.env.LUNIK_TEST_ARTIFACT_ROOT;
  return override ? path.resolve(override) : path.join(PROJECT, 'artifacts', 'ci-failure');
}

/** Suite label for the artifact path; `tests/run.js` sets it. */
function suiteName() {
  const raw = (process.env.LUNIK_TEST_SUITE ?? 'unknown').toLowerCase();
  const cleaned = raw.replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '');
  return cleaned || 'unknown';
}

/**
 * Register scratch paths to delete when this file's process exits green, and to
 * preserve when it exits red.
 *
 * Call from an `after()` hook, once per path the file owns. Registering a path
 * twice is harmless: the set is de-duplicated before anything is touched.
 * Registering a path outside `tests/.tmp-test/` is refused at exit time — it is
 * left untouched rather than copied or deleted.
 *
 * @param {...string} targets absolute or project-relative paths
 */
export function cleanupScratch(...targets) {
  for (const target of targets) {
    if (typeof target !== 'string' || target === '') continue;
    pending.add(path.resolve(PROJECT, target));
  }

  if (installed) return;
  installed = true;
  process.on('exit', (code) => {
    // The exit handler must never throw: an exception here would replace the
    // test failure with a cleanup failure and change what CI reports.
    try {
      finalize(typeof code === 'number' ? code : (process.exitCode ?? 0));
    } catch (error) {
      note(`cleanupScratch: could not finalize test diagnostics: ${error?.message ?? error}`);
    }
  });
}

/**
 * Decide cleanup or preservation for the paths registered by this process.
 *
 * Every registered path is checked against the approved scratch root before it
 * is walked or removed. Refused paths are reported without their absolute
 * location and are otherwise left alone.
 *
 * @param {number} code process exit code
 */
function finalize(code) {
  const targets = [...pending].filter((target) => existsSync(target));
  pending.clear();

  const approved = [];
  const refused = [];
  for (const target of targets) {
    const verdict = approve(target);
    if (verdict.ok) approved.push({ path: target, label: verdict.label });
    else refused.push({ reason: verdict.reason });
  }

  if (refused.length > 0) {
    // Generic on purpose: an absolute path from outside the repository must not
    // reach a log or an uploaded artifact.
    note(`cleanupScratch: refused ${refused.length} path(s) outside tests/.tmp-test`);
  }

  if (code === 0) {
    for (const entry of approved) remove(entry.path);
    return;
  }

  const { preserved, keptScratch } = preserve(approved, refused, code);

  // Only delete the scratch once its evidence is safely copied. If preservation
  // failed, leave it in place: the CI step uploads `tests/.tmp-test/` too, and a
  // developer can look at it directly.
  if (keptScratch) {
    note('cleanupScratch: diagnostics were not fully preserved; scratch kept');
    return;
  }

  for (const entry of approved) remove(entry.path);

  if (preserved === 0) {
    note('cleanupScratch: no preservable diagnostics; no artifact directory created');
    return;
  }

  note(
    `cleanupScratch: preserved ${preserved} diagnostic file(s) under ${
      path.relative(PROJECT, artifactRoot()) || '.'
    }`,
  );
}

/**
 * May this registered path be walked, copied and deleted?
 *
 * Approval is fail-closed. The path must exist (the caller already checked), must
 * not itself be a link, must resolve to a real path (so every intermediate
 * junction is resolved too), and that real path must be strictly inside
 * `tests/.tmp-test/`. The approved root itself is refused: registering it would
 * delete every other test file's output.
 *
 * @param {string} target absolute, resolved path as registered
 * @returns {{ok: true, label: string} | {ok: false, reason: string}}
 */
function approve(target) {
  let link;
  try {
    link = lstatSync(target);
  } catch {
    return { ok: false, reason: 'unresolved path' };
  }
  if (link.isSymbolicLink()) return { ok: false, reason: 'symbolic link' };

  let root;
  try {
    root = realpathSync(SCRATCH_ROOT);
  } catch {
    return { ok: false, reason: 'approved scratch root unavailable' };
  }

  let real;
  try {
    real = realpathSync(target);
  } catch {
    return { ok: false, reason: 'unresolved path' };
  }

  if (real === root) return { ok: false, reason: 'approved scratch root itself' };
  if (!within(root, real)) return { ok: false, reason: 'outside the approved scratch root' };

  return { ok: true, label: path.relative(PROJECT, target).split(path.sep).join('/') };
}

/**
 * Path-aware containment: is `candidate` strictly inside `root`?
 *
 * `path.relative` compares the resolved components (and, on Windows, ignores
 * case and rejects a different drive or UNC share), so `..`, separators and
 * case variants cannot pass. Unlike a string prefix check, `/tmp-test-old` is
 * not inside `/tmp-test`.
 *
 * @param {string} root absolute real path
 * @param {string} candidate absolute real path
 */
function within(root, candidate) {
  const relative = path.relative(root, candidate);
  if (relative === '' || path.isAbsolute(relative)) return false;
  return relative !== '..' && !relative.startsWith(`..${path.sep}`);
}

/** Remove one approved scratch path, ignoring a path that is already gone. */
function remove(target) {
  try {
    // Close the gap between approval and removal: if the entry has been replaced
    // by a link in the meantime, deleting it could reach outside the tree.
    if (lstatSync(target).isSymbolicLink()) {
      note('cleanupScratch: refused to remove a path that became a symbolic link');
      return;
    }
    rmSync(target, { recursive: true, force: true });
  } catch (error) {
    note(`cleanupScratch: could not remove ${path.relative(PROJECT, target)}: ${error?.message ?? error}`);
  }
}

/**
 * Copy the allowlisted files from the approved scratch paths into a fresh,
 * run-specific artifact directory and write a summary.
 *
 * The run directory is created lazily: discovery happens first, and nothing is
 * created when there is no eligible file. If discovery succeeds but every copy
 * fails (a file vanished or became unreadable in between), the directory that
 * was just created is removed again and the scratch is kept.
 *
 * @param {Array<{path: string, label: string}>} approved
 * @param {Array<{reason: string}>} refused
 * @param {number} code exit code recorded in the summary
 * @returns {{preserved: number, keptScratch: boolean}}
 */
function preserve(approved, refused, code) {
  const files = [];
  const excluded = [];

  for (const entry of approved) {
    collect(entry.path, entry.label, files, excluded);
  }

  for (const entry of refused) {
    excluded.push({ path: 'external scratch path refused', reason: entry.reason });
  }

  if (files.length === 0) {
    // Nothing preservable: no run directory, no parent hierarchy, no summary.
    return { preserved: 0, keptScratch: false };
  }

  let runDir;
  let total = 0;
  let preserved = 0;
  const lines = [];

  try {
    runDir = uniqueRunDir();

    for (const file of files) {
      if (total + file.size > MAX_TOTAL_BYTES) {
        excluded.push({ path: file.relative, reason: 'run size ceiling reached' });
        continue;
      }

      // Fault injection for the regression suite, in the spirit of
      // `LUNIK_TEST_RUN_ID`. A post-discovery race cannot be produced reliably
      // from outside the copy loop, so the only way to test that path is to
      // remove the source between discovery and copy. Unset in every real run.
      if (process.env.LUNIK_TEST_SCRATCH_FAULT === 'disappear') {
        try {
          rmSync(file.absolute, { force: true });
        } catch {
          // The copy below reports the failure either way.
        }
      }

      const destination = path.join(runDir, ...file.relative.split('/'));
      try {
        mkdirSync(path.dirname(destination), { recursive: true });
        cpSync(file.absolute, destination);
      } catch {
        // Never ship a partial or missing file under a name that looks complete.
        excluded.push({ path: file.relative, reason: 'could not be copied' });
        continue;
      }

      total += file.size;
      preserved += 1;
      lines.push(`  ${file.relative}  ${formatSize(file.size)}`);
    }

    if (preserved === 0) {
      // Every eligible file disappeared or failed to copy: do not leave the
      // directory we just created behind, and keep the scratch (fail closed).
      discardRunDir(runDir);
      return { preserved: 0, keptScratch: true };
    }

    writeFileSync(
      path.join(runDir, 'SUMMARY.txt'),
      summary({ code, roots: approved.map((entry) => entry.label), lines, excluded }),
      'utf8',
    );
  } catch (error) {
    if (runDir) discardRunDir(runDir);
    note(`cleanupScratch: could not write diagnostics: ${error?.message ?? error}`);
    return { preserved: 0, keptScratch: true };
  }

  return { preserved, keptScratch: false };
}

/**
 * Remove a run directory this call created and nothing else.
 *
 * `uniqueRunDir()` only ever returns a path that did not exist, so a recursive
 * removal here cannot delete pre-existing evidence.
 *
 * @param {string} runDir
 */
function discardRunDir(runDir) {
  try {
    rmSync(runDir, { recursive: true, force: true });
  } catch {
    // Leaving an empty directory is the failure mode D1 removes; never throw.
  }
}

/**
 * Build `artifacts/ci-failure/<suite>/<run-id>`, never reusing an existing one.
 *
 * `LUNIK_TEST_RUN_ID` pins the id so a test can force a collision on purpose.
 *
 * @returns {string} an empty directory that did not exist before
 */
function uniqueRunDir() {
  const base = path.join(artifactRoot(), suiteName());
  mkdirSync(base, { recursive: true });

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const id = process.env.LUNIK_TEST_RUN_ID ?? `${stamp}-pid${process.pid}`;

  for (let attempt = 1; ; attempt += 1) {
    const candidate = path.join(base, attempt === 1 ? id : `${id}-${attempt}`);
    if (existsSync(candidate)) continue;
    mkdirSync(candidate);
    return candidate;
  }
}

/**
 * Walk a scratch path, adding allowlisted regular files and recording exclusions.
 *
 * Symlinks are neither followed nor copied: they can point outside the scratch
 * tree, which would put unrelated files into an artifact.
 *
 * @param {string} absolute absolute path to a file or directory
 * @param {string} relative project-relative posix path used in the artifact
 * @param {Array<{absolute: string, relative: string, size: number}>} files
 * @param {Array<{path: string, reason: string}>} excluded
 */
function collect(absolute, relative, files, excluded) {
  let stats;
  try {
    stats = statSync(absolute, { throwIfNoEntry: false });
  } catch {
    return;
  }
  if (!stats) return;

  if (stats.isDirectory()) {
    let entries;
    try {
      entries = readdirSync(absolute, { withFileTypes: true });
    } catch (error) {
      excluded.push({ path: relative, reason: `unreadable: ${error?.code ?? 'error'}` });
      return;
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const child = `${relative}/${entry.name}`;
      const childAbsolute = path.join(absolute, entry.name);
      if (entry.isSymbolicLink()) {
        excluded.push({ path: child, reason: 'symbolic link' });
        continue;
      }
      if (entry.isDirectory()) {
        collect(childAbsolute, child, files, excluded);
        continue;
      }
      if (!entry.isFile()) {
        excluded.push({ path: child, reason: 'not a regular file' });
        continue;
      }
      consider(childAbsolute, child, files, excluded);
    }
    return;
  }

  if (stats.isFile()) consider(absolute, relative, files, excluded);
}

/** Apply the allowlist, the denylist and the per-file ceiling to one file. */
function consider(absolute, relative, files, excluded) {
  const denied = DENIED_PATTERNS.find((pattern) => pattern.test(relative));
  if (denied) {
    excluded.push({ path: relative, reason: 'excluded by name policy' });
    return;
  }

  const extension = path.extname(relative).toLowerCase();
  if (!ALLOWED_EXTENSIONS.has(extension)) {
    excluded.push({ path: relative, reason: `unsupported type "${extension || 'none'}"` });
    return;
  }

  let size;
  try {
    size = statSync(absolute).size;
  } catch {
    excluded.push({ path: relative, reason: 'unreadable' });
    return;
  }
  if (size > MAX_FILE_BYTES) {
    excluded.push({ path: relative, reason: `larger than ${formatSize(MAX_FILE_BYTES)}` });
    return;
  }

  files.push({ absolute, relative, size });
}

/** The human-readable marker that identifies this directory as generated evidence. */
function summary({ code, roots, lines, excluded }) {
  return [
    'Lunik UI Forge — preserved test failure diagnostics',
    '',
    'Generated by tests/lib/scratch.js when a test file exited with a non-zero code.',
    'Copied byte for byte from the test scratch directory; nothing was rewritten.',
    '',
    `suite:       ${suiteName()}`,
    `exit code:   ${code}`,
    `node:        ${process.version} (${process.platform} ${process.arch})`,
    `recorded:    ${new Date().toISOString()}`,
    '',
    `scratch roots (${roots.length}):`,
    ...roots.map((root) => `  ${root}`),
    '',
    `preserved files (${lines.length}):`,
    ...(lines.length === 0 ? ['  none'] : lines),
    '',
    `excluded entries (${excluded.length}):`,
    ...(excluded.length === 0
      ? ['  none']
      : excluded.map((entry) => `  ${entry.path} — ${entry.reason}`)),
    '',
  ].join('\n');
}

/** Render a byte count compactly; used only in human-readable output. */
function formatSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}
