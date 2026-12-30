import type { MicVAD } from '@ricky0123/vad-web';
import ortLoaderUrl from 'onnxruntime-web/ort-wasm-simd-threaded.mjs?url';
import ortWasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url';

/**
 * Listens for the player's voice with Silero VAD, entirely on this PC. Meant to run only while the
 * co-pilot is talking: when it is off, the microphone is released and no audio is processed.
 */
export function createBargeInDetector(handlers: {
  onSpeech: () => void;
  onProblem: (message: string) => void;
}) {
  let vad: MicVAD | null = null;
  let creating: Promise<MicVAD> | null = null;
  let context: AudioContext | null = null;
  let isWanted = false;
  let isRunning = false;
  let isBusy = false;
  let isDestroyed = false;

  const create = async () => {
    const { MicVAD } = await import('@ricky0123/vad-web');
    context = new AudioContext();
    return MicVAD.new({
      model: 'v5',
      startOnLoad: false,
      audioContext: context,
      // Served by the plugin in vite.config.ts.
      baseAssetPath: '/vad/',
      ortConfig: (ort) => {
        ort.env.logLevel = 'error';
        ort.env.wasm.numThreads = 1;
        ort.env.wasm.wasmPaths = {
          mjs: new URL(ortLoaderUrl, location.origin).href,
          wasm: new URL(ortWasmUrl, location.origin).href,
        };
      },
      // Stricter than the default 0.3, so breathing and key clicks do not cut the voice off.
      positiveSpeechThreshold: 0.6,
      negativeSpeechThreshold: 0.45,
      onSpeechStart: () => {
        if (isWanted) handlers.onSpeech();
      },
    });
  };

  /** Loads the model without opening the microphone, so the first reply can be interrupted too. */
  const prepare = async () => {
    creating ??= create();
    vad = await creating;
    return vad;
  };

  // Starting and stopping are slow, so requests that arrive meanwhile are settled afterwards.
  const settle = async () => {
    if (isBusy) return;
    isBusy = true;
    try {
      while (isRunning !== isWanted) {
        if (isWanted) {
          const ready = await prepare();
          if (!isWanted) continue;
          await context?.resume();
          await ready.start();
          isRunning = true;
        } else {
          await vad?.pause();
          await context?.suspend();
          isRunning = false;
        }
      }
    } catch (err) {
      isWanted = false;
      isRunning = false;
      vad = null;
      creating = null;
      void context?.close();
      context = null;
      const isDenied = err instanceof DOMException && err.name === 'NotAllowedError';
      handlers.onProblem(
        isDenied
          ? 'Speak-to-interrupt needs microphone access.'
          : 'Speak-to-interrupt could not start.',
      );
    } finally {
      isBusy = false;
    }
    if (isDestroyed) {
      void vad?.destroy().catch(() => {});
      void context?.close().catch(() => {});
      vad = null;
      creating = null;
      context = null;
    }
  };

  // A failure here is reported when listening is actually needed.
  void prepare().then(
    () => {
      if (isDestroyed) void settle();
      else if (!isRunning && !isWanted) void context?.suspend();
    },
    () => {
      creating = null;
    },
  );

  return {
    setListening(next: boolean) {
      if (isDestroyed || next === isWanted) return;
      isWanted = next;
      void settle();
    },
    destroy() {
      isDestroyed = true;
      isWanted = false;
      void settle();
    },
  };
}
