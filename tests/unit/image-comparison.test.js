/**
 * Tests for the pixel comparison the report's visual evidence depends on.
 *
 * These exercise `tools/lib/diff.js` directly — the same function the visual
 * check calls — so the metrics shown in the HTML report are the metrics that
 * decided the check. The expectations are exact: pixelmatch is deterministic.
 */
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { PNG } from 'pngjs';
import { compareScreenshots } from '../../tools/lib/diff.js';

/** Write a PNG built by `paint(x, y)` returning [r, g, b, a]. */
async function makePng(file, width, height, paint) {
  const png = new PNG({ width, height });
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const offset = (y * width + x) * 4;
      const [r, g, b, a = 255] = paint(x, y);
      png.data[offset] = r;
      png.data[offset + 1] = g;
      png.data[offset + 2] = b;
      png.data[offset + 3] = a;
    }
  }
  await writeFile(file, PNG.sync.write(png));
  return file;
}

async function workspace() {
  const dir = await mkdtemp(path.join(tmpdir(), 'lunik-diff-'));
  return {
    dir,
    baseline: path.join(dir, 'baseline.png'),
    actual: path.join(dir, 'actual.png'),
    diff: path.join(dir, 'diff.png'),
  };
}

const WHITE = () => [255, 255, 255];
const BLACK = () => [0, 0, 0];

test('identical images compare clean and write a diff image', async () => {
  const files = await workspace();
  await makePng(files.baseline, 20, 10, WHITE);
  await makePng(files.actual, 20, 10, WHITE);

  const result = await compareScreenshots({
    baselinePath: files.baseline,
    actualPath: files.actual,
    diffPath: files.diff,
  });

  assert.equal(result.ok, true);
  assert.equal(result.reason, 'identical');
  assert.equal(result.diffPixels, 0);
  assert.equal(result.totalPixels, 200);
  assert.equal(result.diffRatio, 0);
  assert.deepEqual(result.baseline, { width: 20, height: 10 });
  assert.deepEqual(result.actual, { width: 20, height: 10 });

  const diff = PNG.sync.read(await readFile(files.diff));
  assert.equal(diff.width, 20);
  assert.equal(diff.height, 10);
});

test('a small change is counted exactly', async () => {
  const files = await workspace();
  await makePng(files.baseline, 10, 10, WHITE);
  await makePng(files.actual, 10, 10, (x, y) => (x === 3 && y === 4 ? BLACK() : WHITE()));

  const result = await compareScreenshots({
    baselinePath: files.baseline,
    actualPath: files.actual,
  });

  assert.equal(result.ok, false);
  assert.equal(result.reason, 'pixels-differ');
  assert.equal(result.diffPixels, 1);
  assert.equal(result.totalPixels, 100);
  assert.equal(result.diffRatio, 0.01);
});

test('colour changes below the pixel threshold are treated as rendering noise', async () => {
  const files = await workspace();
  await makePng(files.baseline, 10, 10, WHITE);
  await makePng(files.actual, 10, 10, () => [252, 252, 252]);

  const lenient = await compareScreenshots({
    baselinePath: files.baseline,
    actualPath: files.actual,
    pixelThreshold: 0.1,
  });
  assert.equal(lenient.diffPixels, 0, 'a 3/255 change is below the default threshold');

  const strict = await compareScreenshots({
    baselinePath: files.baseline,
    actualPath: files.actual,
    pixelThreshold: 0.01,
  });
  assert.equal(strict.diffPixels, 100, 'the same bytes differ under a stricter threshold');
});

test('a large change reports the changed proportion', async () => {
  const files = await workspace();
  await makePng(files.baseline, 8, 8, WHITE);
  await makePng(files.actual, 8, 8, (x) => (x < 4 ? BLACK() : WHITE()));

  const result = await compareScreenshots({
    baselinePath: files.baseline,
    actualPath: files.actual,
  });

  assert.equal(result.diffPixels, 32);
  assert.equal(result.totalPixels, 64);
  assert.equal(result.diffRatio, 0.5);
  assert.equal(result.ok, false);
});

test('different dimensions are a size mismatch, not a pixel count', async () => {
  const files = await workspace();
  await makePng(files.baseline, 10, 10, WHITE);
  await makePng(files.actual, 10, 11, WHITE);

  const result = await compareScreenshots({
    baselinePath: files.baseline,
    actualPath: files.actual,
    diffPath: files.diff,
  });

  assert.equal(result.ok, false);
  assert.equal(result.reason, 'size-mismatch');
  assert.deepEqual(result.baseline, { width: 10, height: 10 });
  assert.deepEqual(result.actual, { width: 10, height: 11 });
  assert.equal(result.diffPixels, null);
  assert.equal(result.totalPixels, null);
  assert.equal(result.diffRatio, null);
  assert.equal(result.diffPath, null);
});

test('a missing expected image fails instead of reporting a match', async () => {
  const files = await workspace();
  await makePng(files.actual, 4, 4, WHITE);

  await assert.rejects(
    compareScreenshots({ baselinePath: files.baseline, actualPath: files.actual }),
    (error) => error.code === 'ENOENT',
  );
});

test('a missing actual image fails instead of reporting a match', async () => {
  const files = await workspace();
  await makePng(files.baseline, 4, 4, WHITE);

  await assert.rejects(
    compareScreenshots({ baselinePath: files.baseline, actualPath: files.actual }),
    (error) => error.code === 'ENOENT',
  );
});

test('transparency differences are counted, identical transparency is not', async () => {
  const files = await workspace();
  await makePng(files.baseline, 10, 10, () => [255, 255, 255, 0]);
  await makePng(files.actual, 10, 10, () => [255, 255, 255, 255]);

  const result = await compareScreenshots({
    baselinePath: files.baseline,
    actualPath: files.actual,
  });
  assert.equal(result.totalPixels, 100);
  assert.ok(result.diffPixels > 0, 'fully transparent versus opaque is a visible change');

  const same = await workspace();
  await makePng(same.baseline, 10, 10, () => [12, 34, 56, 0]);
  await makePng(same.actual, 10, 10, () => [12, 34, 56, 0]);
  const identical = await compareScreenshots({
    baselinePath: same.baseline,
    actualPath: same.actual,
  });
  assert.equal(identical.diffPixels, 0);
});

test('comparison output is deterministic, including the diff image bytes', async () => {
  const files = await workspace();
  await makePng(files.baseline, 6, 6, WHITE);
  await makePng(files.actual, 6, 6, (x, y) => (x === y ? BLACK() : WHITE()));

  const first = await compareScreenshots({
    baselinePath: files.baseline,
    actualPath: files.actual,
    diffPath: files.diff,
  });
  const firstBytes = await readFile(files.diff);

  const second = await compareScreenshots({
    baselinePath: files.baseline,
    actualPath: files.actual,
    diffPath: files.diff,
  });
  const secondBytes = await readFile(files.diff);

  assert.deepEqual(first, second);
  assert.deepEqual(firstBytes, secondBytes);
});
