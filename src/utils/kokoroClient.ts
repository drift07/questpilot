import type { KokoroVoiceId } from '../data/kokoro';
import type { KokoroReply, KokoroRequest } from '../workers/kokoro.worker';

export type NeuralVoiceStatus =
  | { state: 'off' | 'ready' }
  | { state: 'loading'; percent: number }
  | { state: 'failed'; message: string };

/** Runs Kokoro in its own thread. Nothing is downloaded or started before `load`. */
export function createKokoroClient(onStatus: (status: NeuralVoiceStatus) => void) {
  let worker: Worker | null = null;
  let loading: Promise<boolean> | null = null;
  let status: NeuralVoiceStatus = { state: 'off' };
  let lastId = 0;
  const waiting = new Map<number, { done: (b: Blob | null) => void; fail: (e: Error) => void }>();

  const setStatus = (next: NeuralVoiceStatus) => {
    status = next;
    onStatus(next);
  };
  const post = (message: KokoroRequest) => worker?.postMessage(message);

  /** Ends the thread, which also frees the few hundred MB the model uses. */
  const shutDown = (next: NeuralVoiceStatus) => {
    worker?.terminate();
    worker = null;
    loading = null;
    for (const { done } of waiting.values()) done(null);
    waiting.clear();
    setStatus(next);
  };

  return {
    get isReady() {
      return status.state === 'ready';
    },
    /** Resolves to whether the voice can be used. */
    load(): Promise<boolean> {
      loading ??= new Promise((resolve) => {
        setStatus({ state: 'loading', percent: 0 });
        const current = new Worker(new URL('../workers/kokoro.worker.ts', import.meta.url), {
          type: 'module',
        });
        worker = current;
        const fail = (message: string) => {
          if (worker === current) shutDown({ state: 'failed', message });
          resolve(false);
        };
        current.onerror = (e) => fail(e.message || 'The neural voice could not start.');
        current.onmessage = ({ data }: MessageEvent<KokoroReply>) => {
          if (data.type === 'ready') {
            setStatus({ state: 'ready' });
            resolve(true);
          } else if (data.type === 'progress') {
            if (status.state === 'loading') setStatus({ state: 'loading', percent: data.percent });
          } else if (data.type === 'failed') {
            fail(data.message);
          } else {
            const item = waiting.get(data.id);
            waiting.delete(data.id);
            if (data.type === 'clip-failed') item?.fail(new Error(data.message));
            else item?.done(data.wav && new Blob([data.wav], { type: 'audio/wav' }));
          }
        };
        post({ type: 'load' });
      });
      return loading;
    },
    say(text: string, voice: KokoroVoiceId): Promise<Blob | null> {
      const id = ++lastId;
      return new Promise((done, fail) => {
        waiting.set(id, { done, fail });
        post({ type: 'say', id, text, voice });
      });
    },
    /** Drops everything asked for so far. */
    cancel() {
      post({ type: 'cancel', upTo: lastId });
      for (const { done } of waiting.values()) done(null);
      waiting.clear();
    },
    unload() {
      if (worker || status.state !== 'off') shutDown({ state: 'off' });
    },
  };
}
