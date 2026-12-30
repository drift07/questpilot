export const ELEVENLABS_KEY_ENV = 'ELEVENLABS_API_KEY';

/**
 * "Warm Soft Guide", one of ElevenLabs' permanent Infinity voices. Avoid their older Default
 * voices (Sarah, Jessica, Lily...): those stop working after December 31, 2026.
 */
export const DEFAULT_ELEVENLABS_VOICE = { id: 'OZ0L6eISlOejga3XjDFt', name: 'Talia (warm, soft)' };

export const ELEVENLABS_MODELS = [
  { id: 'eleven_flash_v2_5', label: 'Fast (Flash v2.5, half the credits)' },
  { id: 'eleven_multilingual_v2', label: 'Highest quality (Multilingual v2, slower to start)' },
] as const;

export type ElevenLabsModelId = (typeof ELEVENLABS_MODELS)[number]['id'];
