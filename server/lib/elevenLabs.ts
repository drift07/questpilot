import { DEFAULT_ELEVENLABS_VOICE, ELEVENLABS_MODELS } from '../../src/data/elevenLabs.ts';
import { ProviderError } from './chatClient.ts';

const BASE_URL = process.env.ELEVENLABS_BASE_URL || 'https://api.elevenlabs.io';
const MAX_TEXT_CHARS = 800;

async function toError(resp: Response): Promise<ProviderError> {
  const body = (await resp.json().catch(() => null)) as { detail?: unknown } | null;
  const detail = (body?.detail || {}) as { message?: string; status?: string; code?: string };
  const reason = `${detail.status ?? ''} ${detail.code ?? ''} ${detail.message ?? ''}`;

  if (/quota/i.test(reason)) {
    return new ProviderError(429, 'Your ElevenLabs credits have run out.');
  }
  if (resp.status === 402 || /free (?:tier )?user|paid plan|upgrade/i.test(reason)) {
    return new ProviderError(
      402,
      'Your ElevenLabs plan does not allow this voice through the API. Library voices such as Talia need a paid plan. You can also pick a voice you created yourself.',
    );
  }
  if (resp.status === 401 || resp.status === 403) {
    return new ProviderError(401, `ElevenLabs rejected the API key. ${detail.message ?? ''}`.trim());
  }
  return new ProviderError(
    resp.status,
    `ElevenLabs error ${resp.status}: ${detail.message || 'please try again.'}`,
  );
}

export interface SpeechRequest {
  apiKey: string;
  text: string;
  voiceId: string;
  modelId: string;
  previousText: string;
  signal: AbortSignal;
}

/** Returns one sentence as MP3. Small 22 kHz files start sooner and decode with next to no CPU. */
export async function synthesizeSpeech(req: SpeechRequest): Promise<Response> {
  const voiceId = /^[A-Za-z0-9]{10,40}$/.test(req.voiceId)
    ? req.voiceId
    : DEFAULT_ELEVENLABS_VOICE.id;
  const modelId = ELEVENLABS_MODELS.find((m) => m.id === req.modelId) ?? ELEVENLABS_MODELS[0];

  const resp = await fetch(
    `${BASE_URL}/v1/text-to-speech/${voiceId}/stream?output_format=mp3_22050_32`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'xi-api-key': req.apiKey },
      body: JSON.stringify({
        text: req.text.slice(0, MAX_TEXT_CHARS),
        model_id: modelId.id,
        // Keeps the tone steady from one sentence to the next.
        previous_text: req.previousText.slice(-MAX_TEXT_CHARS) || undefined,
        voice_settings: { stability: 0.5, similarity_boost: 0.75, speed: 0.95 },
      }),
      signal: AbortSignal.any([req.signal, AbortSignal.timeout(15_000)]),
    },
  );
  if (!resp.ok) throw await toError(resp);
  return resp;
}

/** The account's own voices. ElevenLabs' expiring "premade" ones are left out. */
export async function listVoices(apiKey: string): Promise<Array<{ id: string; name: string }>> {
  const resp = await fetch(`${BASE_URL}/v2/voices?page_size=100&voice_type=non-default`, {
    headers: { 'xi-api-key': apiKey },
    signal: AbortSignal.timeout(10_000),
  });
  if (!resp.ok) throw await toError(resp);
  const data = (await resp.json()) as {
    voices?: Array<{ voice_id: string; name: string; category?: string }>;
  };
  return (data.voices || [])
    .filter((v) => v.category !== 'premade')
    .map((v) => ({ id: v.voice_id, name: v.name }));
}
