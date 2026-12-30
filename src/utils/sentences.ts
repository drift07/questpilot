const ABBREVIATION = /(?:^|[\s(])(?:mr|mrs|ms|dr|st|vs|etc|e\.g|i\.e|no|lv|lvl|approx)\.$/i;
const LIST_MARKER = /(?:^|\n)\s*\d{1,2}\.$/;

function findSentenceEnd(text: string): number {
  // Punctuation only ends a sentence once whitespace follows, so "3.5" and "v1.2" stay whole.
  const boundary = /([.!?…]+["')\]*_]*)(?=\s)|[。！？]|\n+/g;
  let match = boundary.exec(text);
  while (match) {
    const end = match.index + match[0].length;
    const candidate = text.slice(0, end);
    const endsAtNewline = match[0].startsWith('\n');
    const isFalseStop =
      !endsAtNewline && (ABBREVIATION.test(candidate) || LIST_MARKER.test(candidate));
    if (candidate.trim() && !isFalseStop) return end;
    match = boundary.exec(text);
  }
  return -1;
}

/** Turns streamed text into whole sentences, each released as soon as it is complete. */
export function createSentenceChunker() {
  let buffer = '';
  return {
    push(chunk: string): string[] {
      buffer += chunk;
      const sentences: string[] = [];
      let end = findSentenceEnd(buffer);
      while (end !== -1) {
        sentences.push(buffer.slice(0, end).trim());
        buffer = buffer.slice(end);
        end = findSentenceEnd(buffer);
      }
      return sentences;
    },
    flush(): string[] {
      const rest = buffer.trim();
      buffer = '';
      return rest ? [rest] : [];
    },
    reset() {
      buffer = '';
    },
  };
}

const MIN_PHRASE = 25;
const MAX_PHRASE = 60;

/** Breaks long text at its natural pauses. Short sentences stay whole. */
export function splitIntoPhrases(sentence: string): string[] {
  if (sentence.length <= MAX_PHRASE) return [sentence];
  const phrases: string[] = [];
  let current = '';
  for (const part of sentence.split(/(?<=[,;:.!?])\s+|\s+(?=(?:and|but|so|then|before|because)\s)/i)) {
    const isSentence = /[.!?]$/.test(current) && current.length >= MIN_PHRASE / 2;
    if (isSentence || current.length >= MIN_PHRASE) {
      phrases.push(current);
      current = part;
    } else {
      current = current ? `${current} ${part}` : part;
    }
  }
  // A leftover word or two would sound clipped on its own.
  if (phrases.length > 0 && current.length < MIN_PHRASE / 2) {
    current = `${phrases.pop()} ${current}`;
  }
  return [...phrases, current];
}

/** Removes markdown and control tokens a speech engine would read aloud. */
export function toSpeakable(text: string): string {
  return text
    .replace(/\bNO_ALERT\b/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^\s*(?:[-*•]|\d{1,2}\.|#{1,6})\s+/gm, '')
    .replace(/[*`#]+|(?<!\w)_+|_+(?!\w)/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}
