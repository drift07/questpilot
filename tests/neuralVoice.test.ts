import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isPlayablePcm, pcmToWav } from '../src/utils/pcm.ts';
import { splitIntoPhrases } from '../src/utils/sentences.ts';

test('never plays silence, broken numbers or dangerously loud audio', () => {
  const samples = (...values: number[]) => new Float32Array(values);
  assert.equal(isPlayablePcm(samples(0, 0.3, -0.4)), true);
  assert.equal(isPlayablePcm(samples(0.2, 175324)), false, 'what WebGPU returned for q8');
  assert.equal(isPlayablePcm(samples(0.2, Number.NaN)), false, 'what WebGPU returned for fp16');
  assert.equal(isPlayablePcm(samples(0, 0)), false);
  assert.equal(isPlayablePcm(samples()), false);
});

test('writes a valid 16-bit mono WAV and limits peaks', () => {
  const wav = new DataView(pcmToWav(new Float32Array([0, 1.4, -1.4]), 24000));
  const tag = (at: number) => String.fromCharCode(...new Uint8Array(wav.buffer, at, 4));
  assert.deepEqual([tag(0), tag(8), tag(36)], ['RIFF', 'WAVE', 'data']);
  assert.equal(wav.byteLength, 50);
  assert.deepEqual([wav.getUint16(22, true), wav.getUint32(24, true)], [1, 24000]);
  assert.deepEqual([44, 46, 48].map((at) => wav.getInt16(at, true)), [0, 32767, -32767]);
});

test('splits long sentences at pauses without losing words', () => {
  assert.deepEqual(splitIntoPhrases('Go left.'), ['Go left.']);
  const long =
    'Head down the cellar stairs on your right, find the illusory wall and take the ring before you cross the viaduct.';
  const phrases = splitIntoPhrases(long);
  assert.ok(phrases.length >= 2 && phrases[0].length < 60, phrases.join(' | '));
  assert.equal(phrases.join(' '), long);
  assert.equal(
    splitIntoPhrases('Hi, I am your co-pilot. Scholar Orin is just down those stairs. Take your time.')[0],
    'Hi, I am your co-pilot.',
  );
  const unbroken = 'Collect everything hidden underneath the enormous northeastern viaduct tower.';
  assert.deepEqual(splitIntoPhrases(unbroken), [unbroken]);
});
