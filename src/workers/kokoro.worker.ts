import { env, KokoroTTS } from 'kokoro-js';
import ortLoaderUrl from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.mjs?url';
import ortWasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url';
import { KOKORO_MODEL, type KokoroVoiceId } from '../data/kokoro';
import { isPlayablePcm, pcmToWav } from '../utils/pcm';

export type KokoroRequest =
  | { type: 'load' }
  | { type: 'say'; id: number; text: string; voice: KokoroVoiceId }
  /** Skip every sentence up to and including this one. */
  | { type: 'cancel'; upTo: number };

export type KokoroReply =
  | { type: 'progress'; percent: number }
  | { type: 'ready' }
  | { type: 'failed'; message: string }
  | { type: 'clip'; id: number; wav: ArrayBuffer | null }
  | { type: 'clip-failed'; id: number; message: string };

// The engine comes from this app, not from a CDN.
const absolute = (url: string) => new URL(url, self.location.origin).href;
env.wasmPaths = { mjs: absolute(ortLoaderUrl), wasm: absolute(ortWasmUrl) };

const SPEED = 1;
const reply = (message: KokoroReply, transfer: Transferable[] = []) =>
  self.postMessage(message, { transfer });
const describe = (err: unknown) => (err instanceof Error ? err.message : String(err));

let model: Promise<KokoroTTS> | null = null;
let cancelledUpTo = -1;
let line: Promise<void> = Promise.resolve();

// CPU on purpose. On WebGPU this model returned corrupt audio in every precision on an RDNA 4
// card, q8 was no faster there, and the GPU belongs to the game.
const load = () => {
  model ??= KokoroTTS.from_pretrained(KOKORO_MODEL, {
    dtype: 'q8',
    device: 'wasm',
    progress_callback: (p) => {
      if (p.status === 'progress' && p.file.endsWith('.onnx')) {
        reply({ type: 'progress', percent: Math.round(p.progress) });
      }
    },
  });
  return model;
};

const say = async (id: number, text: string, voice: KokoroVoiceId) => {
  // Generating blocks this thread, so let any waiting cancel message in first.
  await new Promise((resolve) => setTimeout(resolve));
  if (id <= cancelledUpTo) {
    reply({ type: 'clip', id, wav: null });
    return;
  }
  try {
    const { audio, sampling_rate } = await (await load()).generate(text, { voice, speed: SPEED });
    const samples = Array.isArray(audio) ? audio[0] : audio;
    if (!isPlayablePcm(samples)) throw new Error('The neural voice produced damaged audio.');
    const wav = pcmToWav(samples, sampling_rate);
    reply({ type: 'clip', id, wav }, [wav]);
  } catch (err) {
    reply({ type: 'clip-failed', id, message: describe(err) });
  }
};

self.onmessage = ({ data }: MessageEvent<KokoroRequest>) => {
  if (data.type === 'load') {
    load().then(
      () => reply({ type: 'ready' }),
      (err: unknown) => reply({ type: 'failed', message: describe(err) }),
    );
  } else if (data.type === 'cancel') {
    cancelledUpTo = Math.max(cancelledUpTo, data.upTo);
  } else {
    line = line.then(() => say(data.id, data.text, data.voice));
  }
};
