import type { ElevenLabsModelId } from '../data/elevenLabs';
import type { KokoroVoiceId } from '../data/kokoro';
import { createKokoroClient, type NeuralVoiceStatus } from './kokoroClient';
import { splitIntoPhrases, toSpeakable } from './sentences';
import { pickVoice } from './voices';

// A touch under normal speed sounds calm without falling behind the game.
const SPEAKING_RATE = 0.96;
const RETRY_AFTER_MS = 60_000;

/** 'os' is the browser's own voice, 'kokoro' runs on this PC, 'elevenlabs' is a paid service. */
export type VoiceEngine = 'os' | 'kokoro' | 'elevenlabs';

export interface VoiceConfig {
  engine: VoiceEngine;
  kokoroVoice: KokoroVoiceId;
  /** Empty when ElevenLabs is not set up. */
  elevenLabsVoiceId: string;
  elevenLabsModel: ElevenLabsModelId;
  /** Empty picks the most natural voice the browser offers. */
  browserVoice: string;
}

interface QueueItem {
  text: string;
  clip: Promise<Blob | null> | null;
}

/**
 * Speaks sentences one after another and can be silenced instantly. Kokoro and ElevenLabs prepare
 * the next sentence while the current one plays; the browser's voice steps in when they cannot.
 */
