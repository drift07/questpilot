export const DIFF_WIDTH = 48;
export const DIFF_HEIGHT = 27;
export const DIFF_PIXELS = DIFF_WIDTH * DIFF_HEIGHT;
export const HUD_EDGE_FRACTION = 0.12;

const LUMA_TOLERANCE = 14;
const HISTOGRAM_BINS = 16;

/** Writes luminance into `out`, so callers can reuse one buffer instead of allocating per tick. */
export function writeLuma(rgba: ArrayLike<number>, out: Uint8Array): void {
  for (let i = 0; i < out.length; i++) {
    const off = i * 4;
    out[i] = (rgba[off] * 77 + rgba[off + 1] * 150 + rgba[off + 2] * 29) >> 8;
  }
}

/** Share of pixels (0-100, one decimal) whose brightness moved noticeably. */
export function diffPercent(current: Uint8Array, previous: Uint8Array): number {
  let changed = 0;
  for (let i = 0; i < current.length; i++) {
    if (Math.abs(current[i] - previous[i]) > LUMA_TOLERANCE) changed++;
  }
  return Math.round((changed / current.length) * 1000) / 10;
}

/** 0 = same overall brightness mix, 1 = nothing in common. Barely moves when the camera pans. */
export function histogramDistance(a: Uint8Array, b: Uint8Array): number {
  const bins = new Int32Array(HISTOGRAM_BINS);
  for (let i = 0; i < a.length; i++) {
    bins[a[i] >> 4]++;
    bins[b[i] >> 4]--;
  }
  let sum = 0;
  for (const bin of bins) sum += Math.abs(bin);
  return sum / (2 * a.length);
}

/**
 * Turning the camera changes most pixels but not the overall look of the scene. Requiring both
 * signals means ordinary movement does not keep resetting the backoff.
 */
export function isMajorSceneChange(current: Uint8Array, previous: Uint8Array): boolean {
  return diffPercent(current, previous) >= 45 && histogramDistance(current, previous) >= 0.35;
}

/** Region of the source frame to compare, optionally without the top and bottom HUD strips. */
export function diffSourceRect(width: number, height: number, ignoreHudEdges: boolean) {
  const top = ignoreHudEdges ? Math.round(height * HUD_EDGE_FRACTION) : 0;
  return { sx: 0, sy: top, sw: width, sh: height - top * 2 };
}

export const DEFAULT_DIFF_SENSITIVITY = 5;

/** Sensitivity 1-10; 5 keeps the profile's own threshold and each step changes it by about 40%. */
export function effectiveThreshold(baseThresholdPct: number, sensitivity: number): number {
  const clamped = Math.min(10, Math.max(1, sensitivity));
  const scaled = baseThresholdPct * 2 ** ((DEFAULT_DIFF_SENSITIVITY - clamped) / 2);
  return Math.round(scaled * 10) / 10;
}

const BACKOFF_STEPS = [1, 1.75, 2.5];

/** Stretches the watch interval while nothing happens: 8s -> 14s -> 20s for the eco profile. */
export function createWatchBackoff(baseMs: number) {
  let level = 0;
  return {
    get intervalMs() {
      return Math.round(baseMs * BACKOFF_STEPS[level]);
    },
    /** The scene was static, or the model answered NO_ALERT. */
    idle() {
      level = Math.min(level + 1, BACKOFF_STEPS.length - 1);
    },
    reset() {
      level = 0;
    },
  };
}
