/**
 * Phase 38.4 — temporary controlled failure probe (verification branch only).
 *
 * This file exists to prove, once, on a hosted runner, that the *production*
 * failure pipeline works end to end:
 *
 *   real test process exits non-zero
 *     → `tests/lib/scratch.js` exit handler runs
 *     → approved scratch files are copied to `artifacts/ci-failure/<suite>/<run-id>/`
 *     → the existing `if: failure()` upload step uploads them.
 *
 * It therefore does nothing clever: it writes files into the approved scratch
 * root, registers that root with the real `cleanupScratch()` helper, and then
 * throws. It never writes to `artifacts/`, never creates a run directory and
 * never mocks the helper — the artifact must be produced by the production path
 * or not at all.
 *
 * Activation is deliberately strict, because a file that can fail on demand is
 * dangerous to leave in a suite. The probe stays inert unless **all** of these
 * hold:
 *
 *   1. `LUNIK_PHASE_38_4_PROBE=1` — never set in ordinary local runs;
 *   2. a push event;
 *   3. `GITHUB_REF` is exactly the temporary verification branch;
 *   4. the platform is Linux;
 *   5. the runtime is exactly Node v20.11.0 (the declared minimum leg).
 *
 * Only `LUNIK_PHASE_38_4_LOCAL=1` relaxes 2-5, and it is never set by CI; it
 * exists so the same code path can be exercised on a developer machine. The CI
 * workflow also sets the flag only on this branch *and* only on the 20.11.0
 * matrix leg, so the other two Ubuntu legs and every other job stay green.
 *
 * This file is removed, with the branch, once verification is recorded.
 */
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { cleanupScratch } from '../lib/scratch.js';

const PROJECT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const TMP = path.join(PROJECT, 'tests', '.tmp-test', 'phase-38.4-probe');

/** Explicit activation flag; the CI workflow sets it only for this branch. */
const PROBE_FLAG = 'LUNIK_PHASE_38_4_PROBE';
/** Local-only escape hatch, so the hosted guards can be bypassed on purpose. */
const LOCAL_FLAG = 'LUNIK_PHASE_38_4_LOCAL';
/** The one branch this probe is allowed to fail on. */
const BRANCH_REF = 'refs/heads/verification/phase-38.4-failure-artifact';
/** The one runtime leg this probe is allowed to fail on. */
const TARGET_NODE = 'v20.11.0';

/** Fixed marker the artifact inspection looks for. */
const MARKER = 'LUNIK_PHASE_38_4_ARTIFACT_PROBE';

/*
 * Deterministic payloads: the uploaded copies can then be compared byte for byte
 * against these exact constants, and the comparison stays local — no hashes need
 * to travel from the runner.
 */
const MARKER_BODY = [
  MARKER,
  'phase: 38.4',
  'purpose: hosted failure-upload verification',
  'source: tests/unit/failure-artifact-probe.test.js',
  '',
].join('\n');

const NESTED_BODY = [MARKER, 'nested diagnostic file', ''].join('\n');

/**
 * Decide whether this process is the one the probe is meant to fail.
 *
 * @returns {{active: boolean, why: string}}
 */
function activation() {
  if (process.env[PROBE_FLAG] !== '1') {
    return { active: false, why: `inactive: ${PROBE_FLAG} is not 1` };
  }

  if (process.env[LOCAL_FLAG] === '1') {
    return { active: true, why: 'active: local override' };
  }

  if (process.env.GITHUB_EVENT_NAME !== 'push') {
    return { active: false, why: 'inactive: not a push event' };
  }
  if (process.env.GITHUB_REF !== BRANCH_REF) {
    return { active: false, why: 'inactive: not the verification branch' };
  }
  if (process.platform !== 'linux') {
    return { active: false, why: `inactive: platform ${process.platform}` };
  }
  if (process.version !== TARGET_NODE) {
    return { active: false, why: `inactive: node ${process.version}` };
  }

  return { active: true, why: 'active: verification branch, linux, node 20.11.0' };
}

const state = activation();

after(() => {
  // Regression files call this in `after()`. Registering only: the helper's own
  // exit handler decides between deletion (green) and preservation (red).
  cleanupScratch(TMP);
});

test('phase 38.4 controlled failure-artifact probe', () => {
  if (!state.active) {
    // Inert everywhere else: same file, ordinary green assertion.
    assert.equal(state.active, false, state.why);
    return;
  }

  // 1. scratch inside the approved root
  mkdirSync(path.join(TMP, 'nested'), { recursive: true });
  // 2. diagnostic evidence the helper must preserve
  writeFileSync(path.join(TMP, 'probe-marker.txt'), MARKER_BODY, 'utf8');
  writeFileSync(path.join(TMP, 'nested', 'probe-nested.txt'), NESTED_BODY, 'utf8');

  // 3. genuine non-zero exit for this test file's process, so the real exit
  //    handler — not this test — produces the artifact.
  throw new Error(
    `${MARKER}: deliberate failure to exercise the hosted failure-upload path ` +
      `(${process.platform}, ${process.version}, ${process.env.GITHUB_REF ?? 'no ref'})`,
  );
});
