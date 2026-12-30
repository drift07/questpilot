import { useCallback, useEffect, useRef, useState } from 'react';
import { PROVIDER_PRESETS } from '../data/providers';
import type {
  CpuProfile,
  HudAlert,
  ObjectiveStatus,
  ProviderConfig,
  TranscriptEntry,
  WalkthroughRoadmap,
} from '../types/roadmap';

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

interface UseLocalCoPilotOptions {
  roadmap: WalkthroughRoadmap;
  providerConfig: ProviderConfig;
  cpuProfile: CpuProfile;
  proactiveAlerts: boolean;
  ttsEnabled: boolean;
  currentVideoTimeSec: number;
  onUpdateMilestoneStatus: (
    milestoneId: string,
    status: ObjectiveStatus,
    note?: string,
  ) => void;
  onSeekVideo: (timestampSec: number, autoPlay?: boolean, reason?: string) => void;
  onControlPlayback: (action: 'pause' | 'play') => void;
  onPushAlert: (alert: Omit<HudAlert, 'id' | 'createdAt'>) => void;
}

interface ChatHistoryTurn {
  role: 'user' | 'assistant';
  content: string;
}

const CPU_PROFILE_SPECS: Record<
  CpuProfile,
  { intervalMs: number; maxWidth: number; jpegQuality: number; diffThresholdPct: number; label: string }
