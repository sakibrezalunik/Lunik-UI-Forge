/**
 * Approval-lock acquisition classification.
 *
 * A full Node 20 suite run on Windows produced, inside the six-way concurrency
 * test, `EPERM: operation not permitted, open '...baselines/.approval.lock'` at
 * the exclusive create. Acquisition treated only `EEXIST` as contention, so one
 * valid approval aborted with exit 3 while its peers succeeded.
 *
 * The create can report a transient `EPERM`/`EACCES`/`EBUSY` while the name is
 * busy (a just-released lock, a scanner holding the entry, a filesystem sharing
 * window). Those are contention: wait and retry. They are never permission to
 * steal a live lock or to skip recovery. Real path errors (`ENOENT`, `EISDIR`,
 * `ENOTDIR`) still fail immediately.
 */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  acquireApprovalLock,
  isRetryableLockError,
  lockFileFor,
} from '../../tools/lib/approval-lock.js';

test('a busy lock name is retryable and a bad path is not', () => {
  for (const code of ['EEXIST', 'EPERM', 'EACCES', 'EBUSY']) {
    assert.equal(isRetryableLockError(code), true, `${code} is contention, not a dead end`);
  }
  for (const code of ['ENOENT', 'EISDIR', 'ENOTDIR', 'EROFS', undefined]) {
    assert.equal(isRetryableLockError(code), false, `${code} must fail immediately`);
  }
});

test('a live lock times out without being removed or taken over', async () => {
  const baselines = await mkdtemp(path.join(os.tmpdir(), 'lunik-approval-lock-'));
  const file = lockFileFor(baselines);
  await mkdir(baselines, { recursive: true });
  await writeFile(
    file,
    `${JSON.stringify({ pid: process.pid, host: os.hostname(), startedAt: new Date().toISOString(), tool: 'test' })}\n`,
  );

  try {
    await assert.rejects(
      acquireApprovalLock(baselines, { timeoutMs: 250, staleMs: 60_000, pollMs: 10 }),
      (error) => {
        assert.match(error.message, /holds the lock/);
        assert.match(String(error.details), new RegExp(`PID ${process.pid}`));
        return true;
      },
    );
    assert.equal(
      JSON.parse(await readFile(file, 'utf8')).pid,
      process.pid,
      'a live lock must still belong to its owner',
    );
  } finally {
    await rm(baselines, { recursive: true, force: true });
  }
});
