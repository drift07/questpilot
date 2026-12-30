import { useEffect, useState } from 'react';
import { ExternalLink, Save, Volume2 } from 'lucide-react';
import {
  DEFAULT_ELEVENLABS_VOICE,
  ELEVENLABS_KEY_ENV,
  ELEVENLABS_MODELS,
  type ElevenLabsModelId,
} from '../data/elevenLabs';
import { KOKORO_DOWNLOAD, KOKORO_VOICES } from '../data/kokoro';
import { useVoices } from '../hooks/useVoices';
import type { NeuralVoiceStatus } from '../utils/kokoroClient';
import type { VoiceEngine } from '../utils/speechQueue';
import { describeVoice } from '../utils/voices';

export interface VoiceSettingsProps {
  engine: VoiceEngine;
  setEngine: (engine: VoiceEngine) => void;
  neuralStatus: NeuralVoiceStatus;
  vadBargeIn: boolean;
  setVadBargeIn: (on: boolean) => void;
  /** '' = automatic, 'eleven:<id>', 'kokoro:<id>' or 'browser:<name>'. */
  voice: string;
  setVoice: (voice: string) => void;
  voiceModel: ElevenLabsModelId;
  setVoiceModel: (model: ElevenLabsModelId) => void;
  isElevenLabsReady: boolean;
  onElevenLabsKeySaved: () => void;
  onPreviewVoice: () => void;
}

const ENGINES: Array<{ id: VoiceEngine; label: string }> = [
  { id: 'os', label: 'OS Instant Voice (free, ~0% CPU)' },
  { id: 'kokoro', label: 'Free Neural Voice (Kokoro, runs on your PC)' },
  { id: 'elevenlabs', label: 'ElevenLabs (optional, needs a paid key)' },
];

function describeNeuralStatus(status: NeuralVoiceStatus): string {
  if (status.state === 'loading') return `Loading the voice: ${status.percent}%`;
  if (status.state === 'ready') return 'The voice is loaded and ready.';
  if (status.state === 'failed') return `The voice could not load: ${status.message}`;
  return `First use downloads the voice (${KOKORO_DOWNLOAD}). It is then kept by this browser.`;
}

