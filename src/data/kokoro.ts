export const KOKORO_MODEL = 'onnx-community/Kokoro-82M-v1.0-ONNX';
export const KOKORO_DOWNLOAD = 'about 92 MB';

/** The best-rated voices, softest first. */
export const KOKORO_VOICES = [
  { id: 'af_heart', label: 'Heart (warm, soft)' },
  { id: 'af_nicole', label: 'Nicole (close to a whisper)' },
  { id: 'af_bella', label: 'Bella (bright)' },
  { id: 'bf_emma', label: 'Emma (British)' },
  { id: 'am_michael', label: 'Michael (calm)' },
] as const;

export type KokoroVoiceId = (typeof KOKORO_VOICES)[number]['id'];

export const isKokoroVoice = (id: string): id is KokoroVoiceId =>
  KOKORO_VOICES.some((v) => v.id === id);
