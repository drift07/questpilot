import { useEffect, useState } from 'react';
import { CheckCircle2, Cpu, ExternalLink, KeyRound, Loader2, Save, Sliders, X } from 'lucide-react';
import { PROVIDER_ORDER, PROVIDER_PRESETS } from '../data/providers';
import { CPU_PROFILE_SPECS } from '../hooks/useLocalCoPilot';
import type { CpuProfile, ProviderConfig, ProviderId } from '../types/roadmap';
import { providerHeaders } from '../utils/copilotClient';
import { effectiveThreshold } from '../utils/pixelDiff';
import { FreeStackSetup } from './FreeStackSetup';
import { VoiceSettings, type VoiceSettingsProps } from './VoiceSettings';

interface SettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  providerConfig: ProviderConfig;
  envKeysPresent: Record<ProviderId, boolean>;
  onSelectProvider: (id: ProviderId) => void;
  onUpdateProviderConfig: (patch: Partial<ProviderConfig>) => void;
  onProviderVerified: (valid: boolean) => void;
  onEnvKeySaved: (id: ProviderId) => void;
  cpuProfile: CpuProfile;
  setCpuProfile: (val: CpuProfile) => void;
  diffSensitivity: number;
  setDiffSensitivity: (val: number) => void;
  ignoreHudEdges: boolean;
  setIgnoreHudEdges: (val: boolean) => void;
  proactiveAlerts: boolean;
  setProactiveAlerts: (val: boolean) => void;
  ttsEnabled: boolean;
  setTtsEnabled: (val: boolean) => void;
  voiceSettings: VoiceSettingsProps;
  videoProximityRadar: boolean;
  setVideoProximityRadar: (val: boolean) => void;
}