export function VoiceSettings({
  engine,
  setEngine,
  neuralStatus,
  vadBargeIn,
  setVadBargeIn,
  voice,
  setVoice,
  voiceModel,
  setVoiceModel,
  isElevenLabsReady,
  onElevenLabsKeySaved,
  onPreviewVoice,
}: VoiceSettingsProps) {
  const browserVoices = useVoices();
  const [ownVoices, setOwnVoices] = useState<Array<{ id: string; name: string }>>([]);
  const [apiKey, setApiKey] = useState('');
  const [message, setMessage] = useState('');

  useEffect(() => {
    if (!isElevenLabsReady) return;
    const controller = new AbortController();
    fetch('/api/elevenlabs-voices', { signal: controller.signal })
      .then((r) => r.json())
      .then((d: { voices?: Array<{ id: string; name: string }> }) => setOwnVoices(d.voices || []))
      .catch(() => {});
    return () => controller.abort();
  }, [isElevenLabsReady]);

  const saveKey = async () => {
    setMessage('');
    try {
      const resp = await fetch('/api/save-env-key', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ providerId: 'elevenlabs', apiKey: apiKey.trim() }),
      });
      const data = (await resp.json()) as { ok?: boolean; error?: string };
      if (!resp.ok || !data.ok) throw new Error(data.error || 'Could not save the key.');
      setApiKey('');
      setMessage(`Saved to your local .env as ${ELEVENLABS_KEY_ENV}. Press Preview to hear it.`);
      onElevenLabsKeySaved();
    } catch (err: unknown) {
      setMessage(err instanceof Error ? err.message : 'Could not save the key.');
    }
  };

  const defaultOsVoice = browserVoices[0] && describeVoice(browserVoices[0]);

  return (
    <div className="field-group">
      <label htmlFor="select-voice-engine">Voice Engine</label>
      <select
        id="select-voice-engine"
        className="select-control"
        value={engine}
        onChange={(e) => setEngine(e.target.value as VoiceEngine)}
      >
        {ENGINES.map((option) => (
          <option key={option.id} value={option.id}>
            {option.label}
          </option>
        ))}
      </select>

      <div style={{ display: 'flex', gap: 8 }}>
        <select
          id="select-voice"
          aria-label="Voice"
          className="select-control"
          style={{ flex: 1, minWidth: 0 }}
          value={voice}
          onChange={(e) => setVoice(e.target.value)}
        >
          {engine === 'os' && (
            <>
              <option value="">Automatic{defaultOsVoice ? `: ${defaultOsVoice}` : ''}</option>
              {browserVoices.map((v) => (
                <option key={v.voiceURI} value={`browser:${v.name}`}>
                  {describeVoice(v)}
                </option>
              ))}
            </>
          )}
          {engine === 'kokoro' &&
            KOKORO_VOICES.map((v, i) => (
              <option key={v.id} value={i === 0 ? '' : `kokoro:${v.id}`}>
                {v.label}
              </option>
            ))}
          {engine === 'elevenlabs' && (
            <>
              <option value="">{DEFAULT_ELEVENLABS_VOICE.name}</option>
              {ownVoices
                .filter((v) => v.id !== DEFAULT_ELEVENLABS_VOICE.id)
                .map((v) => (
                  <option key={v.id} value={`eleven:${v.id}`}>
                    {v.name}
                  </option>
                ))}
            </>
          )}
        </select>
        <button type="button" id="btn-preview-voice" className="btn" onClick={onPreviewVoice}>
          <Volume2 size={14} />
          Preview
        </button>
      </div>

      {engine === 'os' && (
        <span className="field-hint">
          Starts instantly and leaves your PC free for the game. Microsoft Edge has the most natural
          free voices.
        </span>
      )}

      {engine === 'kokoro' && (
        <>
          <span role="status" id="neural-voice-status" className="field-hint">
            {describeNeuralStatus(neuralStatus)}
          </span>
          <span className="field-hint">
            Free, private and offline once downloaded. It keeps one CPU core busy while it prepares
            speech and starts a few seconds later than the OS voice, which fills in until it is
            ready.
          </span>
        </>
      )}

      {engine === 'elevenlabs' && (
        <>
          {isElevenLabsReady && (
            <select
              id="select-voice-model"
              aria-label="ElevenLabs quality"
              className="select-control"
              value={voiceModel}
              onChange={(e) => setVoiceModel(e.target.value as ElevenLabsModelId)}
            >
              {ELEVENLABS_MODELS.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </select>
          )}
          <div style={{ display: 'flex', gap: 8 }}>
            <input
              id="input-elevenlabs-key"
              type="password"
              aria-label="ElevenLabs API key"
              className="text-input"
              style={{ flex: 1, minWidth: 0 }}
              placeholder={
                isElevenLabsReady
                  ? 'ElevenLabs key found in .env (paste a new one to replace it)'
                  : 'Paste your ElevenLabs API key...'
              }
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              autoComplete="off"
            />
            <button
              type="button"
              id="btn-save-elevenlabs-key"
              className="btn"
              onClick={saveKey}
              disabled={!apiKey.trim()}
            >
              <Save size={14} />
              Save Key to Local .env
            </button>
          </div>
          {message && <span role="status" className="field-hint">{message}</span>}
          <span className="field-hint">
            ElevenLabs uses your credits and receives the text of each spoken reply. Talia needs a
            paid ElevenLabs plan. Without a working key, the OS voice speaks.{' '}
            <a
              href="https://elevenlabs.io/app/developers/api-keys"
              target="_blank"
              rel="noreferrer"
              style={{ color: 'var(--accent-brass)' }}
            >
              Get a key <ExternalLink size={11} />
            </a>
          </span>
        </>
      )}

      <label style={{ display: 'flex', alignItems: 'center', gap: 9, cursor: 'pointer', fontSize: '0.82rem' }}>
        <input
          id="chk-vad-barge-in"
          type="checkbox"
          checked={vadBargeIn}
          onChange={(e) => setVadBargeIn(e.target.checked)}
        />
        Speak to interrupt (Silero, runs on your PC)
      </label>
      <span className="field-hint">
        Uses the microphone only while the co-pilot is talking. Wear headphones, or it may hear itself
        and stop.
      </span>
    </div>
  );
}
