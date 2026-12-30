export interface VoiceInfo {
  name: string;
  lang: string;
  localService: boolean;
}

/** Soft, conversational neural voices first (Edge), then Google's smoother ones (Chrome). */
// Edge lists "Multilingual" variants too, but they fail to speak.
const BROKEN = /Multilingual/i;
const PREFERRED = [
  /\bAva\b.*Natural/i,
  /\bEmma\b.*Natural/i,
  /\bJenny\b.*Natural/i,
  /\bSonia\b.*Natural/i,
  /\bAria\b.*Natural/i,
  /Natural/i,
  /^Google US English/i,
  /^Google UK English Female/i,
  /^Google/i,
  /\bSamantha\b/i,
  /\bZira\b/i,
];

const rank = (voice: VoiceInfo) => {
  if (BROKEN.test(voice.name)) return PREFERRED.length + 1;
  const index = PREFERRED.findIndex((pattern) => pattern.test(voice.name));
  return index === -1 ? PREFERRED.length : index;
};

export const isNaturalVoice = (voice: VoiceInfo) => /natural/i.test(voice.name);

/** English voices, most natural first. */
export function rankVoices<T extends VoiceInfo>(voices: readonly T[]): T[] {
  return voices.filter((v) => /^en\b/i.test(v.lang)).sort((a, b) => rank(a) - rank(b));
}

/** The player's choice if this browser has it, otherwise the most natural voice available. */
export function pickVoice<T extends VoiceInfo>(
  voices: readonly T[],
  chosenName: string,
  localOnly = false,
): T | null {
  const usable = localOnly ? voices.filter((v) => v.localService) : voices;
  return usable.find((v) => v.name === chosenName) || rankVoices(usable)[0] || null;
}

/** "Microsoft Ava Online (Natural) - English (United States)" -> "Ava (United States), natural" */
export function describeVoice(voice: VoiceInfo): string {
  const match = voice.name.match(/^Microsoft (.+?)(?: Online)?(?: \(Natural\))? - English \((.+)\)$/);
  if (!match) return voice.name;
  return `${match[1]} (${match[2]})${isNaturalVoice(voice) ? ', natural' : ''}`;
}
