/**
 * Whether samples look like speech. A broken model can return silence, NaN, or values millions of
 * times too loud, which must never reach a headset.
 */
export function isPlayablePcm(samples: Float32Array): boolean {
  let peak = 0;
  for (const s of samples) {
    if (!Number.isFinite(s)) return false;
    peak = Math.max(peak, Math.abs(s));
  }
  return peak > 0.01 && peak <= 1.5;
}

/** Wraps mono samples in a 16-bit WAV file. */
export function pcmToWav(samples: Float32Array, sampleRate: number): ArrayBuffer {
  const view = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const tag = (at: number, text: string) =>
    [...text].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
  tag(0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  tag(8, 'WAVEfmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  tag(36, 'data');
  view.setUint32(40, samples.length * 2, true);
  samples.forEach((s, i) =>
    view.setInt16(44 + i * 2, Math.max(-1, Math.min(1, s)) * 0x7fff, true),
  );
  return view.buffer as ArrayBuffer;
}
