import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  createWatchBackoff,
  DIFF_PIXELS,
  DIFF_WIDTH,
  diffPercent,
  diffSourceRect,
  effectiveThreshold,
  histogramDistance,
  isMajorSceneChange,
  writeLuma,
} from '../src/utils/pixelDiff.ts';

const frame = (value: (i: number) => number) => Uint8Array.from({ length: DIFF_PIXELS }, (_, i) => value(i));

test('converts RGBA to brightness in place', () => {
  const out = new Uint8Array(2);
  writeLuma([255, 255, 255, 255, 0, 0, 0, 255], out);
  assert.deepEqual([...out], [255, 0]);
});

test('ignores noise and measures real change', () => {
  const base = frame(() => 100);
  assert.equal(diffPercent(frame(() => 110), base), 0);
  assert.equal(diffPercent(frame((i) => (i < DIFF_PIXELS / 4 ? 200 : 100)), base), 25);
});

test('a camera pan is not a major scene change, a new scene is', () => {
  const stripes = (shift: number) => frame((i) => (((i % DIFF_WIDTH) + shift) % 8 < 4 ? 40 : 180));
  const panned = stripes(4);
  assert.equal(diffPercent(panned, stripes(0)), 100);
  assert.ok(histogramDistance(panned, stripes(0)) < 0.01);
  assert.equal(isMajorSceneChange(panned, stripes(0)), false);
  assert.equal(isMajorSceneChange(frame(() => 5), stripes(0)), true);
});

test('crops 12% from the top and bottom only when asked', () => {
  assert.deepEqual(diffSourceRect(1000, 500, false), { sx: 0, sy: 0, sw: 1000, sh: 500 });
  assert.deepEqual(diffSourceRect(1000, 500, true), { sx: 0, sy: 60, sw: 1000, sh: 380 });
});

test('higher sensitivity lowers the threshold', () => {
  assert.equal(effectiveThreshold(4, 5), 4);
  assert.equal(effectiveThreshold(4, 1), 16);
  assert.ok(effectiveThreshold(4, 10) < 1);
  assert.equal(effectiveThreshold(4, 99), effectiveThreshold(4, 10));
});

test('backs off 8s, 14s, 20s, then holds until reset', () => {
  const backoff = createWatchBackoff(8000);
  const seen = [backoff.intervalMs];
  for (let i = 0; i < 3; i++) {
    backoff.idle();
    seen.push(backoff.intervalMs);
  }
  assert.deepEqual(seen, [8000, 14_000, 20_000, 20_000]);
  backoff.reset();
  assert.equal(backoff.intervalMs, 8000);
});
