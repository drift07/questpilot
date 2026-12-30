import { useEffect, useState } from 'react';
import { CheckCircle2, Copy, ExternalLink, RefreshCw } from 'lucide-react';
import { PROVIDER_PRESETS } from '../data/providers';
import type { LocalModels, LocalServer } from '../types/localModels';
import type { ProviderConfig, ProviderId } from '../types/roadmap';

interface FreeStackSetupProps {
  providerConfig: ProviderConfig;
  envKeysPresent: Record<ProviderId, boolean>;
  onUse: (id: ProviderId, patch?: Partial<ProviderConfig>) => void;
}

const LM_STUDIO_URL = 'http://127.0.0.1:1234/v1';
const LIGHT_MODEL = 'qwen2.5vl:3b';
const PULL_COMMAND = `ollama pull ${LIGHT_MODEL}`;

const CLOUD_OPTIONS: Array<{ id: ProviderId; title: string; detail: string }> = [
  {
    id: 'gemini',
    title: 'Google Gemini Free Tier',
    detail: 'Quickest start: nothing to download. Google may use what you send.',
  },
  {
    id: 'openrouter',
    title: 'OpenRouter :free models',
    detail: 'About 50 free requests a day, so set the CPU profile to Manual Scan Only.',
  },
  {
    id: 'nemotron',
    title: 'NVIDIA NIM',
    detail: 'Free trial access with a limit on requests per minute.',
  },
];

function describeOllama(server: LocalServer | null): string {
  if (!server) return 'Looking for Ollama on this PC...';
  if (!server.isRunning) return 'Not running on this PC. Install or start Ollama, then check again.';
  const seeing = server.models.filter((m) => m.canSee);
  if (seeing.length === 0) return 'Running, but no installed model can see your screen yet.';
  return 'Running. Offline and private, but it shares your graphics card with the game.';
}

export function FreeStackSetup({ providerConfig, envKeysPresent, onUse }: FreeStackSetupProps) {
  const [local, setLocal] = useState<LocalModels | null>(null);
  const [hasFailed, setHasFailed] = useState(false);
  const [isCopied, setIsCopied] = useState(false);
  const [checkCount, setCheckCount] = useState(0);

  // One check each time Settings opens or the button is pressed; nothing polls while you play.
  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/ollama-models', { signal: controller.signal })
      .then(async (resp) => {
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        setLocal((await resp.json()) as LocalModels);
        setHasFailed(false);
      })
      .catch(() => {
        if (!controller.signal.aborted) setHasFailed(true);
      });
    return () => controller.abort();
  }, [checkCount]);

  const checkAgain = () => {
    setLocal(null);
    setHasFailed(false);
    setCheckCount((n) => n + 1);
  };

  const copyCommand = async () => {
    try {
      await navigator.clipboard.writeText(PULL_COMMAND);
      setIsCopied(true);
    } catch {
      setIsCopied(false);
    }
  };

  const isLmStudioActive =
    providerConfig.providerId === 'ollama' && providerConfig.baseUrl === LM_STUDIO_URL;
  const isActive = (id: ProviderId) => providerConfig.providerId === id && !isLmStudioActive;
  const seeing = local?.ollama.models.filter((m) => m.canSee) ?? [];
  const lmStudioModel = local?.lmStudio.models.find((m) => m.canSee);

  const renderUse = (id: ProviderId, isDisabled = false, patch?: Partial<ProviderConfig>) => (
    <button
      type="button"
      id={`btn-free-${id}`}
      className="btn btn-sm"
      aria-pressed={isActive(id)}
      disabled={isDisabled}
      onClick={() => onUse(id, patch)}
    >
      {isActive(id) && <CheckCircle2 size={13} />}
      {isActive(id) ? 'In use' : 'Use'}
    </button>
  );

  return (
    <section id="free-stack" className="free-stack" aria-labelledby="free-stack-title">
      <h3 id="free-stack-title">100% Free Stack: $0/month</h3>
      <p className="field-hint">
        Pick a free AI below. Choosing one also keeps the voice on a free engine.
      </p>

      {CLOUD_OPTIONS.map((option) => (
        <div key={option.id} className="free-stack-row">
          <div>
            <strong>{option.title}</strong>
            <span className="field-hint">
              {option.detail}{' '}
              {envKeysPresent[option.id] ? (
                'Key saved.'
              ) : (
                <a href={PROVIDER_PRESETS[option.id].keyHelpUrl} target="_blank" rel="noreferrer">
                  Get a free key <ExternalLink size={11} />
                </a>
              )}
            </span>
          </div>
          {renderUse(option.id)}
        </div>
      ))}

      <div className="free-stack-row">
        <div>
          <strong>Local Ollama (offline, no key)</strong>
          <span role="status" id="ollama-status" className="field-hint">
            {hasFailed ? 'Could not check. Is the QuestPilot server running?' : describeOllama(local?.ollama ?? null)}
          </span>
        </div>
        <button
          type="button"
          id="btn-check-ollama"
          className="btn btn-sm"
          aria-label="Check for Ollama again"
          onClick={checkAgain}
        >
          <RefreshCw size={13} />
        </button>
        {renderUse('ollama', seeing.length === 0, { model: seeing[0]?.name })}
      </div>

      {seeing.length > 0 && (
        <div className="free-stack-extra">
          {seeing.map((m) => (
            <button
              key={m.name}
              type="button"
              className={`filter-tab ${isActive('ollama') && providerConfig.model === m.name ? 'active' : ''}`}
              onClick={() => onUse('ollama', { model: m.name })}
            >
              {m.name} ({m.sizeGb} GB)
            </button>
          ))}
        </div>
      )}

      {local && seeing.length === 0 && (
        <div className="free-stack-extra">
          {!local.ollama.isRunning && (
            <a href="https://ollama.com/download" target="_blank" rel="noreferrer">
              Get Ollama <ExternalLink size={11} />
            </a>
          )}
          <code>{PULL_COMMAND}</code>
          <button type="button" className="btn btn-sm" onClick={copyCommand}>
            <Copy size={12} />
            {isCopied ? 'Copied' : 'Copy'}
          </button>
          <span className="field-hint">3.2 GB download. For better answers: qwen2.5vl:7b (6 GB).</span>
        </div>
      )}

      <div className="free-stack-extra">
        <span className="field-hint">Also ready:</span>
        <button
          type="button"
          id="btn-free-lmstudio"
          className={`filter-tab ${isLmStudioActive ? 'active' : ''}`}
          onClick={() =>
            onUse('ollama', { baseUrl: LM_STUDIO_URL, model: lmStudioModel?.name ?? 'local-model' })
          }
        >
          LM Studio ({local?.lmStudio.isRunning ? 'running, free' : 'local, free'})
        </button>
        {(['qwen', 'kimi'] as const).map((id) => (
          <button
            key={id}
            type="button"
            className={`filter-tab ${isActive(id) ? 'active' : ''}`}
            onClick={() => onUse(id)}
          >
            {PROVIDER_PRESETS[id].shortName} ({id === 'qwen' ? 'free trial, then paid' : 'paid'})
          </button>
        ))}
      </div>
    </section>
  );
}
