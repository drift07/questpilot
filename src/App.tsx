import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Compass,
  Cpu,
  Download,
  Eye,
  Film,
  Headphones,
  KeyRound,
  Loader2,
  Mic,
  MicOff,
  Monitor,
  PhoneOff,
  PictureInPicture2,
  Play,
  Plus,
  RotateCcw,
  ScanEye,
  Search,
  Send,
  Settings,
  ShieldAlert,
  Sparkles,
  Upload,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import {
  DEFAULT_ELEVENLABS_VOICE,
  ELEVENLABS_MODELS,
  type ElevenLabsModelId,
} from './data/elevenLabs';
import { isKokoroVoice, KOKORO_VOICES } from './data/kokoro';
import { PRESET_ROADMAPS } from './data/presets';
import { DEFAULT_PROVIDER_ID, PROVIDER_ORDER, PROVIDER_PRESETS } from './data/providers';
import {
  BackgroundVideoPlayer,
  type BackgroundVideoPlayerHandle,
} from './components/BackgroundVideoPlayer';
import { formatTimecode } from './utils/timecode';
import { AnalyzeWalkthroughModal } from './components/AnalyzeWalkthroughModal';
import { SettingsModal } from './components/SettingsModal';
import { MiniHud } from './components/MiniHud';
import { CPU_PROFILE_SPECS, useLocalCoPilot } from './hooks/useLocalCoPilot';
import { useMiniHudWindow } from './hooks/useMiniHudWindow';
import type { VoiceConfig, VoiceEngine } from './utils/speechQueue';
import { selectMiniHud } from './utils/miniHud';
import { DEFAULT_DIFF_SENSITIVITY } from './utils/pixelDiff';
import type {
  CpuProfile,
  HudAlert,
  MilestoneCategory,
  ObjectiveStatus,
  ProviderConfig,
  ProviderId,
  WalkthroughMilestone,
  WalkthroughRoadmap,
} from './types/roadmap';

const STORAGE_KEY = 'questpilot_roadmaps_v1';
const PROVIDER_META_KEY = 'questpilot_provider_meta_v3';
const OLD_PROVIDER_META_KEYS = ['questpilot_provider_meta_v2', 'questpilot_provider_meta_v1'];
// Earlier versions saved these defaults just by opening the app, so they are not real choices.
const OLD_DEFAULT_MODELS = ['qwen-vl-max-latest', 'gemini-3.5-flash-lite'];
const PREFS_KEY = 'questpilot_prefs_v1';

type FilterOption = 'all' | 'missable_only' | MilestoneCategory;

function loadInitialProviderMeta(): { providerId: ProviderId; baseUrl: string; model: string } {
  try {
    const current = window.localStorage.getItem(PROVIDER_META_KEY);
    const raw =
      current ?? OLD_PROVIDER_META_KEYS.map((k) => window.localStorage.getItem(k)).find(Boolean);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<ProviderConfig>;
      const isOldDefault = current === null && OLD_DEFAULT_MODELS.includes(parsed.model ?? '');
      if (!isOldDefault && parsed.providerId && parsed.providerId in PROVIDER_PRESETS) {
        const preset = PROVIDER_PRESETS[parsed.providerId];
        return {
          providerId: parsed.providerId,
          baseUrl: parsed.baseUrl || preset.baseUrl,
          model: parsed.model || preset.defaultVisionModel,
        };
      }
    }
  } catch {
    // Fall back to the default provider
  }
  const preset = PROVIDER_PRESETS[DEFAULT_PROVIDER_ID];
  return {
    providerId: DEFAULT_PROVIDER_ID,
    baseUrl: preset.baseUrl,
    model: preset.defaultVisionModel,
  };
}

interface Preferences {
  cpuProfile: CpuProfile;
  diffSensitivity: number;
  ignoreHudEdges: boolean;
  proactiveAlerts: boolean;
  ttsEnabled: boolean;
  voiceEngine: VoiceEngine;
  /** '' = automatic, 'eleven:<id>', 'kokoro:<id>' or 'browser:<name>'. */
  voice: string;
  vadBargeIn: boolean;
  voiceModel: ElevenLabsModelId;
  videoProximityRadar: boolean;
}

function loadPreferences(): Preferences {
  const defaults: Preferences = {
    cpuProfile: 'eco',
    diffSensitivity: DEFAULT_DIFF_SENSITIVITY,
    ignoreHudEdges: false,
    proactiveAlerts: true,
    ttsEnabled: true,
    voiceEngine: 'os',
    voice: '',
    vadBargeIn: false,
    voiceModel: ELEVENLABS_MODELS[0].id,
    videoProximityRadar: true,
  };
  try {
    const saved = JSON.parse(window.localStorage.getItem(PREFS_KEY) || '{}') as Partial<Preferences>;
    const merged = { ...defaults, ...saved };
    return merged.cpuProfile in CPU_PROFILE_SPECS ? merged : defaults;
  } catch {
    return defaults;
  }
}

