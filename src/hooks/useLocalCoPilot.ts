import { useCallback, useEffect, useRef, useState } from 'react';
import { PROVIDER_PRESETS } from '../data/providers';
import type {
  CpuProfile,
  ProviderConfig,
  TranscriptEntry,
  WalkthroughRoadmap,
} from '../types/roadmap';
import { streamCopilotTurn } from '../utils/copilotClient';
import {
  createWatchBackoff,
  DIFF_HEIGHT,
  DIFF_PIXELS,
  DIFF_WIDTH,
  diffPercent,
  diffSourceRect,
  effectiveThreshold,
  isMajorSceneChange,
  writeLuma,
} from '../utils/pixelDiff';
import { listenForPushToTalk } from '../utils/pushToTalk';
import { createSentenceChunker } from '../utils/sentences';
import { createBargeInDetector } from '../utils/bargeInDetector';
import type { NeuralVoiceStatus } from '../utils/kokoroClient';
import { createSpeechQueue, type VoiceConfig } from '../utils/speechQueue';
import { createSteadyTimer } from '../utils/steadyTimer';
import { executeToolCalls, type ToolCallbacks } from '../utils/toolCalls';

export type MicMode = 'open_mic' | 'push_to_talk' | 'muted';
export type ScreenSourceMode = 'none' | 'display_share' | 'demo_simulation';

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  length: number;
  [index: number]: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: {
    length: number;
    [index: number]: SpeechRecognitionResultLike;
  };
}

interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((ev: SpeechRecognitionEventLike) => void) | null;
  onspeechstart: (() => void) | null;
  onerror: ((ev: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

interface UseLocalCoPilotOptions extends ToolCallbacks {
  roadmap: WalkthroughRoadmap;
  providerConfig: ProviderConfig;
  cpuProfile: CpuProfile;
  diffSensitivity: number;
  ignoreHudEdges: boolean;
  proactiveAlerts: boolean;
  ttsEnabled: boolean;
  voiceConfig: VoiceConfig;
  /** Silero VAD: speaking stops the voice, whichever microphone mode is on. */
  vadBargeIn: boolean;
  currentVideoTimeSec: number;
}

interface ActiveTurn {
  controller: AbortController;
  mode: 'interactive' | 'autonomous_watch';
  userMessage: string;
  hasReply: boolean;
  /** The player spoke over this reply: keep showing it, stop reading it aloud. */
  isSilenced: boolean;
}

type TurnOutcome = 'replied' | 'no_alert' | 'blind' | 'failed' | 'superseded';

interface ChatHistoryTurn {
  role: 'user' | 'assistant';
  content: string;
}

export const CPU_PROFILE_SPECS: Record<
  CpuProfile,
  { intervalMs: number; maxWidth: number; jpegQuality: number; diffThresholdPct: number; label: string }
> = {
  eco: {
    intervalMs: 8000,
    maxWidth: 512,
    jpegQuality: 0.52,
    diffThresholdPct: 4.0,
    label: 'Ultra-Low CPU Eco (8-20s adaptive · 512px)',
  },
  balanced: {
    intervalMs: 4000,
    maxWidth: 640,
    jpegQuality: 0.6,
    diffThresholdPct: 2.5,
    label: 'Balanced Watch (4-10s adaptive · 640px)',
  },
  manual_only: {
    intervalMs: 0,
    maxWidth: 768,
    jpegQuality: 0.65,
    diffThresholdPct: 0,
    label: 'Manual Scan Only (0% background CPU)',
  },
};

export function useLocalCoPilot({
  roadmap,
  providerConfig,
  cpuProfile,
  diffSensitivity,
  ignoreHudEdges,
  proactiveAlerts,
  ttsEnabled,
  voiceConfig,
  vadBargeIn,
  currentVideoTimeSec,
  onUpdateMilestoneStatus,
  onSeekVideo,
  onControlPlayback,
  onPushAlert,
}: UseLocalCoPilotOptions) {
  const [isActive, setIsActive] = useState(false);
  const [agentActivity, setAgentActivity] = useState<'idle' | 'listening' | 'thinking' | 'speaking'>(
    'idle',
  );
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [micMode, setMicMode] = useState<MicMode>('open_mic');
  const [isPttPressed, setIsPttPressed] = useState(false);
  const [speechSupported] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    const w = window as unknown as {
      SpeechRecognition?: unknown;
      webkitSpeechRecognition?: unknown;
    };
    return Boolean(w.SpeechRecognition || w.webkitSpeechRecognition);
  });

  const [screenMode, setScreenMode] = useState<ScreenSourceMode>('none');
  const [framesAnalyzedCount, setFramesAnalyzedCount] = useState(0);
  const [framesSkippedCount, setFramesSkippedCount] = useState(0);
  const [lastFrameSizeKb, setLastFrameSizeKb] = useState(0);
  const [lastDiffPct, setLastDiffPct] = useState(0);
  const [watchIntervalMs, setWatchIntervalMs] = useState(0);
  const [blindModel, setBlindModel] = useState<string | null>(null);
  const [isBusy, setIsBusy] = useState(false);
  const [transcripts, setTranscripts] = useState<TranscriptEntry[]>([]);

  const screenPreviewVideoRef = useRef<HTMLVideoElement | null>(null);
  const screenStreamRef = useRef<MediaStream | null>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const demoAnimIntervalRef = useRef<number | null>(null);
  const demoImageRef = useRef<HTMLImageElement | null>(null);
  const demoTickRef = useRef(0);
  const turnRef = useRef<ActiveTurn | null>(null);
  // Bumped whenever a capture starts or stops, so a slow permission prompt cannot revive it.
  const captureSessionRef = useRef(0);
  const recognitionRestartRef = useRef<number | undefined>(undefined);

  // Reusable tiny offscreen canvases (zero per-tick DOM allocation -> ultra-low GC & CPU)
  const diffCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const encodeCanvasRef = useRef<HTMLCanvasElement | null>(null);
  // Two fixed buffers that swap roles, so checking a frame allocates nothing.
  const lumaRef = useRef({
    current: new Uint8Array(DIFF_PIXELS),
    previous: new Uint8Array(DIFF_PIXELS),
    hasPrevious: false,
  });
  const historyRef = useRef<ChatHistoryTurn[]>([]);

  // Mutable refs synchronized outside render (React 19 Compiler compliant)
  const isActiveRef = useRef(isActive);
  const micModeRef = useRef(micMode);
  const providerConfigRef = useRef(providerConfig);
  const cpuProfileRef = useRef(cpuProfile);
  const ttsEnabledRef = useRef(ttsEnabled);
  const diffSettingsRef = useRef({ diffSensitivity, ignoreHudEdges });
  const roadmapRef = useRef(roadmap);
  const videoTimeRef = useRef(currentVideoTimeSec);
  const callbacksRef = useRef({
    onUpdateMilestoneStatus,
    onSeekVideo,
    onControlPlayback,
    onPushAlert,
  });

  useEffect(() => {
    isActiveRef.current = isActive;
    micModeRef.current = micMode;
    providerConfigRef.current = providerConfig;
    cpuProfileRef.current = cpuProfile;
    ttsEnabledRef.current = ttsEnabled;
    diffSettingsRef.current = { diffSensitivity, ignoreHudEdges };
    roadmapRef.current = roadmap;
    videoTimeRef.current = currentVideoTimeSec;
    callbacksRef.current = {
      onUpdateMilestoneStatus,
      onSeekVideo,
      onControlPlayback,
      onPushAlert,
    };
  }, [
    cpuProfile,
    currentVideoTimeSec,
    diffSensitivity,
    ignoreHudEdges,
    isActive,
    micMode,
    onControlPlayback,
    onPushAlert,
    onSeekVideo,
    onUpdateMilestoneStatus,
    providerConfig,
    roadmap,
    ttsEnabled,
  ]);

  const appendTranscript = useCallback(
    (source: TranscriptEntry['source'], text: string, isFinal = true, idOverride?: string) => {
      const cleaned = text.trim();
      if (!cleaned) return;
      const entryId = idOverride || `${source}-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`;
      setTranscripts((prev) => {
        const idx = prev.findIndex((t) => t.id === entryId);
        if (idx >= 0) {
          const next = [...prev];
          next[idx] = { ...next[idx], text: cleaned, isFinal, updatedAt: Date.now() };
          return next;
        }
        return [
          ...prev.slice(-38),
          { id: entryId, source, text: cleaned, isFinal, updatedAt: Date.now() },
        ];
      });
    },
    [],
  );

  const removeTranscript = useCallback((id: string) => {
    setTranscripts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const settleActivity = useCallback(() => {
    setAgentActivity(
      turnRef.current?.mode === 'interactive'
        ? 'thinking'
        : isActiveRef.current
          ? 'listening'
          : 'idle',
    );
  }, []);

  const [neuralStatus, setNeuralStatus] = useState<NeuralVoiceStatus>({ state: 'off' });
  const [speech] = useState(createSpeechQueue);
  useEffect(() => {
    speech.listen({
      onStart: () => setAgentActivity('speaking'),
      onIdle: settleActivity,
      onProblem: (message) =>
        appendTranscript(
          'system',
          `${message} Using the browser voice instead.`,
          true,
          'voice-problem',
        ),
      onNeuralStatus: setNeuralStatus,
    });
  }, [appendTranscript, settleActivity, speech]);
  useEffect(() => {
    speech.configure(voiceConfig);
  }, [speech, voiceConfig]);
  useEffect(() => {
    if (isActive && ttsEnabled) void speech.warmUp();
  }, [isActive, speech, ttsEnabled, voiceConfig]);
  useEffect(() => () => speech.dispose(), [speech]);

  // Only the latest press counts: the first one may still be waiting for the voice to download.
  const previewRef = useRef(0);
  const previewVoice = useCallback(() => {
    speech.cancel();
    const request = ++previewRef.current;
    void speech.warmUp().then(() => {
      if (request !== previewRef.current) return;
      speech.speak('Hi, I am your co-pilot. Scholar Orin is just down those stairs. Take your time.');
    });
  }, [speech]);

  /** Instant barge-in: stops the voice and keeps the rest of the current reply silent. */
  const cancelSpeech = useCallback(() => {
    if (turnRef.current) turnRef.current.isSilenced = true;
    speech.cancel();
  }, [speech]);

  const detectorRef = useRef<ReturnType<typeof createBargeInDetector> | null>(null);
  useEffect(() => {
    if (!vadBargeIn) return;
    const detector = createBargeInDetector({
      onSpeech: cancelSpeech,
      onProblem: (message) => appendTranscript('system', message, true, 'vad-problem'),
    });
    detectorRef.current = detector;
    return () => {
      detectorRef.current = null;
      detector.destroy();
    };
  }, [appendTranscript, cancelSpeech, vadBargeIn]);
  const isTalking = agentActivity === 'speaking';
  useEffect(() => {
    detectorRef.current?.setListening(isTalking && micMode !== 'muted');
  }, [isTalking, micMode, vadBargeIn]);

  /** Compares the shared screen with the last frame that was checked (48x27, under 0.2 ms). */
  const readScene = useCallback((): { diffPct: number; isMajor: boolean } | null => {
    const videoEl = screenPreviewVideoRef.current;
    if (!screenStreamRef.current || !videoEl || videoEl.readyState < 2) return null;

    if (!diffCanvasRef.current) {
      const canvas = document.createElement('canvas');
      canvas.width = DIFF_WIDTH;
      canvas.height = DIFF_HEIGHT;
      diffCanvasRef.current = canvas;
    }
    const ctx = diffCanvasRef.current.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;

    const { sx, sy, sw, sh } = diffSourceRect(
      videoEl.videoWidth,
      videoEl.videoHeight,
      diffSettingsRef.current.ignoreHudEdges,
    );
    ctx.drawImage(videoEl, sx, sy, sw, sh, 0, 0, DIFF_WIDTH, DIFF_HEIGHT);
    const luma = lumaRef.current;
    writeLuma(ctx.getImageData(0, 0, DIFF_WIDTH, DIFF_HEIGHT).data, luma.current);

    const scene = luma.hasPrevious
      ? {
          diffPct: diffPercent(luma.current, luma.previous),
          isMajor: isMajorSceneChange(luma.current, luma.previous),
        }
      : { diffPct: 100, isMajor: true };
    setLastDiffPct(scene.diffPct);
    return scene;
  }, []);

  /** Encodes the current frame and makes it the reference for later comparisons. */
  const captureFrame = useCallback((): string => {
    const videoEl = screenPreviewVideoRef.current;
    if (!videoEl) return '';
    const luma = lumaRef.current;
    [luma.current, luma.previous] = [luma.previous, luma.current];
    luma.hasPrevious = true;

    const spec = CPU_PROFILE_SPECS[cpuProfileRef.current];
    encodeCanvasRef.current ??= document.createElement('canvas');
    const canvas = encodeCanvasRef.current;
    const srcW = videoEl.videoWidth || 1280;
    const srcH = videoEl.videoHeight || 720;
    const scale = Math.min(1, spec.maxWidth / Math.max(srcW, srcH));
    const targetW = Math.max(160, Math.round(srcW * scale));
    const targetH = Math.max(90, Math.round(srcH * scale));
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return '';
    ctx.drawImage(videoEl, 0, 0, targetW, targetH);
    const base64 = canvas.toDataURL('image/jpeg', spec.jpegQuality).split(',')[1] || '';
    setLastFrameSizeKb(Math.round(((base64.length * 3) / 4 / 1024) * 10) / 10);
    return base64;
  }, []);

  const runCoPilotTurn = useCallback(
    async (opts: {
      mode: ActiveTurn['mode'];
      userMessage?: string;
      /** Speech arrives in pieces: join this one to a question that has no reply yet. */
      continuesSpeech?: boolean;
    }): Promise<TurnOutcome> => {
      const isInteractive = opts.mode === 'interactive';
      const previous = turnRef.current;
      if (!isInteractive && previous) return 'superseded';

      let userMessage = opts.userMessage || '';
      if (
        opts.continuesSpeech &&
        previous?.mode === 'interactive' &&
        !previous.hasReply &&
        previous.userMessage
      ) {
        userMessage = `${previous.userMessage} ${userMessage}`;
      }

      const turn: ActiveTurn = {
        controller: new AbortController(),
        mode: opts.mode,
        userMessage,
        hasReply: false,
        isSilenced: false,
      };
      previous?.controller.abort();
      turnRef.current = turn;

      if (isInteractive) {
        speech.cancel();
        if (opts.userMessage && !opts.continuesSpeech) {
          appendTranscript('user', opts.userMessage, true);
        }
        setIsBusy(true);
        setErrorMessage(null);
        setAgentActivity('thinking');
      }

      const cfg = providerConfigRef.current;
      const roadmapAtStart = roadmapRef.current;
      const transcriptId = `model-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`;
      const chunker = createSentenceChunker();
      let shown = '';

      // Sentence by sentence, not token by token: fewer renders, and speech can start early.
      const release = (sentences: string[]) => {
        for (const sentence of sentences) {
          shown = shown ? `${shown} ${sentence}` : sentence;
          if (ttsEnabledRef.current && !turn.isSilenced) speech.speak(sentence);
        }
        if (sentences.length > 0) appendTranscript('model', shown, false, transcriptId);
      };

      try {
        const imageBase64 = readScene() ? captureFrame() : '';
        const result = await streamCopilotTurn(
          cfg,
          {
            mode: opts.mode,
            userMessage,
            imageBase64,
            currentVideoTimeSec: videoTimeRef.current,
            roadmap: roadmapAtStart,
            history: isInteractive ? historyRef.current.slice(-6) : [],
          },
          {
            onDelta: (text) => {
              if (turnRef.current !== turn) return;
              turn.hasReply = true;
              release(chunker.push(text));
            },
            onReset: () => {
              if (turnRef.current !== turn) return;
              chunker.reset();
              shown = '';
              speech.cancel();
              removeTranscript(transcriptId);
            },
          },
          turn.controller.signal,
        );
        if (turnRef.current !== turn) return 'superseded';

        const cannotSee = Boolean(imageBase64) && Boolean(result.missing?.includes('vision'));
        if (imageBase64 && !cannotSee) setFramesAnalyzedCount((c) => c + 1);
        if (cannotSee) {
          const modelKey = `${cfg.baseUrl}|${cfg.model}`;
          setBlindModel(modelKey);
          // A fixed ID updates the existing notice instead of repeating it every turn.
          appendTranscript(
            'system',
            `${cfg.model} cannot read images, so screen watch is off. It still answers from the roadmap. Pick a vision model in Settings to turn it back on.`,
            true,
            `blind-${modelKey}`,
          );
          if (!isInteractive) return 'blind';
        }

        if (result.fallbackFrom) {
          const cause = result.fallbackReason === 'limit' ? 'has reached its limit' : 'is overloaded';
          appendTranscript(
            'system',
            `${result.fallbackFrom} ${cause}, so ${result.model} is answering. QuestPilot tries it again after 10 minutes.`,
            true,
            `fallback-${result.fallbackFrom}`,
          );
        }

        release(chunker.flush());

        // The objective IDs belong to the roadmap this turn was asked about.
        const performed =
          roadmapRef.current.id === roadmapAtStart.id
            ? executeToolCalls(result.toolCalls, roadmapAtStart.milestones, callbacksRef.current)
            : [];

        const reply = result.replyText.trim();
        if (reply) {
          appendTranscript('model', reply, true, transcriptId);
        } else if (performed.length > 0) {
          // Some models only call a tool. Say what happened so the player is not left guessing.
          release([performed.join(' ')]);
          appendTranscript('model', performed.join(' '), true, transcriptId);
        }
        if (isInteractive) {
          historyRef.current = [
            ...historyRef.current.slice(-4),
            { role: 'user', content: userMessage || 'Check my screen.' },
            { role: 'assistant', content: reply || performed.join(' ') || 'Done.' },
          ];
        }
        return result.isNoAlert ? 'no_alert' : 'replied';
      } catch (err: unknown) {
        if (turn.controller.signal.aborted || turnRef.current !== turn) return 'superseded';
        setErrorMessage(err instanceof Error ? err.message : 'Co-Pilot request error.');
        return 'failed';
      } finally {
        if (turnRef.current === turn) {
          turnRef.current = null;
          if (isInteractive) setIsBusy(false);
          if (!speech.isActive) settleActivity();
        }
      }
    },
    [appendTranscript, captureFrame, readScene, removeTranscript, settleActivity, speech],
  );

  const abortTurn = useCallback(() => {
    turnRef.current?.controller.abort();
    turnRef.current = null;
    setIsBusy(false);
  }, []);

  /** Finishing keeps the words already heard; discarding drops them. */
  const stopVoiceRecognition = useCallback((ending: 'finish' | 'discard') => {
    window.clearTimeout(recognitionRestartRef.current);
    const rec = recognitionRef.current;
    recognitionRef.current = null;
    if (!rec) return;
    try {
      if (ending === 'finish') {
        rec.stop();
      } else {
        rec.onresult = null;
        rec.abort();
      }
    } catch {
      // Ignore stop race
    }
  }, []);

  const startVoiceRecognition = useCallback(() => {
    if (!speechSupported) return;
    stopVoiceRecognition('discard');

    const w = window as unknown as {
      SpeechRecognition?: new () => SpeechRecognitionLike;
      webkitSpeechRecognition?: new () => SpeechRecognitionLike;
    };
    const SpeechRec = w.SpeechRecognition || w.webkitSpeechRecognition;
    if (!SpeechRec) return;

    const rec = new SpeechRec();
    rec.continuous = true;
    rec.interimResults = true;
    rec.lang = 'en-US';

    let interimId = `usr-live-${Date.now()}`;
    let restartDelayMs = 350;

    // Instant simultaneous barge-in: cut off AI speech the moment player starts speaking
    rec.onspeechstart = () => {
      // This also fires on a cough, which must not mute an answer that has yet to start.
      if (turnRef.current?.hasReply === false) speech.cancel();
      else cancelSpeech();
    };

    rec.onresult = (ev) => {
      restartDelayMs = 350;
      let interim = '';
      let finalChunk = '';
      for (let i = ev.resultIndex; i < ev.results.length; i++) {
        const res = ev.results[i];
        const text = res[0]?.transcript || '';
        if (res.isFinal) finalChunk += text;
        else interim += text;
      }

      if (interim.trim()) {
        cancelSpeech();
        appendTranscript('user', interim, false, interimId);
      }

      if (finalChunk.trim()) {
        const finalized = finalChunk.trim();
        appendTranscript('user', finalized, true, interimId);
        interimId = `usr-live-${Date.now()}`;
        void runCoPilotTurn({
          mode: 'interactive',
          userMessage: finalized,
          continuesSpeech: true,
        });
      }
    };

    rec.onerror = (ev) => {
      if (
        ev.error === 'not-allowed' ||
        ev.error === 'service-not-allowed' ||
        ev.error === 'audio-capture'
      ) {
        // Restarting would only fail again, several times a second.
        if (recognitionRef.current === rec) recognitionRef.current = null;
        setErrorMessage(
          'Microphone unavailable or permission denied. You can still type questions below or click Scan Screen.',
        );
      } else if (ev.error === 'network') {
        restartDelayMs = 10_000;
      }
    };

    rec.onend = () => {
      // The browser ends a session after a silence; continuous mode picks it straight back up.
      if (recognitionRef.current !== rec || micModeRef.current !== 'open_mic') return;
      recognitionRestartRef.current = window.setTimeout(() => {
        if (recognitionRef.current !== rec) return;
        try {
          rec.start();
        } catch {
          // Ignore already-started race
        }
      }, restartDelayMs);
    };

    recognitionRef.current = rec;
    try {
      rec.start();
    } catch {
      recognitionRef.current = null;
    }
  }, [
    appendTranscript,
    cancelSpeech,
    runCoPilotTurn,
    speech,
    speechSupported,
    stopVoiceRecognition,
  ]);

  // Sync voice recognition lifecycle with Active + MicMode + PTT
  useEffect(() => {
    if (!isActive || micMode === 'muted') {
      stopVoiceRecognition('discard');
    } else if (micMode === 'open_mic') {
      startVoiceRecognition();
    } else if (isPttPressed) {
      cancelSpeech();
      startVoiceRecognition();
    } else {
      stopVoiceRecognition('finish');
    }
  }, [cancelSpeech, isActive, isPttPressed, micMode, startVoiceRecognition, stopVoiceRecognition]);

  // Push-to-Talk shortcut (hold V or Space) while this window has focus
  useEffect(() => {
    if (!isActive || micMode !== 'push_to_talk') return;
    return listenForPushToTalk(window, setIsPttPressed);
  }, [isActive, micMode]);

  const modelKey = `${providerConfig.baseUrl}|${providerConfig.model}`;
  const isWatching =
    isActive &&
    proactiveAlerts &&
    screenMode !== 'none' &&
    blindModel !== modelKey &&
    CPU_PROFILE_SPECS[cpuProfile].intervalMs > 0;

  // Autonomous watch. The interval stretches while nothing happens (8s -> 14s -> 20s on eco). In
  // between, a pixel check still runs at the base pace so a new scene is noticed right away.
  useEffect(() => {
    if (!isWatching) return;
    const spec = CPU_PROFILE_SPECS[cpuProfile];
    const backoff = createWatchBackoff(spec.intervalMs);
    let isDisposed = false;
    let dueAt = performance.now() + backoff.intervalMs;

    const check = async () => {
      if (turnRef.current) return;
      const scene = readScene();
      if (!scene) return;
      if (scene.isMajor) backoff.reset();
      else if (performance.now() < dueAt - 50) return;

      const threshold = effectiveThreshold(
        spec.diffThresholdPct,
        diffSettingsRef.current.diffSensitivity,
      );
      if (scene.diffPct < threshold) {
        setFramesSkippedCount((c) => c + 1);
        backoff.idle();
      } else {
        const outcome = await runCoPilotTurn({ mode: 'autonomous_watch' });
        if (outcome === 'replied') backoff.reset();
        else if (outcome !== 'superseded') backoff.idle();
      }
      dueAt = performance.now() + backoff.intervalMs;
      if (!isDisposed) setWatchIntervalMs(backoff.intervalMs);
    };

    const timer = createSteadyTimer(() => {
      void check().finally(() => {
        if (isDisposed) return;
        const untilDue = dueAt - performance.now();
        timer.schedule(untilDue > 0 ? Math.min(spec.intervalMs, untilDue) : spec.intervalMs);
      });
    });
    timer.schedule(spec.intervalMs);

    return () => {
      isDisposed = true;
      timer.dispose();
      setWatchIntervalMs(0);
    };
  }, [cpuProfile, isWatching, readScene, runCoPilotTurn]);

  // Frames cropped differently cannot be compared.
  useEffect(() => {
    lumaRef.current.hasPrevious = false;
  }, [ignoreHudEdges]);

  const stopScreenMonitoring = useCallback(() => {
    captureSessionRef.current += 1;
    if (demoAnimIntervalRef.current !== null) {
      window.clearInterval(demoAnimIntervalRef.current);
      demoAnimIntervalRef.current = null;
    }
    if (screenStreamRef.current) {
      for (const track of screenStreamRef.current.getTracks()) {
        track.stop();
      }
      screenStreamRef.current = null;
    }
    if (screenPreviewVideoRef.current) {
      screenPreviewVideoRef.current.srcObject = null;
    }
    lumaRef.current.hasPrevious = false;
    setScreenMode('none');
  }, []);

  const startDisplayScreenShare = useCallback(async () => {
    stopScreenMonitoring();
    const session = captureSessionRef.current;
    try {
      // Request ultra-low 2 FPS screen capture from OS compositor to keep game FPS untouched!
      const displayStream = await navigator.mediaDevices.getDisplayMedia({
        video: {
          width: { ideal: 960, max: 1280 },
          height: { ideal: 540, max: 720 },
          frameRate: { ideal: 2, max: 4 },
        },
        audio: false,
      });

      if (captureSessionRef.current !== session) {
        for (const track of displayStream.getTracks()) track.stop();
        return;
      }

      displayStream.getVideoTracks()[0]?.addEventListener('ended', () => {
        if (screenStreamRef.current === displayStream) stopScreenMonitoring();
      });

      screenStreamRef.current = displayStream;
      setScreenMode('display_share');
      if (screenPreviewVideoRef.current) {
        screenPreviewVideoRef.current.srcObject = displayStream;
        await screenPreviewVideoRef.current.play().catch(() => {});
      }
    } catch (err: unknown) {
      if (err instanceof DOMException && err.name === 'NotAllowedError') return;
      setErrorMessage(
        err instanceof Error ? err.message : 'Unable to capture gameplay screen share.',
      );
    }
  }, [stopScreenMonitoring]);

  const startDemoSimulatedFeed = useCallback(async () => {
    stopScreenMonitoring();
    const session = captureSessionRef.current;
    const simCanvas = document.createElement('canvas');
    simCanvas.width = 640;
    simCanvas.height = 360;
    const ctx = simCanvas.getContext('2d');
    if (!ctx) return;

    if (!demoImageRef.current) {
      const img = new Image();
      img.src = '/demo-gameplay.jpg';
      await new Promise<void>((resolve) => {
        img.onload = () => resolve();
        img.onerror = () => resolve();
      });
      demoImageRef.current = img;
    }
    if (captureSessionRef.current !== session) return;

    const drawSimFrame = () => {
      demoTickRef.current += 1;
      const t = demoTickRef.current;
      const img = demoImageRef.current;
      if (img && img.complete && img.naturalWidth > 0) {
        const panX = Math.sin(t * 0.22) * 12;
        const panY = Math.cos(t * 0.16) * 6;
        ctx.drawImage(img, -14 + panX, -8 + panY, 668, 376);
      } else {
        ctx.fillStyle = '#14171c';
        ctx.fillRect(0, 0, 640, 360);
      }

      ctx.fillStyle = 'rgba(12, 14, 18, 0.78)';
      ctx.fillRect(16, 308, 410, 36);
      ctx.strokeStyle = 'rgba(214, 168, 90, 0.6)';
      ctx.lineWidth = 1;
      ctx.strokeRect(16, 308, 410, 36);
      ctx.fillStyle = '#f2e8d5';
      ctx.font = '600 12px system-ui, sans-serif';
      const phaseText =
        t % 8 < 4
          ? 'Zone: Twilight Aqueduct Courtyard — East Cellar Stairs Visible'
          : 'Alert: Northeast Viaduct Bridge Ahead (Scholar Orin Unvisited!)';
      ctx.fillText(phaseText, 26, 330);
    };

    drawSimFrame();
    // Low-CPU 1 Hz redraw for simulated feed
    demoAnimIntervalRef.current = window.setInterval(drawSimFrame, 1000);

    const stream = simCanvas.captureStream(2);
    screenStreamRef.current = stream;
    setScreenMode('demo_simulation');
    if (screenPreviewVideoRef.current) {
      screenPreviewVideoRef.current.srcObject = stream;
      await screenPreviewVideoRef.current.play().catch(() => {});
    }
  }, [stopScreenMonitoring]);

  const startCoPilot = useCallback(() => {
    setErrorMessage(null);
    setBlindModel(null);
    setIsActive(true);
    setAgentActivity('listening');
    const preset = PROVIDER_PRESETS[providerConfigRef.current.providerId];
    appendTranscript(
      'system',
      `Eco Co-Pilot active on ${preset.shortName} (${providerConfigRef.current.model}) · ${CPU_PROFILE_SPECS[cpuProfileRef.current].label}.`,
      true,
    );
  }, [appendTranscript]);

  const stopCoPilot = useCallback(() => {
    setIsActive(false);
    setIsPttPressed(false);
    abortTurn();
    speech.cancel();
    setAgentActivity('idle');
  }, [abortTurn, speech]);

  const runInstantScreenScan = useCallback(
    async (question?: string) => {
      if (screenStreamRef.current === null) {
        setErrorMessage(
          'Share your game window (or click Simulate Game Feed) first so QuestPilot can inspect your screen.',
        );
        return;
      }
      await runCoPilotTurn({
        mode: 'interactive',
        userMessage:
          question ||
          'Inspect my current gameplay screen against the 100% roadmap. Tell me where I am, any missables right here, and what to do next.',
      });
    },
    [runCoPilotTurn],
  );

  const sendTextPrompt = useCallback(
    async (text: string) => {
      const trimmed = text.trim();
      if (!trimmed) return;
      await runCoPilotTurn({
        mode: 'interactive',
        userMessage: trimmed,
      });
    },
    [runCoPilotTurn],
  );

  useEffect(() => {
    return () => {
      stopScreenMonitoring();
      stopVoiceRecognition('discard');
      abortTurn();
      speech.cancel();
    };
  }, [abortTurn, speech, stopScreenMonitoring, stopVoiceRecognition]);

  return {
    isActive,
    agentActivity,
    isBusy,
    errorMessage,
    clearError: () => setErrorMessage(null),
    micMode,
    setMicMode,
    isPttPressed,
    setIsPttPressed,
    speechSupported,
    screenMode,
    framesAnalyzedCount,
    framesSkippedCount,
    lastFrameSizeKb,
    lastDiffPct,
    watchIntervalMs,
    transcripts,
    screenPreviewVideoRef,
    startCoPilot,
    stopCoPilot,
    startDisplayScreenShare,
    startDemoSimulatedFeed,
    stopScreenMonitoring,
    runInstantScreenScan,
    sendTextPrompt,
    cancelSpeech,
    previewVoice,
    neuralStatus,
  };
}