export function SettingsModal({
  isOpen,
  onClose,
  providerConfig,
  envKeysPresent,
  onSelectProvider,
  onUpdateProviderConfig,
  onProviderVerified,
  onEnvKeySaved,
  cpuProfile,
  setCpuProfile,
  diffSensitivity,
  setDiffSensitivity,
  ignoreHudEdges,
  setIgnoreHudEdges,
  proactiveAlerts,
  setProactiveAlerts,
  ttsEnabled,
  setTtsEnabled,
  voiceSettings,
  videoProximityRadar,
  setVideoProximityRadar,
}: SettingsModalProps) {
  const [verifyState, setVerifyState] = useState<'idle' | 'checking' | 'valid' | 'invalid'>('idle');
  const [verifyMsg, setVerifyMsg] = useState('');
  const [isSavingKey, setIsSavingKey] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const preset = PROVIDER_PRESETS[providerConfig.providerId];
  const hasEnvKey = Boolean(envKeysPresent[providerConfig.providerId]);

  const handleVerify = async () => {
    setVerifyState('checking');
    setVerifyMsg('');
    try {
      const resp = await fetch('/api/verify-provider', {
        method: 'POST',
        headers: providerHeaders(providerConfig),
        body: '{}',
      });
      const data = (await resp.json()) as {
        ok?: boolean;
        error?: string;
        model?: string;
        fallbackFrom?: string;
        fallbackReason?: 'busy' | 'limit';
      };
      if (resp.ok && data.ok) {
        setVerifyState('valid');
        setVerifyMsg(
          data.fallbackFrom
            ? `Your key works. ${data.fallbackFrom} ${data.fallbackReason === 'limit' ? 'has reached its limit' : 'is overloaded'}, so ${data.model} answers for now.`
            : `Connected cleanly to ${preset.shortName} (${data.model || providerConfig.model}).`,
        );
        onProviderVerified(true);
      } else {
        setVerifyState('invalid');
        setVerifyMsg(data.error || 'Connection test failed.');
        onProviderVerified(false);
      }
    } catch (err: unknown) {
      setVerifyState('invalid');
      setVerifyMsg(err instanceof Error ? err.message : 'Network error contacting provider.');
      onProviderVerified(false);
    }
  };

  const handleSaveKey = async () => {
    setIsSavingKey(true);
    try {
      const resp = await fetch('/api/save-env-key', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          providerId: providerConfig.providerId,
          apiKey: providerConfig.apiKey.trim(),
        }),
      });
      const data = (await resp.json()) as { ok?: boolean; error?: string; envVar?: string };
      if (!resp.ok || !data.ok) throw new Error(data.error || 'Could not save the key.');
      onEnvKeySaved(providerConfig.providerId);
      // Saved is not the same as working, so this must not show the "connected" tick.
      setVerifyState('idle');
      setVerifyMsg(`Saved to your local .env as ${data.envVar}. Press Test Connection to check it.`);
    } catch (err: unknown) {
      setVerifyState('invalid');
      setVerifyMsg(err instanceof Error ? err.message : 'Could not save the key.');
    } finally {
      setIsSavingKey(false);
    }
  };

  const threshold = effectiveThreshold(
    CPU_PROFILE_SPECS[cpuProfile].diffThresholdPct,
    diffSensitivity,
  );

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="settings-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal-card" style={{ maxWidth: 640 }}>
        <div className="panel-header">
          <div className="panel-title-group">
            <Sliders size={16} color="var(--accent-brass)" />
            <h2 id="settings-modal-title">Local AI Provider (Qwen / Kimi / Nemotron) &amp; CPU Eco</h2>
          </div>
          <button
            type="button"
            id="btn-close-settings"
            aria-label="Close settings modal"
            className="btn btn-sm"
            onClick={onClose}
          >
            <X size={14} />
          </button>
        </div>

        <div className="modal-body" style={{ maxHeight: '80vh', overflowY: 'auto' }}>
          <FreeStackSetup
            providerConfig={providerConfig}
            envKeysPresent={envKeysPresent}
            onUse={(id, patch) => {
              onSelectProvider(id);
              if (patch) onUpdateProviderConfig(patch);
              if (voiceSettings.engine === 'elevenlabs') voiceSettings.setEngine('os');
              setVerifyState('idle');
              setVerifyMsg('');
            }}
          />

          {/* Provider Selection */}
          <div className="field-group">
            <label htmlFor="select-provider-id">AI Provider</label>
            <select
              id="select-provider-id"
              className="select-control"
              value={providerConfig.providerId}
              onChange={(e) => {
                onSelectProvider(e.target.value as ProviderId);
                setVerifyState('idle');
                setVerifyMsg('');
              }}
            >
              {PROVIDER_ORDER.map((id) => (
                <option key={id} value={id}>
                  {PROVIDER_PRESETS[id].name}
                </option>
              ))}
            </select>
            <span className="field-hint">{preset.notes}</span>
          </div>

          {/* Model ID + Quick Picks */}
          <div className="live-split-grid">
            <div className="field-group">
              <label htmlFor="input-provider-model">Vision / Chat Model ID</label>
              <input
                id="input-provider-model"
                type="text"
                className="text-input"
                value={providerConfig.model}
                onChange={(e) => {
                  onUpdateProviderConfig({ model: e.target.value });
                  setVerifyState('idle');
                }}
              />
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, marginTop: 2 }}>
                {preset.suggestedModels.map((m) => (
                  <button
                    key={m}
                    type="button"
                    className={`filter-tab ${providerConfig.model === m ? 'active' : ''}`}
                    style={{ fontSize: '0.69rem', padding: '2px 7px' }}
                    onClick={() => {
                      onUpdateProviderConfig({ model: m });
                      setVerifyState('idle');
                    }}
                  >
                    {m}
                  </button>
                ))}
              </div>
            </div>

            <div className="field-group">
              <label htmlFor="input-provider-base-url">OpenAI-Compatible Base URL</label>
              <input
                id="input-provider-base-url"
                type="url"
                className="text-input"
                value={providerConfig.baseUrl}
                onChange={(e) => {
                  onUpdateProviderConfig({ baseUrl: e.target.value });
                  setVerifyState('idle');
                }}
              />
              <span className="field-hint">
                Works with DashScope, Moonshot, NVIDIA NIM, Ollama (`:11434/v1`), or LM Studio (`:1234/v1`).
              </span>
            </div>
          </div>

          {/* API Key + Verify */}
          <div className="field-group">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
              <label htmlFor="input-api-key-override">
                {preset.shortName} API Key{' '}
                {!preset.requiresApiKey
                  ? '(Optional for Localhost)'
                  : hasEnvKey
                    ? '(Detected in Local .env)'
                    : `(or set ${preset.keyEnvVars[0]} in .env)`}
              </label>
              <a
                href={preset.keyHelpUrl}
                target="_blank"
                rel="noreferrer"
                style={{
                  color: 'var(--accent-brass)',
                  fontSize: '0.75rem',
                  fontWeight: 600,
                  textDecoration: 'none',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                }}
              >
                {preset.keyHelpLabel}
                <ExternalLink size={12} />
              </a>
            </div>

            <div style={{ display: 'flex', gap: 8 }}>
              <input
                id="input-api-key-override"
                type="password"
                className="text-input"
                style={{ flex: 1 }}
                placeholder={
                  !preset.requiresApiKey
                    ? 'Leave blank for local Ollama / LM Studio'
                    : hasEnvKey
                      ? `Using ${preset.keyEnvVars[0]} from .env (paste here to override)`
                      : `Paste your ${preset.shortName} API key...`
                }
                value={providerConfig.apiKey}
                onChange={(e) => {
                  onUpdateProviderConfig({ apiKey: e.target.value });
                  setVerifyState('idle');
                }}
                autoComplete="off"
              />
              <button
                type="button"
                id="btn-verify-api-key"
                className="btn"
                onClick={handleVerify}
                disabled={verifyState === 'checking'}
              >
                {verifyState === 'checking' ? (
                  <Loader2 size={14} />
                ) : verifyState === 'valid' ? (
                  <CheckCircle2 size={14} color="var(--status-complete)" />
                ) : (
                  <KeyRound size={14} />
                )}
                {verifyState === 'checking' ? 'Testing...' : 'Test Connection'}
              </button>
              <button
                type="button"
                id="btn-save-env-key"
                className="btn"
                onClick={handleSaveKey}
                disabled={isSavingKey || !providerConfig.apiKey.trim()}
                title={`Writes ${preset.keyEnvVars[0]} to the .env file in your QuestPilot folder`}
              >
                <Save size={14} />
                Save Key to Local .env
              </button>
            </div>

            {verifyMsg && (
              <div
                style={{
                  fontSize: '0.76rem',
                  color:
                    verifyState === 'invalid' ? 'hsl(14, 88%, 74%)' : 'hsl(154, 60%, 70%)',
                }}
              >
                {verifyMsg}
              </div>
            )}
          </div>

          {/* Low-CPU Eco Profile */}
          <div className="field-group">
            <label htmlFor="select-cpu-profile" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <Cpu size={14} color="var(--status-complete)" />
              Gaming PC CPU Profile
            </label>
            <select
              id="select-cpu-profile"
              className="select-control"
              value={cpuProfile}
              onChange={(e) => setCpuProfile(e.target.value as CpuProfile)}
            >
              <option value="eco">
                Ultra-Low CPU Eco (Recommended) — checks every 8s, slowing to 20s when quiet, 512px JPEG
              </option>
              <option value="balanced">
                Balanced Watch — checks every 4s, slowing to 10s when quiet, 640px JPEG
              </option>
              <option value="manual_only">
                Manual Scan Only (0% background polling CPU) — only captures when you speak or click Scan
              </option>
            </select>
            <span className="field-hint">
              Screen capture requests only 2 FPS from your OS compositor and runs a 48×27 pixel-diff filter (&lt;0.2ms) before encoding—keeping game FPS untouched.
            </span>
          </div>

          <div className="field-group">
            <label htmlFor="range-diff-sensitivity">Diff Sensitivity: {diffSensitivity}</label>
            <input
              id="range-diff-sensitivity"
              type="range"
              min={1}
              max={10}
              step={1}
              value={diffSensitivity}
              onChange={(e) => setDiffSensitivity(Number(e.target.value))}
              disabled={cpuProfile === 'manual_only'}
              style={{ accentColor: 'var(--accent-brass)' }}
            />
            <span className="field-hint">
              {cpuProfile === 'manual_only'
                ? 'Not used in Manual Scan Only.'
                : `The AI checks your screen once ${threshold}% of it has changed. Lower the slider if rain, particles or idle animations trigger too many checks.`}
            </span>
          </div>

          <VoiceSettings {...voiceSettings} />

          {/* Behavior Toggles */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: 9, cursor: 'pointer', fontSize: '0.82rem' }}>
              <input
                id="chk-ignore-hud-edges"
                type="checkbox"
                checked={ignoreHudEdges}
                onChange={(e) => setIgnoreHudEdges(e.target.checked)}
              />
              Ignore HUD Edges (skip the top and bottom 12%, where minimaps and health bars animate)
            </label>

            <label style={{ display: 'flex', alignItems: 'center', gap: 9, cursor: 'pointer', fontSize: '0.82rem' }}>
              <input
                id="chk-proactive-alerts"
                type="checkbox"
                checked={proactiveAlerts}
                onChange={(e) => setProactiveAlerts(e.target.checked)}
              />
              Autonomous Eco Missable Watch (only alerts when screen changes near a missable)
            </label>

            <label style={{ display: 'flex', alignItems: 'center', gap: 9, cursor: 'pointer', fontSize: '0.82rem' }}>
              <input
                id="chk-tts-enabled"
                type="checkbox"
                checked={ttsEnabled}
                onChange={(e) => setTtsEnabled(e.target.checked)}
              />
              Spoken Voice Callouts with Instant Barge-In
            </label>

            <label style={{ display: 'flex', alignItems: 'center', gap: 9, cursor: 'pointer', fontSize: '0.82rem' }}>
              <input
                id="chk-proximity-radar"
                type="checkbox"
                checked={videoProximityRadar}
                onChange={(e) => setVideoProximityRadar(e.target.checked)}
              />
              Background Video Timestamp Proximity Radar (12s Pre-Warning before missables)
            </label>
          </div>

          <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 4 }}>
            <button type="button" id="btn-save-settings" className="btn btn-primary" onClick={onClose}>
              Done
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
