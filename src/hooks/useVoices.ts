import { useEffect, useState } from 'react';
import { rankVoices } from '../utils/voices';

/** English voices this browser offers, most natural first. They load a moment after the page. */
export function useVoices(): SpeechSynthesisVoice[] {
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>(() =>
    'speechSynthesis' in window ? rankVoices(window.speechSynthesis.getVoices()) : [],
  );
  useEffect(() => {
    if (!('speechSynthesis' in window)) return;
    const refresh = () => setVoices(rankVoices(window.speechSynthesis.getVoices()));
    window.speechSynthesis.addEventListener('voiceschanged', refresh);
    return () => window.speechSynthesis.removeEventListener('voiceschanged', refresh);
  }, []);
  return voices;
}