export function createSpeechQueue() {
  let handlers = {
    onStart: () => {},
    onIdle: () => {},
    onProblem: (_message: string) => {},
    onNeuralStatus: (_status: NeuralVoiceStatus) => {},
  };
  let config: VoiceConfig = {
    engine: 'os',
    kokoroVoice: 'af_heart',
    elevenLabsVoiceId: '',
    elevenLabsModel: 'eleven_flash_v2_5',
    browserVoice: '',
  };
  let queue: QueueItem[] = [];
  let isPlaying = false;
  let session = new AbortController();
  let stopCurrent: (() => void) | null = null;
  let lastFetch: Promise<unknown> = Promise.resolve();
  let previousText = '';
  let elevenLabsRetryAt = 0;
  let onlineVoiceRetryAt = 0;
  let kokoroRetryAt = 0;
  const kokoro = createKokoroClient((status) => handlers.onNeuralStatus(status));
  let audio: HTMLAudioElement | null = null;

  const synth = typeof window !== 'undefined' ? window.speechSynthesis : undefined;
  // Browsers load their voice list in the background; asking early has it ready for the first reply.
  synth?.getVoices();

  const fetchClip = async (
    text: string,
    before: string,
    signal: AbortSignal,
  ): Promise<Blob | null> => {
    if (signal.aborted || Date.now() < elevenLabsRetryAt) return null;
    try {
      const resp = await fetch('/api/speak', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text,
          previousText: before,
          voiceId: config.elevenLabsVoiceId,
          modelId: config.elevenLabsModel,
        }),
        signal,
      });
      if (resp.ok) return await resp.blob();
      const data = (await resp.json().catch(() => null)) as { error?: string } | null;
      // A bad key, plan or voice stays bad until the settings change; other errors may pass.
      const isPermanent = resp.status >= 400 && resp.status < 500;
      elevenLabsRetryAt = isPermanent ? Infinity : Date.now() + RETRY_AFTER_MS;
      handlers.onProblem(data?.error || 'ElevenLabs is not responding.');
    } catch {
      if (signal.aborted) return null;
      elevenLabsRetryAt = Date.now() + RETRY_AFTER_MS;
      handlers.onProblem('ElevenLabs could not be reached.');
    }
    return null;
  };

  /** Loads the neural voice if it is selected. Until it is ready, the browser's voice speaks. */
  const warmUp = async () => {
    if (config.engine !== 'kokoro' || kokoro.isReady || Date.now() < kokoroRetryAt) return;
    if (!(await kokoro.load()) && config.engine === 'kokoro') {
      kokoroRetryAt = Date.now() + RETRY_AFTER_MS;
      handlers.onProblem('The free neural voice could not load.');
    }
  };

  const makeClip = (text: string, signal: AbortSignal): Promise<Blob | null> =>
    kokoro.say(text, config.kokoroVoice).catch(() => {
      if (!signal.aborted) handlers.onProblem('The free neural voice failed on a sentence.');
      return null;
    });

  const playClip = (clip: Blob) =>
    new Promise<boolean>((resolve) => {
      audio ??= new Audio();
      const player = audio;
      const url = URL.createObjectURL(clip);
      let isDone = false;
      // The player is shared, so a clip that already ended must not touch the one after it.
      const finish = (played: boolean) => {
        if (isDone) return;
        isDone = true;
        stopCurrent = null;
        player.onended = player.onerror = null;
        player.pause();
        URL.revokeObjectURL(url);
        resolve(played);
      };
      stopCurrent = () => finish(true);
      player.onended = () => finish(true);
      player.onerror = () => finish(false);
      player.src = url;
      player.play().then(
        () => {
          if (!isDone) handlers.onStart();
        },
        () => finish(false),
      );
    });

  const sayWithBrowser = (text: string) =>
    new Promise<void>((resolve) => {
      if (!synth) {
        resolve();
        return;
      }
      const start = (localOnly: boolean) => {
        const utterance = new SpeechSynthesisUtterance(text);
        const voice = pickVoice(synth.getVoices(), config.browserVoice, localOnly);
        if (voice) {
          utterance.voice = voice;
          utterance.lang = voice.lang;
        }
        utterance.rate = SPEAKING_RATE;
        let isDone = false;
        const finish = () => {
          if (isDone) return;
          isDone = true;
          stopCurrent = null;
          resolve();
        };
        // Held by this closure until it ends, or Chrome may garbage-collect it mid-sentence.
        stopCurrent = () => {
          finish();
          synth.cancel();
        };
        utterance.onstart = () => {
          if (!isDone) handlers.onStart();
        };
        utterance.onend = finish;
        utterance.onerror = () => {
          if (isDone) return;
          // The browser's natural voices are streamed too: say it with an installed one instead.
          if (voice && !voice.localService && !localOnly) {
            isDone = true;
            onlineVoiceRetryAt = Date.now() + RETRY_AFTER_MS;
            start(true);
          } else {
            finish();
          }
        };
        synth.speak(utterance);
      };
      start(Date.now() < onlineVoiceRetryAt);
    });

  const playAll = async () => {
    isPlaying = true;
    const { signal } = session;
    for (let item = queue.shift(); item; item = queue.shift()) {
      const clip = await item.clip;
      if (signal.aborted) return;
      const played = clip ? await playClip(clip) : false;
      if (signal.aborted) return;
      if (!played) await sayWithBrowser(item.text);
      if (signal.aborted) return;
    }
    isPlaying = false;
    handlers.onIdle();
  };

  return {
    listen(next: typeof handlers) {
      handlers = next;
    },
    configure(next: VoiceConfig) {
      config = next;
      elevenLabsRetryAt = 0;
      onlineVoiceRetryAt = 0;
      kokoroRetryAt = 0;
      if (next.engine !== 'kokoro') kokoro.unload();
    },
    warmUp,
    speak(raw: string) {
      const text = toSpeakable(raw);
      if (!text) return;
      const { signal } = session;
      if (config.engine === 'kokoro' && kokoro.isReady) {
        // Kokoro makes a whole phrase before any of it can play, so shorter phrases start sooner.
        for (const phrase of splitIntoPhrases(text)) {
          queue.push({ text: phrase, clip: makeClip(phrase, signal) });
        }
        if (!isPlaying) void playAll();
        return;
      }
      void warmUp();

      let clip: QueueItem['clip'] = null;
      const usesElevenLabs = config.engine === 'elevenlabs' && config.elevenLabsVoiceId;
      if (usesElevenLabs && Date.now() >= elevenLabsRetryAt) {
        const before = previousText;
        // One request at a time stays within the smallest plan's limit.
        clip = lastFetch.then(() => fetchClip(text, before, signal));
        lastFetch = clip;
      }
      previousText = text;
      queue.push({ text, clip });
      if (!isPlaying) void playAll();
    },
    cancel() {
      const wasPlaying = isPlaying;
      session.abort();
      session = new AbortController();
      queue = [];
      lastFetch = Promise.resolve();
      previousText = '';
      isPlaying = false;
      kokoro.cancel();
      stopCurrent?.();
      if (wasPlaying) handlers.onIdle();
    },
    get isActive() {
      return isPlaying;
    },
    dispose() {
      kokoro.unload();
    },
  };
}