export function App() {
  const [roadmaps, setRoadmaps] = useState<WalkthroughRoadmap[]>(() => {
    try {
      const saved = window.localStorage.getItem(STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved) as WalkthroughRoadmap[];
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      }
    } catch {
      // Fallback to presets
    }
    return PRESET_ROADMAPS;
  });

  const [activeRoadmapId, setActiveRoadmapId] = useState<string>(
    () => roadmaps[0]?.id || PRESET_ROADMAPS[0].id,
  );
  const [localVideoMap, setLocalVideoMap] = useState<Record<string, string>>({});
  const [currentVideoTimeSec, setCurrentVideoTimeSec] = useState(0);

  const [filter, setFilter] = useState<FilterOption>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [alerts, setAlerts] = useState<HudAlert[]>([]);
  const [isAnalyzeOpen, setIsAnalyzeOpen] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);

  const [envKeysPresent, setEnvKeysPresent] = useState<Record<ProviderId, boolean>>({
    qwen: false,
    kimi: false,
    nemotron: false,
    ollama: true,
    openrouter: false,
    custom: true,
    gemini: false,
  });

  const [providerConfig, setProviderConfig] = useState<ProviderConfig>(() => ({
    ...loadInitialProviderMeta(),
    apiKey: '',
  }));
  const [isElevenLabsReady, setIsElevenLabsReady] = useState(false);
  const [perProviderKeys, setPerProviderKeys] = useState<Partial<Record<ProviderId, string>>>({});
  const [providerVerified, setProviderVerified] = useState(false);

  const [prefs, setPrefs] = useState(loadPreferences);
  const {
    cpuProfile,
    diffSensitivity,
    ignoreHudEdges,
    proactiveAlerts,
    ttsEnabled,
    voiceEngine,
    voice,
    vadBargeIn,
    voiceModel,
    videoProximityRadar,
  } = prefs;
  const updatePrefs = useCallback((patch: Partial<Preferences>) => {
    setPrefs((prev) => ({ ...prev, ...patch }));
  }, []);
  const voiceConfig = useMemo(
    (): VoiceConfig => {
      const chosen = (kind: string) => (voice.startsWith(kind) ? voice.slice(kind.length) : '');
      const kokoroVoice = chosen('kokoro:');
      return {
        engine: voiceEngine,
        kokoroVoice: isKokoroVoice(kokoroVoice) ? kokoroVoice : KOKORO_VOICES[0].id,
        elevenLabsVoiceId: isElevenLabsReady
          ? chosen('eleven:') || DEFAULT_ELEVENLABS_VOICE.id
          : '',
        elevenLabsModel: voiceModel,
        browserVoice: chosen('browser:'),
      };
    },
    [isElevenLabsReady, voice, voiceEngine, voiceModel],
  );
  const [typedPrompt, setTypedPrompt] = useState('');

  const playerRef = useRef<BackgroundVideoPlayerHandle | null>(null);
  const importJsonInputRef = useRef<HTMLInputElement | null>(null);
  const announcedProximityRef = useRef<Set<string>>(new Set());

  const activeRoadmap = useMemo(
    () => roadmaps.find((r) => r.id === activeRoadmapId) || roadmaps[0] || PRESET_ROADMAPS[0],
    [activeRoadmapId, roadmaps],
  );

  const activePreset = PROVIDER_PRESETS[providerConfig.providerId];
  const isProviderReady =
    !activePreset.requiresApiKey ||
    Boolean(envKeysPresent[providerConfig.providerId]) ||
    providerVerified ||
    providerConfig.apiKey.trim().length > 8;

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(roadmaps));
    } catch {
      // Ignore storage quota issues
    }
  }, [roadmaps]);

  useEffect(() => {
    try {
      for (const key of OLD_PROVIDER_META_KEYS) window.localStorage.removeItem(key);
      const { providerId, baseUrl, model } = providerConfig;
      const preset = PROVIDER_PRESETS[DEFAULT_PROVIDER_ID];
      const isDefault =
        providerId === DEFAULT_PROVIDER_ID &&
        baseUrl === preset.baseUrl &&
        model === preset.defaultVisionModel;
      // Only real choices are saved, so a new default reaches everyone who never picked one.
      if (isDefault) window.localStorage.removeItem(PROVIDER_META_KEY);
      else window.localStorage.setItem(PROVIDER_META_KEY, JSON.stringify({ providerId, baseUrl, model }));
    } catch {
      // Ignore storage quota issues
    }
  }, [providerConfig]);

  useEffect(() => {
    try {
      window.localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
    } catch {
      // Ignore storage quota issues
    }
  }, [prefs]);

  useEffect(() => {
    fetch('/api/status')
      .then((r) => r.json())
      .then((d: { envKeysPresent?: Record<ProviderId, boolean>; elevenLabsReady?: boolean }) => {
        setIsElevenLabsReady(Boolean(d.elevenLabsReady));
        if (d.envKeysPresent) setEnvKeysPresent(d.envKeysPresent);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    announcedProximityRef.current.clear();
  }, [activeRoadmap.id]);

  const handleSelectProvider = useCallback(
    (nextId: ProviderId) => {
      const preset = PROVIDER_PRESETS[nextId];
      setProviderVerified(false);
      setProviderConfig((prev) => {
        setPerProviderKeys((kMap) => ({ ...kMap, [prev.providerId]: prev.apiKey }));
        return {
          providerId: nextId,
          baseUrl: preset.baseUrl,
          model: preset.defaultVisionModel,
          apiKey: perProviderKeys[nextId] || '',
        };
      });
    },
    [perProviderKeys],
  );

  const handleUpdateProviderConfig = useCallback((patch: Partial<ProviderConfig>) => {
    setProviderConfig((prev) => {
      const next = { ...prev, ...patch };
      if (patch.apiKey !== undefined) {
        setPerProviderKeys((kMap) => ({ ...kMap, [next.providerId]: patch.apiKey }));
      }
      return next;
    });
  }, []);

  const pushAlert = useCallback((alert: Omit<HudAlert, 'id' | 'createdAt'>) => {
    setAlerts((prev) => [
      {
        ...alert,
        id: `al-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        createdAt: Date.now(),
      },
      ...prev.slice(0, 3),
    ]);
  }, []);

  const dismissAlert = useCallback((id: string) => {
    setAlerts((prev) => prev.filter((a) => a.id !== id));
  }, []);

  const updateMilestoneStatus = useCallback(
    (milestoneId: string, status: ObjectiveStatus, note?: string) => {
      setRoadmaps((prev) =>
        prev.map((rm) => {
          if (rm.id !== activeRoadmap.id) return rm;
          return {
            ...rm,
            milestones: rm.milestones.map((m) =>
              m.id === milestoneId
                ? {
                    ...m,
                    status,
                    completed_note: note ?? m.completed_note,
                  }
                : m,
            ),
          };
        }),
      );
    },
    [activeRoadmap.id],
  );

  const resetActiveRoadmapProgress = () => {
    setRoadmaps((prev) =>
      prev.map((rm) => {
        if (rm.id !== activeRoadmap.id) return rm;
        return {
          ...rm,
          milestones: rm.milestones.map((m) => ({
            ...m,
            status: 'pending',
            completed_note: undefined,
          })),
        };
      }),
    );
    announcedProximityRef.current.clear();
  };

  const exportActiveRoadmapJson = () => {
    const blob = new Blob([JSON.stringify(activeRoadmap, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const slug = activeRoadmap.game_title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)/g, '');
    a.download = `${slug || 'walkthrough'}-100-roadmap.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImportRoadmapJson = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result || '')) as WalkthroughRoadmap;
        if (!parsed.game_title || !Array.isArray(parsed.milestones)) {
          throw new Error('Invalid QuestPilot roadmap JSON.');
        }
        const imported: WalkthroughRoadmap = {
          ...parsed,
          id: `rm-imp-${Date.now()}`,
        };
        setRoadmaps((prev) => [imported, ...prev]);
        setActiveRoadmapId(imported.id);
        pushAlert({
          urgency: 'info',
          title: `Imported ${imported.game_title}`,
          message: `Loaded ${imported.milestones.length} objectives into your 100% checklist.`,
        });
      } catch (err: unknown) {
        pushAlert({
          urgency: 'critical_missable',
          title: 'Import Failed',
          message: err instanceof Error ? err.message : 'Could not parse JSON roadmap.',
        });
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const cycleMilestoneStatus = (m: WalkthroughMilestone) => {
    const nextStatus: ObjectiveStatus =
      m.status === 'pending'
        ? 'in_progress'
        : m.status === 'in_progress'
          ? 'completed'
          : 'pending';
    updateMilestoneStatus(m.id, nextStatus);
  };

  const handleSeekVideo = useCallback(
    (timestampSec: number, autoPlay = true, reason?: string) => {
      playerRef.current?.seekTo(timestampSec, autoPlay);
      if (reason) {
        pushAlert({
          urgency: 'info',
          title: `Synced Walkthrough to ${formatTimecode(timestampSec)}`,
          message: reason,
          timestampSec,
        });
      }
    },
    [pushAlert],
  );

  const handleControlPlayback = useCallback((action: 'pause' | 'play') => {
    if (action === 'pause') playerRef.current?.pause();
    else playerRef.current?.play();
  }, []);

  const handleVideoTimeUpdate = useCallback(
    (sec: number) => {
      // Whole seconds are enough here and spare the page several renders a second.
      setCurrentVideoTimeSec(Math.floor(sec));
      if (!videoProximityRadar) return;

      for (const m of activeRoadmap.milestones) {
        if (m.status === 'completed') continue;
        const delta = m.timestamp_sec - sec;
        const key = `${activeRoadmap.id}:${m.id}`;
        if (delta >= 0 && delta <= 12 && !announcedProximityRef.current.has(key)) {
          announcedProximityRef.current.add(key);
          if (m.is_missable) {
            pushAlert({
              milestoneId: m.id,
              urgency: 'critical_missable',
              title: `Upcoming Missable at ${m.timestamp_label}: ${m.title}`,
              message: m.point_of_no_return_warning || m.action_steps,
              timestampSec: m.timestamp_sec,
            });
          } else {
            pushAlert({
              milestoneId: m.id,
              urgency: 'tactical',
              title: `Approaching (${m.timestamp_label}): ${m.title}`,
              message: `${m.location} — ${m.action_steps}`,
              timestampSec: m.timestamp_sec,
            });
          }
        }
      }
    },
    [activeRoadmap, pushAlert, videoProximityRadar],
  );

  const {
    isActive,
    agentActivity,
    isBusy,
    errorMessage,
    clearError,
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
  } = useLocalCoPilot({
    roadmap: activeRoadmap,
    providerConfig,
    cpuProfile,
    diffSensitivity,
    ignoreHudEdges,
    proactiveAlerts,
    ttsEnabled,
    voiceConfig,
    vadBargeIn,
    currentVideoTimeSec,
    onUpdateMilestoneStatus: updateMilestoneStatus,
    onSeekVideo: handleSeekVideo,
    onControlPlayback: handleControlPlayback,
    onPushAlert: pushAlert,
  });

  const notifyMiniHud = useCallback(
    (title: string, message: string) => pushAlert({ urgency: 'info', title, message }),
    [pushAlert],
  );
  const { hudWindow, openMiniHud, closeMiniHud } = useMiniHudWindow(notifyMiniHud);
  const miniHudView = useMemo(
    () => selectMiniHud(activeRoadmap.milestones, alerts),
    [activeRoadmap.milestones, alerts],
  );

  const handleEnvKeySaved = useCallback((id: ProviderId) => {
    setEnvKeysPresent((prev) => ({ ...prev, [id]: true }));
    // The server has it now, so the page no longer needs to hold a copy.
    setPerProviderKeys((prev) => ({ ...prev, [id]: '' }));
    setProviderConfig((prev) => (prev.providerId === id ? { ...prev, apiKey: '' } : prev));
  }, []);

  const completionStats = useMemo(() => {
    const total = activeRoadmap.milestones.length;
    const completed = activeRoadmap.milestones.filter((m) => m.status === 'completed').length;
    const pct = total > 0 ? Math.round((completed / total) * 100) : 0;
    const totalMissables = activeRoadmap.milestones.filter((m) => m.is_missable).length;
    const securedMissables = activeRoadmap.milestones.filter(
      (m) => m.is_missable && m.status === 'completed',
    ).length;
    const pendingMissables = totalMissables - securedMissables;
    return { total, completed, pct, totalMissables, securedMissables, pendingMissables };
  }, [activeRoadmap.milestones]);

  const filteredMilestones = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return activeRoadmap.milestones.filter((m) => {
      const matchesFilter =
        filter === 'all'
          ? true
          : filter === 'missable_only'
            ? m.is_missable
            : m.category === filter;
      if (!matchesFilter) return false;
      if (!q) return true;
      return (
        m.title.toLowerCase().includes(q) ||
        m.location.toLowerCase().includes(q) ||
        m.action_steps.toLowerCase().includes(q) ||
        m.visual_cues.toLowerCase().includes(q)
      );
    });
  }, [activeRoadmap.milestones, filter, searchQuery]);

  const rollingThreeCaptions = useMemo(() => transcripts.slice(-3), [transcripts]);

  const handleRoadmapAnalyzed = (
    newRoadmap: WalkthroughRoadmap,
    localObjectUrl: string | null,
    timingSource?: 'chapters' | 'captions' | 'none',
  ) => {
    setRoadmaps((prev) => [newRoadmap, ...prev]);
    setActiveRoadmapId(newRoadmap.id);
    if (localObjectUrl) {
      setLocalVideoMap((prev) => ({ ...prev, [newRoadmap.id]: localObjectUrl }));
    }
    pushAlert({
      urgency: 'tactical',
      title: `Indexed ${newRoadmap.milestones.length} Objectives for ${newRoadmap.game_title}`,
      message:
        timingSource === 'none'
          ? 'This video has no chapters or captions, so its timestamps are estimates. Check them before relying on a missable warning.'
          : `Powered by ${activePreset.shortName}. Share your game window and start Eco Co-Pilot.`,
    });
  };

  return (
    <div className="app-shell">
      {/* Top Command Bar */}
      <header className="top-header">
        <div className="brand-group">
          <div className="brand-emblem" aria-hidden="true">
            <Compass size={20} />
          </div>
          <div className="brand-titles">
            <h1>QuestPilot Local</h1>
            <p className="brand-subtitle">
              Low-CPU 100% Playthrough Companion · Qwen · Kimi · Nemotron · Ollama
            </p>
          </div>
        </div>

        <div className="header-progress-cluster">
          <div className="completion-meter" aria-label="100% Completion Progress">
            <div className="completion-meter-top">
              <span className="completion-meter-label">100% Route Progress</span>
              <span className="completion-meter-numbers">
                {completionStats.completed}/{completionStats.total} ({completionStats.pct}%)
              </span>
            </div>
            <div className="progress-track">
              <div className="progress-fill" style={{ width: `${completionStats.pct}%` }} />
            </div>
          </div>

          <div
            className={`missable-counter-chip ${
              completionStats.pendingMissables > 0 ? 'has-pending' : 'all-clear'
            }`}
            title="Missable quests and collectibles remaining before points of no return"
          >
            <ShieldAlert size={14} />
            {completionStats.pendingMissables > 0
              ? `${completionStats.pendingMissables} Missable Alert${
                  completionStats.pendingMissables > 1 ? 's' : ''
                }`
              : `All ${completionStats.totalMissables} Missables Secured`}
          </div>
        </div>

        <div className="header-actions">
          <select
            id="select-header-provider"
            aria-label="Quick AI Provider Switcher"
            className="select-control"
            value={providerConfig.providerId}
            onChange={(e) => handleSelectProvider(e.target.value as ProviderId)}
            title="Switch active AI provider (Gemini, Qwen, Kimi, NVIDIA Nemotron, Ollama, OpenRouter)"
          >
            {PROVIDER_ORDER.map((id) => (
              <option key={id} value={id}>
                {PROVIDER_PRESETS[id].shortName}
              </option>
            ))}
          </select>

          <select
            id="select-active-roadmap"
            aria-label="Active Walkthrough Roadmap"
            className="select-control"
            value={activeRoadmap.id}
            onChange={(e) => setActiveRoadmapId(e.target.value)}
          >
            {roadmaps.map((r) => (
              <option key={r.id} value={r.id}>
                {r.game_title} — {r.region_or_chapter.slice(0, 26)}
              </option>
            ))}
          </select>

          <button
            type="button"
            id="btn-open-analyze-modal"
            className="btn btn-primary"
            onClick={() => setIsAnalyzeOpen(true)}
          >
            <Plus size={15} />
            Index Walkthrough
          </button>

          <button
            type="button"
            id="btn-toggle-mini-hud"
            className="btn"
            aria-pressed={hudWindow !== null}
            onClick={hudWindow ? closeMiniHud : openMiniHud}
            title="Small always-on-top window to keep over a borderless-windowed game"
          >
            <PictureInPicture2 size={15} />
            {hudWindow ? 'Close Mini-HUD' : 'Pop Out Mini-HUD'}
          </button>

          <button
            type="button"
            id="btn-open-settings"
            className="btn"
            onClick={() => setIsSettingsOpen(true)}
            title="Configure Qwen / Kimi / Nemotron / Ollama API Key & CPU Eco Mode"
          >
            {isProviderReady ? (
              <Settings size={15} />
            ) : (
              <KeyRound size={15} color="var(--accent-brass)" />
            )}
            {isProviderReady ? 'API & CPU' : `Setup ${activePreset.shortName} Key`}
          </button>
        </div>
      </header>

      {errorMessage && (
        <div className="error-banner" role="alert">
          <span>{errorMessage}</span>
          <div style={{ display: 'flex', gap: 6 }}>
            {/API key|Missing/i.test(errorMessage) && (
              <button
                type="button"
                className="btn btn-sm btn-primary"
                onClick={() => {
                  clearError();
                  setIsSettingsOpen(true);
                }}
              >
                Configure Key
              </button>
            )}
            <button type="button" className="btn btn-sm" onClick={clearError}>
              Dismiss
            </button>
          </div>
        </div>
      )}

      {/* Main Two-Column Tactical Workspace */}
      <main className="workspace-grid">
        {/* LEFT COLUMN: Background Walkthrough Video + Low-CPU Screen Monitor & Simultaneous Voice */}
        <div className="column-stack">
          <section className="panel" aria-labelledby="heading-background-video">
            <div className="panel-header">
              <div className="panel-title-group">
                <Film size={16} color="var(--accent-brass)" />
                <h2 id="heading-background-video">Background Playthrough Reference</h2>
              </div>
              <span className="meta-tag">
                {activeRoadmap.source_type === 'youtube'
                  ? 'YOUTUBE SYNC'
                  : activeRoadmap.source_type === 'local_video'
                    ? 'LOCAL VIDEO'
                    : activeRoadmap.source_type === 'notes'
                      ? 'GUIDE NOTES'
                      : 'INTERACTIVE PRESET'}
              </span>
            </div>

            <BackgroundVideoPlayer
              key={activeRoadmap.id}
              ref={playerRef}
              roadmap={activeRoadmap}
              localVideoObjectUrl={localVideoMap[activeRoadmap.id] || null}
              onReattachLocalVideo={(objUrl) =>
                setLocalVideoMap((prev) => ({ ...prev, [activeRoadmap.id]: objUrl }))
              }
              onTimeUpdate={handleVideoTimeUpdate}
              onSelectMilestone={(m) => {
                if (m.status === 'pending') {
                  updateMilestoneStatus(m.id, 'in_progress');
                }
              }}
            />
          </section>

          <section className="panel" aria-labelledby="heading-live-copilot">
            <div className="panel-header">
              <div className="panel-title-group">
                <Headphones size={16} color="var(--accent-brass)" />
                <h2 id="heading-live-copilot">Low-CPU Eco Monitor &amp; Simultaneous Voice</h2>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
                <span
                  className={`meta-tag ${cpuProfile === 'eco' || cpuProfile === 'manual_only' ? 'live' : 'amber'}`}
                  title="Low-CPU screen diff gating keeps game FPS high"
                >
                  <Cpu size={11} />
                  {cpuProfile === 'manual_only'
                    ? 'MANUAL · 0% BG CPU'
                    : `${cpuProfile === 'eco' ? 'ECO' : 'BALANCED'} · ${Math.round(
                        (watchIntervalMs || CPU_PROFILE_SPECS[cpuProfile].intervalMs) / 1000,
                      )}s DIFF-GATED`}
                </span>

                <span className="meta-tag amber">{activePreset.shortName.toUpperCase()}</span>

                {isActive ? (
                  <button
                    type="button"
                    id="btn-disconnect-copilot"
                    className="btn btn-sm btn-live-active"
                    onClick={stopCoPilot}
                  >
                    <PhoneOff size={13} />
                    Stop Co-Pilot
                  </button>
                ) : (
                  <button
                    type="button"
                    id="btn-connect-copilot"
                    className="btn btn-sm btn-primary"
                    onClick={startCoPilot}
                  >
                    <Sparkles size={13} />
                    Start Eco Co-Pilot
                  </button>
                )}
              </div>
            </div>

            <div className="copilot-body">
              <div className="live-split-grid">
                {/* Low-CPU Gameplay Screen Capture Preview */}
                <div className="screen-feed-box" id="gameplay-screen-monitor">
                  <video
                    ref={screenPreviewVideoRef}
                    muted
                    playsInline
                    autoPlay
                    style={{ display: screenMode === 'none' ? 'none' : 'block' }}
                  />

                  {screenMode === 'none' ? (
                    <div className="screen-feed-empty">
                      <Monitor size={22} color="var(--accent-brass)" />
                      <div>
                        <strong>Share Your Gameplay Window (2 FPS Eco)</strong>
                        <div style={{ fontSize: '0.74rem', color: 'var(--text-muted)', marginTop: 2 }}>
                          Pixel-diff filter skips static frames so {activePreset.shortName} uses minimal CPU
                        </div>
                      </div>
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', justifyContent: 'center' }}>
                        <button
                          type="button"
                          id="btn-share-game-screen"
                          className="btn btn-sm btn-primary"
                          onClick={startDisplayScreenShare}
                        >
                          <Monitor size={13} />
                          Capture Game Screen
                        </button>
                        <button
                          type="button"
                          id="btn-demo-screen-feed"
                          className="btn btn-sm"
                          onClick={startDemoSimulatedFeed}
                          title="Run a lightweight simulated RPG scene to test Eco vision without opening a game"
                        >
                          <Eye size={13} />
                          Simulate Game Feed
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="screen-feed-overlay-bar">
                      <span>
                        {screenMode === 'display_share' ? 'ECO SCREEN' : 'DEMO FEED'}
                        {lastFrameSizeKb > 0 ? ` · ${lastFrameSizeKb} KB` : ''}
                        {lastDiffPct > 0 ? ` · Δ${lastDiffPct}%` : ''}
                      </span>
                      <div style={{ display: 'flex', gap: 5 }}>
                        <button
                          type="button"
                          id="btn-instant-screen-scan"
                          className="btn btn-sm btn-primary"
                          style={{ padding: '3px 8px', fontSize: '0.7rem' }}
                          onClick={() => runInstantScreenScan()}
                          disabled={isBusy}
                          title={`Send 1 compact frame to ${activePreset.shortName} right now`}
                        >
                          {isBusy ? <Loader2 size={11} /> : <ScanEye size={11} />}
                          {isBusy ? 'Scanning...' : 'Scan Screen'}
                        </button>
                        <button
                          type="button"
                          id="btn-stop-screen-share"
                          className="btn btn-sm"
                          style={{ padding: '3px 7px', fontSize: '0.7rem' }}
                          onClick={stopScreenMonitoring}
                        >
                          Stop
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                {/* Simultaneous Voice (OS Speech API — Zero Local AI CPU Overhead) */}
                <div className="voice-console-box">
                  <div>
                    <div className="voice-status-header">
                      <span className="voice-orb-indicator">
                        <span className={`status-dot ${agentActivity}`} />
                        {!isActive
                          ? 'Eco Standby (0% Polling)'
                          : agentActivity === 'speaking'
                            ? 'Speaking (Talk Anytime to Interrupt)'
                            : agentActivity === 'thinking'
                              ? `Asking ${activePreset.shortName}...`
                              : speechSupported
                                ? 'Listening (Instant Barge-In Ready)'
                                : 'Ready (Type or Click Scan)'}
                      </span>

                      <button
                        type="button"
                        id="btn-toggle-tts"
                        className="btn btn-sm"
                        style={{ padding: '3px 7px', fontSize: '0.72rem' }}
                        onClick={() => {
                          if (ttsEnabled) cancelSpeech();
                          updatePrefs({ ttsEnabled: !ttsEnabled });
                        }}
                        title={ttsEnabled ? 'Mute AI spoken voice' : 'Enable AI spoken voice'}
                      >
                        {ttsEnabled ? <Volume2 size={12} /> : <VolumeX size={12} />}
                        {ttsEnabled ? 'Voice On' : 'Voice Off'}
                      </button>
                    </div>

                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        fontSize: '0.72rem',
                        color: 'var(--text-muted)',
                        fontFamily: 'var(--font-mono)',
                        marginTop: 9,
                      }}
                    >
                      <span>Model: {providerConfig.model.slice(0, 28)}</span>
                      <span>
                        {framesAnalyzedCount} sent · {framesSkippedCount} skipped
                      </span>
                    </div>
                  </div>

                  <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
                    <div className="mic-mode-segmented" role="group" aria-label="Microphone Mode">
                      <button
                        type="button"
                        id="btn-mic-open"
                        aria-pressed={micMode === 'open_mic'}
                        className={`segment-btn ${micMode === 'open_mic' ? 'active' : ''}`}
                        onClick={() => setMicMode('open_mic')}
                      >
                        <Mic size={12} style={{ verticalAlign: 'text-bottom', marginRight: 4 }} />
                        Simultaneous
                      </button>
                      <button
                        type="button"
                        id="btn-mic-ptt"
                        aria-pressed={micMode === 'push_to_talk'}
                        className={`segment-btn ${micMode === 'push_to_talk' ? 'active' : ''}`}
                        onClick={() => setMicMode('push_to_talk')}
                      >
                        Push-to-Talk
                      </button>
                      <button
                        type="button"
                        id="btn-mic-mute"
                        aria-pressed={micMode === 'muted'}
                        className={`segment-btn ${micMode === 'muted' ? 'active' : ''}`}
                        onClick={() => setMicMode('muted')}
                      >
                        <MicOff size={12} style={{ verticalAlign: 'text-bottom', marginRight: 4 }} />
                        Muted
                      </button>
                    </div>

                    {micMode === 'push_to_talk' && (
                      <button
                        type="button"
                        id="btn-ptt-trigger"
                        className={`ptt-hold-btn ${isPttPressed ? 'transmitting' : ''}`}
                        onMouseDown={() => setIsPttPressed(true)}
                        onMouseUp={() => setIsPttPressed(false)}
                        onMouseLeave={() => setIsPttPressed(false)}
                        onTouchStart={() => setIsPttPressed(true)}
                        onTouchEnd={() => setIsPttPressed(false)}
                      >
                        {isPttPressed
                          ? 'Listening — Release to Send...'
                          : 'Hold Here (or Hold V / Space) to Talk'}
                      </button>
                    )}
                  </div>
                </div>
              </div>

              {/* 3-Row Rolling Comms Transcript */}
              <div className="rolling-captions-box" aria-live="polite">
                <div className="rolling-captions-header">
                  <span>Co-Pilot Comms · {activePreset.shortName}</span>
                  <span>
                    {framesSkippedCount > 0
                      ? `${framesSkippedCount} static checks skipped (CPU saved)`
                      : 'Ultra-Low CPU Mode'}
                  </span>
                </div>

                {rollingThreeCaptions.length === 0 ? (
                  <div style={{ fontSize: '0.79rem', color: 'var(--text-muted)' }}>
                    Pick <strong>Qwen</strong>, <strong>Kimi</strong>, <strong>Nemotron</strong>, or{' '}
                    <strong>Local Ollama</strong> in the header, then click <strong>Start Eco Co-Pilot</strong> or ask a question below.
                  </div>
                ) : (
                  rollingThreeCaptions.map((entry) => (
                    <div key={`${entry.source}-${entry.id}`} className="caption-row">
                      <span className={`caption-speaker ${entry.source}`}>
                        {entry.source === 'model'
                          ? activePreset.shortName.toUpperCase()
                          : entry.source === 'user'
                            ? 'PLAYER'
                            : 'SYSTEM'}
                      </span>
                      <span className={`caption-text ${entry.isFinal ? '' : 'interim'}`}>
                        {entry.text}
                      </span>
                    </div>
                  ))
                )}
              </div>

              {/* Always-Available Quick Ask Bar (with automatic screen context attachment!) */}
              <form
                className="text-bargein-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!typedPrompt.trim() || isBusy) return;
                  void sendTextPrompt(typedPrompt);
                  setTypedPrompt('');
                }}
              >
                <input
                  id="input-copilot-prompt"
                  type="text"
                  className="text-input"
                  placeholder={`Ask ${activePreset.shortName} (e.g. "Did I miss anything here?" or "Jump video to Scholar Orin")...`}
                  value={typedPrompt}
                  onChange={(e) => setTypedPrompt(e.target.value)}
                  disabled={isBusy}
                />
                <button
                  type="submit"
                  id="btn-send-copilot-prompt"
                  className="btn btn-primary"
                  disabled={isBusy || !typedPrompt.trim()}
                >
                  {isBusy ? <Loader2 size={14} /> : <Send size={14} />}
                  Ask
                </button>
              </form>
            </div>
          </section>
        </div>

        {/* RIGHT COLUMN: Proactive Tactical Alerts + 100% Completion Roadmap Checklist */}
        <div className="column-stack">
          {alerts.length > 0 && (
            <section className="alerts-stack" aria-label="Proactive Tactical Alerts">
              {alerts.map((al) => (
                <div key={al.id} className={`hud-alert-card ${al.urgency}`}>
                  <div className="hud-alert-content">
                    <div className="hud-alert-title">
                      <AlertTriangle size={15} />
                      <span>{al.title}</span>
                    </div>
                    <p className="hud-alert-msg">{al.message}</p>
                  </div>
                  <div className="hud-alert-actions">
                    {al.timestampSec !== undefined && (
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => handleSeekVideo(al.timestampSec!, true)}
                      >
                        <Play size={12} />
                        {formatTimecode(al.timestampSec)}
                      </button>
                    )}
                    {al.milestoneId && (
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => {
                          updateMilestoneStatus(al.milestoneId!, 'completed', 'Marked from alert');
                          dismissAlert(al.id);
                        }}
                      >
                        <Check size={12} />
                        Done
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => dismissAlert(al.id)}
                      aria-label="Dismiss alert"
                    >
                      <X size={13} />
                    </button>
                  </div>
                </div>
              ))}
            </section>
          )}

          <aside className="panel" aria-labelledby="heading-roadmap-checklist">
            <div className="panel-header">
              <div className="panel-title-group">
                <Compass size={16} color="var(--accent-brass)" />
                <h2 id="heading-roadmap-checklist">
                  {activeRoadmap.game_title} — 100% Checklist
                </h2>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <input
                  ref={importJsonInputRef}
                  type="file"
                  accept="application/json,.json"
                  style={{ display: 'none' }}
                  onChange={handleImportRoadmapJson}
                />
                <button
                  type="button"
                  id="btn-import-roadmap"
                  className="btn btn-sm"
                  onClick={() => importJsonInputRef.current?.click()}
                  title="Import saved 100% roadmap JSON"
                >
                  <Upload size={12} />
                  Import
                </button>
                <button
                  type="button"
                  id="btn-export-roadmap"
                  className="btn btn-sm"
                  onClick={exportActiveRoadmapJson}
                  title="Export 100% roadmap & progress as JSON"
                >
                  <Download size={12} />
                  Export
                </button>
                <button
                  type="button"
                  id="btn-reset-roadmap"
                  className="btn btn-sm"
                  aria-label="Reset checklist progress"
                  onClick={resetActiveRoadmapProgress}
                  title="Reset all objectives to pending"
                >
                  <RotateCcw size={12} />
                </button>
              </div>
            </div>

            <div className="roadmap-body">
              <div className="roadmap-overview-box">
                <div style={{ fontWeight: 650, fontSize: '0.84rem', color: 'var(--text-primary)' }}>
                  {activeRoadmap.region_or_chapter}
                </div>
                <p className="roadmap-overview-text">{activeRoadmap.overview}</p>
                {activeRoadmap.completion_tips.length > 0 && (
                  <ul className="tips-list">
                    {activeRoadmap.completion_tips.map((tip, i) => (
                      <li key={i}>{tip}</li>
                    ))}
                  </ul>
                )}
              </div>

              <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
                <Search
                  size={14}
                  color="var(--text-muted)"
                  style={{ position: 'absolute', left: 10, pointerEvents: 'none' }}
                />
                <input
                  id="input-search-milestones"
                  type="search"
                  aria-label="Search objectives, NPCs, locations, or items"
                  className="text-input"
                  style={{ width: '100%', paddingLeft: 32 }}
                  placeholder="Search quests, NPCs, collectibles, or visual landmarks..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                />
              </div>

              <div className="filter-toolbar">
                <div className="filter-tabs" role="tablist" aria-label="Filter objectives by category">
                  {(
                    [
                      ['all', 'All'],
                      ['missable_only', 'Missables'],
                      ['main_quest', 'Main'],
                      ['side_quest', 'Side Quests'],
                      ['collectible', 'Collectibles'],
                      ['secret', 'Secrets'],
                      ['achievement', 'Achievements'],
                    ] as const
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      role="tab"
                      aria-selected={filter === key}
                      id={`filter-tab-${key}`}
                      className={`filter-tab ${filter === key ? 'active' : ''}`}
                      onClick={() => setFilter(key)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="milestones-list">
                {filteredMilestones.length === 0 ? (
                  <div
                    style={{
                      padding: '20px 14px',
                      textAlign: 'center',
                      color: 'var(--text-muted)',
                      fontSize: '0.82rem',
                    }}
                  >
                    No milestones match your current filter or search query.
                  </div>
                ) : (
                  filteredMilestones.map((m) => {
                    const isVideoNearby =
                      Math.abs(currentVideoTimeSec - m.timestamp_sec) <= 14 &&
                      m.status !== 'completed';
                    return (
                      <article
                        key={m.id}
                        id={`milestone-card-${m.id}`}
                        className={`milestone-item ${m.status === 'completed' ? 'completed' : ''} ${
                          isVideoNearby ? 'video-nearby' : ''
                        }`}
                      >
                        <div className="milestone-top-row">
                          <div className="milestone-left-head">
                            <button
                              type="button"
                              id={`btn-toggle-milestone-${m.id}`}
                              aria-label={`Toggle ${m.title} status (currently ${m.status})`}
                              aria-pressed={m.status === 'completed'}
                              className={`check-toggle-btn ${
                                m.status === 'completed'
                                  ? 'completed'
                                  : m.status === 'in_progress'
                                    ? 'in_progress'
                                    : ''
                              }`}
                              onClick={() => cycleMilestoneStatus(m)}
                              title={`Status: ${m.status} (click to cycle Pending → Active → Completed)`}
                            >
                              <Check size={13} strokeWidth={3} />
                            </button>

                            <div className="milestone-title-wrap">
                              <h3 className="milestone-title">{m.title}</h3>
                              <div className="milestone-badges-row">
                                <span className={`cat-tag ${m.is_missable ? 'missable' : ''}`}>
                                  {m.is_missable ? 'MISSABLE' : m.category.replace('_', ' ')}
                                </span>
                                <span className="location-label">{m.location}</span>
                                {m.status === 'in_progress' && (
                                  <span className="meta-tag amber">ACTIVE TARGET</span>
                                )}
                              </div>
                            </div>
                          </div>

                          <button
                            type="button"
                            id={`btn-jump-${m.id}`}
                            className="timestamp-jump-btn"
                            aria-label={`Jump playthrough video to ${m.timestamp_label} for ${m.title}`}
                            onClick={() => handleSeekVideo(m.timestamp_sec, true)}
                            title="Jump background playthrough video to this exact timestamp"
                          >
                            <Play size={11} />
                            {m.timestamp_label}
                          </button>
                        </div>

                        {m.is_missable && m.point_of_no_return_warning && m.status !== 'completed' && (
                          <div className="missable-warning-banner">
                            {m.point_of_no_return_warning}
                          </div>
                        )}

                        <p className="milestone-steps">{m.action_steps}</p>

                        {m.visual_cues && (
                          <div className="milestone-visual-cue">
                            <strong>Vision Trigger:</strong> {m.visual_cues}
                          </div>
                        )}
                      </article>
                    );
                  })
                )}
              </div>
            </div>
          </aside>
        </div>
      </main>

      <AnalyzeWalkthroughModal
        isOpen={isAnalyzeOpen}
        providerConfig={providerConfig}
        onClose={() => setIsAnalyzeOpen(false)}
        onAnalyzed={handleRoadmapAnalyzed}
      />

      <SettingsModal
        isOpen={isSettingsOpen}
        onClose={() => setIsSettingsOpen(false)}
        providerConfig={providerConfig}
        envKeysPresent={envKeysPresent}
        onSelectProvider={handleSelectProvider}
        onUpdateProviderConfig={handleUpdateProviderConfig}
        onProviderVerified={setProviderVerified}
        onEnvKeySaved={handleEnvKeySaved}
        cpuProfile={cpuProfile}
        setCpuProfile={(val) => updatePrefs({ cpuProfile: val })}
        diffSensitivity={diffSensitivity}
        setDiffSensitivity={(val) => updatePrefs({ diffSensitivity: val })}
        ignoreHudEdges={ignoreHudEdges}
        setIgnoreHudEdges={(val) => updatePrefs({ ignoreHudEdges: val })}
        proactiveAlerts={proactiveAlerts}
        setProactiveAlerts={(val) => updatePrefs({ proactiveAlerts: val })}
        ttsEnabled={ttsEnabled}
        setTtsEnabled={(val) => updatePrefs({ ttsEnabled: val })}
        voiceSettings={{
          engine: voiceEngine,
          // Voices belong to one engine, so switching starts from that engine's default.
          setEngine: (val) => updatePrefs({ voiceEngine: val, voice: '' }),
          neuralStatus,
          vadBargeIn,
          setVadBargeIn: (val) => updatePrefs({ vadBargeIn: val }),
          voice,
          setVoice: (val) => updatePrefs({ voice: val }),
          voiceModel,
          setVoiceModel: (val) => updatePrefs({ voiceModel: val }),
          isElevenLabsReady,
          onElevenLabsKeySaved: () => setIsElevenLabsReady(true),
          onPreviewVoice: previewVoice,
        }}
        videoProximityRadar={videoProximityRadar}
        setVideoProximityRadar={(val) => updatePrefs({ videoProximityRadar: val })}
      />

      {hudWindow && (
        <MiniHud
          hudWindow={hudWindow}
          view={miniHudView}
          isActive={isActive}
          micMode={micMode}
          isPttPressed={isPttPressed}
          onPttChange={setIsPttPressed}
        />
      )}
    </div>
  );
}

export default App;