> = {
  eco: {
    intervalMs: 8000,
    maxWidth: 512,
    jpegQuality: 0.52,
    diffThresholdPct: 4.0,
    label: 'Ultra-Low CPU Eco (8s diff-gated · 512px)',
  },
  balanced: {
    intervalMs: 4000,
    maxWidth: 640,
    jpegQuality: 0.6,
    diffThresholdPct: 2.5,
    label: 'Balanced Watch (4s diff-gated · 640px)',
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
  proactiveAlerts,
  ttsEnabled,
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
  const [isBusy, setIsBusy] = useState(false);
  const [transcripts, setTranscripts] = useState<TranscriptEntry[]>([]);

  const screenPreviewVideoRef = useRef<HTMLVideoElement | null>(null);
  const screenStreamRef = useRef<MediaStream | null>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const watchIntervalRef = useRef<number | null>(null);
  const demoAnimIntervalRef = useRef<number | null>(null);
  const demoImageRef = useRef<HTMLImageElement | null>(null);
  const demoTickRef = useRef(0);
  const inFlightRef = useRef(false);

  // Reusable tiny offscreen canvases (zero per-tick DOM allocation -> ultra-low GC & CPU)
  const diffCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const encodeCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const prevLumaRef = useRef<Uint8Array | null>(null);
  const historyRef = useRef<ChatHistoryTurn[]>([]);

  // Mutable refs synchronized outside render (React 19 Compiler compliant)
  const isActiveRef = useRef(isActive);
  const micModeRef = useRef(micMode);
  const providerConfigRef = useRef(providerConfig);
  const cpuProfileRef = useRef(cpuProfile);
  const proactiveRef = useRef(proactiveAlerts);
  const ttsEnabledRef = useRef(ttsEnabled);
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
    proactiveRef.current = proactiveAlerts;
    ttsEnabledRef.current = ttsEnabled;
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
    isActive,
    micMode,
    onControlPlayback,
    onPushAlert,
    onSeekVideo,
    onUpdateMilestoneStatus,
    proactiveAlerts,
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

  // Hardware/OS zero-CPU TTS with instant barge-in cancellation
  const cancelSpeech = useCallback(() => {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
  }, []);

  const speakText = useCallback(
    (text: string) => {
      if (!ttsEnabledRef.current || !text.trim()) return;
      if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;

      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(text);
      utter.rate = 1.08;
      utter.pitch = 1.0;
      utter.onstart = () => setAgentActivity('speaking');
      utter.onend = () => {
        setAgentActivity(isActiveRef.current ? 'listening' : 'idle');
      };
      utter.onerror = () => {
        setAgentActivity(isActiveRef.current ? 'listening' : 'idle');
      };
      window.speechSynthesis.speak(utter);
    },
    [],
  );

  const executeToolCalls = useCallback(
    (
      toolCalls: Array<{
        id: string;
        name: string;
        arguments: Record<string, unknown>;
      }>,
    ) => {
      const cbs = callbacksRef.current;
      for (const tc of toolCalls) {
        const args = tc.arguments || {};
        if (tc.name === 'mark_objective_status') {
          const milestoneId = String(args.milestone_id || '');
          const rawStatus = String(args.status || 'completed');
          const status: ObjectiveStatus =
            rawStatus === 'pending' ||
            rawStatus === 'in_progress' ||
            rawStatus === 'completed' ||
            rawStatus === 'missed'
              ? rawStatus
              : 'completed';
          const note = typeof args.note === 'string' ? args.note : undefined;
          if (milestoneId) cbs.onUpdateMilestoneStatus(milestoneId, status, note);
        } else if (tc.name === 'seek_walkthrough_video') {
          const timestampSec = Math.max(0, Math.round(Number(args.timestamp_sec) || 0));
          const autoPlay = args.auto_play !== false;
          const reason = typeof args.reason === 'string' ? args.reason : undefined;
          cbs.onSeekVideo(timestampSec, autoPlay, reason);
        } else if (tc.name === 'control_walkthrough_playback') {
          cbs.onControlPlayback(args.action === 'pause' ? 'pause' : 'play');
        } else if (tc.name === 'trigger_hud_alert') {
          const rawUrgency = String(args.urgency || 'tactical');
          const urgency: HudAlert['urgency'] =
            rawUrgency === 'critical_missable' || rawUrgency === 'info' ? rawUrgency : 'tactical';
          cbs.onPushAlert({
            milestoneId: typeof args.milestone_id === 'string' ? args.milestone_id : undefined,
            urgency,
            title: String(args.title || 'QuestPilot Alert'),
            message: String(args.message || ''),
            timestampSec: args.timestamp_sec !== undefined ? Number(args.timestamp_sec) : undefined,
          });
        }
      }
    },
    [],
  );

  /**
   * Computes a super-fast 48x27 luminance pixel-diff (<0.2ms CPU) and only JPEG-encodes if changed.
   */
  const captureScreenFrameIfChanged = useCallback(
    (forceCapture: boolean): { imageBase64: string; sizeKb: number; diffPct: number } | null => {
      const videoEl = screenPreviewVideoRef.current;
      if (!videoEl || videoEl.readyState < 2) return null;

      const spec = CPU_PROFILE_SPECS[cpuProfileRef.current];

      // 1. Ultra-fast 48x27 luminance change detection
      if (!diffCanvasRef.current) {
        const c = document.createElement('canvas');
        c.width = 48;
        c.height = 27;
        diffCanvasRef.current = c;
      }
      const diffCtx = diffCanvasRef.current.getContext('2d', { willReadFrequently: true });
      let diffPct = 100;

      if (diffCtx) {
        diffCtx.drawImage(videoEl, 0, 0, 48, 27);
        const rgba = diffCtx.getImageData(0, 0, 48, 27).data;
        const pixelCount = 48 * 27;
        const luma = new Uint8Array(pixelCount);
        for (let i = 0; i < pixelCount; i++) {
          const off = i * 4;
          luma[i] = (rgba[off] * 77 + rgba[off + 1] * 150 + rgba[off + 2] * 29) >> 8;
        }

        if (prevLumaRef.current && prevLumaRef.current.length === pixelCount) {
          let changedPixels = 0;
          const prev = prevLumaRef.current;
          for (let i = 0; i < pixelCount; i++) {
            if (Math.abs(luma[i] - prev[i]) > 14) changedPixels++;
          }
          diffPct = Math.round((changedPixels / pixelCount) * 1000) / 10;
        }
        setLastDiffPct(diffPct);

        if (!forceCapture && diffPct < spec.diffThresholdPct) {
          setFramesSkippedCount((c) => c + 1);
          return null;
        }
        prevLumaRef.current = luma;
      }

      // 2. Compact JPEG encoding on reusable canvas
      if (!encodeCanvasRef.current) {
        encodeCanvasRef.current = document.createElement('canvas');
      }
      const encodeCanvas = encodeCanvasRef.current;
      const srcW = videoEl.videoWidth || 1280;
      const srcH = videoEl.videoHeight || 720;
      const scale = Math.min(1, spec.maxWidth / Math.max(srcW, srcH));
      const targetW = Math.max(160, Math.round(srcW * scale));
      const targetH = Math.max(90, Math.round(srcH * scale));

      if (encodeCanvas.width !== targetW || encodeCanvas.height !== targetH) {
        encodeCanvas.width = targetW;
        encodeCanvas.height = targetH;
      }

      const encCtx = encodeCanvas.getContext('2d');
      if (!encCtx) return null;
      encCtx.drawImage(videoEl, 0, 0, targetW, targetH);

      const base64 = encodeCanvas.toDataURL('image/jpeg', spec.jpegQuality).split(',')[1] || '';
      if (!base64) return null;
      const sizeKb = Math.round(((base64.length * 3) / 4 / 1024) * 10) / 10;
      setLastFrameSizeKb(sizeKb);
      return { imageBase64: base64, sizeKb, diffPct };
    },
    [],
  );

  const runCoPilotTurn = useCallback(
    async (opts: {
      mode: 'interactive' | 'autonomous_watch';
      userMessage?: string;
      forceFrame?: boolean;
    }) => {
      if (inFlightRef.current) return;
      const cfg = providerConfigRef.current;

      const captured =
        screenStreamRef.current !== null
          ? captureScreenFrameIfChanged(Boolean(opts.forceFrame))
          : null;

      if (opts.mode === 'autonomous_watch' && !captured) {
        // Scene was static or no screen shared -> 0 network/API work!
        return;
      }

      if (opts.mode === 'interactive') {
        cancelSpeech();
        if (opts.userMessage) {
          appendTranscript('user', opts.userMessage, true);
        }
      }

      inFlightRef.current = true;
      setIsBusy(true);
      setAgentActivity('thinking');
      setErrorMessage(null);

      try {
        const headers: Record<string, string> = {
          'Content-Type': 'application/json',
          'x-provider-id': cfg.providerId,
          'x-provider-base-url': cfg.baseUrl,
          'x-provider-model': cfg.model,
        };
        if (cfg.apiKey.trim()) {
          headers['x-provider-api-key'] = cfg.apiKey.trim();
        }

        const resp = await fetch('/api/copilot-turn', {
          method: 'POST',
          headers,
          body: JSON.stringify({
            providerId: cfg.providerId,
            baseUrl: cfg.baseUrl,
            model: cfg.model,
            mode: opts.mode,
            userMessage: opts.userMessage || '',
            imageBase64: captured?.imageBase64 || '',
            currentVideoTimeSec: videoTimeRef.current,
            roadmap: roadmapRef.current,
            history: opts.mode === 'interactive' ? historyRef.current.slice(-6) : [],
          }),
        });

        const data = (await resp.json()) as {
          replyText?: string;
          isNoAlert?: boolean;
          toolCalls?: Array<{ id: string; name: string; arguments: Record<string, unknown> }>;
          error?: string;
        };

        if (!resp.ok) {
          throw new Error(data.error || 'Provider request failed.');
        }

        if (captured) {
          setFramesAnalyzedCount((c) => c + 1);
        }

        if (Array.isArray(data.toolCalls) && data.toolCalls.length > 0) {
          executeToolCalls(data.toolCalls);
        }

        const reply = (data.replyText || '').trim();
        if (reply && !data.isNoAlert) {
          appendTranscript('model', reply, true);
          if (opts.mode === 'interactive') {
            historyRef.current = [
              ...historyRef.current.slice(-6),
              { role: 'user', content: opts.userMessage || 'Check my screen.' },
              { role: 'assistant', content: reply },
            ];
          }
          speakText(reply);
        } else {
          setAgentActivity(isActiveRef.current ? 'listening' : 'idle');
        }
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : 'Co-Pilot request error.';
        setErrorMessage(message);
        setAgentActivity(isActiveRef.current ? 'listening' : 'idle');
      } finally {
        inFlightRef.current = false;
        setIsBusy(false);
      }
    },
    [appendTranscript, cancelSpeech, captureScreenFrameIfChanged, executeToolCalls, speakText],
  );

  // Stop & start ultra-low-CPU speech recognition (no continuous WebAudio RMS polling!)
  const stopVoiceRecognition = useCallback(() => {
    if (recognitionRef.current) {
      try {
        recognitionRef.current.onend = null;
        recognitionRef.current.stop();
      } catch {
        // Ignore stop race
      }
      recognitionRef.current = null;
    }
  }, []);

  const startVoiceRecognition = useCallback(() => {
    if (!speechSupported) return;
    stopVoiceRecognition();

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

    // Instant simultaneous barge-in: cut off AI speech the moment player starts speaking
    rec.onspeechstart = () => {
      cancelSpeech();
    };

    rec.onresult = (ev) => {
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
          forceFrame: true,
        });
      }
    };

    rec.onerror = (ev) => {
      if (ev.error === 'not-allowed') {
        setErrorMessage(
          'Microphone permission denied. You can still type questions below or click Scan Screen.',
        );
      }
    };

    rec.onend = () => {
      // Auto-restart recognition smoothly in continuous Simultaneous mode while active
      if (isActiveRef.current && micModeRef.current === 'open_mic') {
        window.setTimeout(() => {
          if (isActiveRef.current && micModeRef.current === 'open_mic') {
            try {
              rec.start();
            } catch {
              // Ignore already-started race
            }
          }
        }, 350);
      }
    };

    try {
      rec.start();
      recognitionRef.current = rec;
    } catch {
      // Ignore start race
    }
  }, [appendTranscript, cancelSpeech, runCoPilotTurn, speechSupported, stopVoiceRecognition]);

  // Sync voice recognition lifecycle with Active + MicMode + PTT
  useEffect(() => {
    if (!isActive || micMode === 'muted') {
      stopVoiceRecognition();
      return;
    }
    if (micMode === 'open_mic') {
      startVoiceRecognition();
    } else if (micMode === 'push_to_talk') {
      if (isPttPressed) {
        cancelSpeech();
        startVoiceRecognition();
      } else {
        stopVoiceRecognition();
      }
    }
    return () => {
      stopVoiceRecognition();
    };
  }, [cancelSpeech, isActive, isPttPressed, micMode, startVoiceRecognition, stopVoiceRecognition]);

  // Global Push-to-Talk shortcut (Hold V or Space outside editable controls)
  useEffect(() => {
    if (!isActive || micMode !== 'push_to_talk') return;

    const isEditable = (el: EventTarget | null) => {
      if (!(el instanceof HTMLElement)) return false;
      const tag = el.tagName;
      return (
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        tag === 'SELECT' ||
        tag === 'BUTTON' ||
        el.getAttribute('role') === 'slider' ||
        el.isContentEditable
      );
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (isEditable(e.target)) return;
      if (e.code === 'KeyV' || e.code === 'Space') {
        if (e.code === 'Space') e.preventDefault();
        if (!e.repeat) setIsPttPressed(true);
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'KeyV' || e.code === 'Space') {
        setIsPttPressed(false);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [isActive, micMode]);

  // Autonomous Eco Watch timer (diff-gated, zero work when static or in manual_only mode)
  useEffect(() => {
    if (watchIntervalRef.current !== null) {
      window.clearInterval(watchIntervalRef.current);
      watchIntervalRef.current = null;
    }

    const spec = CPU_PROFILE_SPECS[cpuProfile];
    if (!isActive || !proactiveAlerts || screenMode === 'none' || spec.intervalMs <= 0) {
      return;
    }

    watchIntervalRef.current = window.setInterval(() => {
      void runCoPilotTurn({ mode: 'autonomous_watch', forceFrame: false });
    }, spec.intervalMs);

    return () => {
      if (watchIntervalRef.current !== null) {
        window.clearInterval(watchIntervalRef.current);
        watchIntervalRef.current = null;
      }
    };
  }, [cpuProfile, isActive, proactiveAlerts, runCoPilotTurn, screenMode]);

  const stopScreenMonitoring = useCallback(() => {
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
    prevLumaRef.current = null;
    setScreenMode('none');
  }, []);

  const startDisplayScreenShare = useCallback(async () => {
    try {
      stopScreenMonitoring();
      // Request ultra-low 2 FPS screen capture from OS compositor to keep game FPS untouched!
      const displayStream = await navigator.mediaDevices.getDisplayMedia({
        video: {
          width: { ideal: 960, max: 1280 },
          height: { ideal: 540, max: 720 },
          frameRate: { ideal: 2, max: 4 },
        },
        audio: false,
      });

      const videoTrack = displayStream.getVideoTracks()[0];
      if (videoTrack) {
        videoTrack.addEventListener('ended', () => {
          stopScreenMonitoring();
        });
      }

      screenStreamRef.current = displayStream;
      if (screenPreviewVideoRef.current) {
        screenPreviewVideoRef.current.srcObject = displayStream;
        await screenPreviewVideoRef.current.play().catch(() => {});
      }
      setScreenMode('display_share');
    } catch (err: unknown) {
      if (err instanceof DOMException && err.name === 'NotAllowedError') return;
      setErrorMessage(
        err instanceof Error ? err.message : 'Unable to capture gameplay screen share.',
      );
    }
  }, [stopScreenMonitoring]);

  const startDemoSimulatedFeed = useCallback(async () => {
    stopScreenMonitoring();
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
    if (screenPreviewVideoRef.current) {
      screenPreviewVideoRef.current.srcObject = stream;
      await screenPreviewVideoRef.current.play().catch(() => {});
    }
    setScreenMode('demo_simulation');
  }, [stopScreenMonitoring]);

  const startCoPilot = useCallback(() => {
    setErrorMessage(null);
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
    setAgentActivity('idle');
    stopVoiceRecognition();
    cancelSpeech();
  }, [cancelSpeech, stopVoiceRecognition]);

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
        forceFrame: true,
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
        forceFrame: true,
      });
    },
    [runCoPilotTurn],
  );

  useEffect(() => {
    return () => {
      stopScreenMonitoring();
      stopVoiceRecognition();
      cancelSpeech();
    };
  }, [cancelSpeech, stopScreenMonitoring, stopVoiceRecognition]);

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
  };
}
