/**
 * Separates what a model means to say from what it wraps in tags:
 * - `<think>...</think>` reasoning (Qwen, Kimi, Nemotron) is discarded.
 * - `<tool_call>...</tool_call>` blocks written as text are collected, never spoken.
 */
type Mode = 'text' | 'think' | 'tool';

const OPEN_TAGS: Record<string, Mode> = {
  '<think>': 'think',
  '<thinking>': 'think',
  '<tool_call>': 'tool',
};
const THINK_CLOSE = ['</think>', '</thinking>'];
const TOOL_CLOSE = ['</tool_call>'];
const TEXT_TAGS = [...Object.keys(OPEN_TAGS), ...THINK_CLOSE];

function findFirst(haystack: string, tags: string[]): { index: number; tag: string } | null {
  const lower = haystack.toLowerCase();
  let best: { index: number; tag: string } | null = null;
  for (const tag of tags) {
    const index = lower.indexOf(tag);
    if (index !== -1 && (!best || index < best.index)) best = { index, tag };
  }
  return best;
}

/** Length of the longest suffix that could still grow into one of `tags`. */
function partialTagLength(text: string, tags: string[]): number {
  const lower = text.toLowerCase();
  const longest = Math.max(...tags.map((t) => t.length)) - 1;
  for (let len = Math.min(longest, lower.length); len > 0; len--) {
    const suffix = lower.slice(-len);
    if (tags.some((t) => t.startsWith(suffix))) return len;
  }
  return 0;
}

export interface FilterOutput {
  text: string;
  /** Everything emitted earlier was reasoning after all: discard it. */
  reset: boolean;
}

export function createReasoningFilter(options: { startInThink?: boolean } = {}) {
  let mode: Mode = options.startInThink ? 'think' : 'text';
  let assumedThink = Boolean(options.startInThink);
  let buffer = '';
  let discarded = '';
  let sawThink = false;
  let sawOrphanClose = false;
  const toolBlocks: string[] = [];

  return {
    toolBlocks,
    get sawThink() {
      return sawThink;
    },
    /** The chat template opened `<think>` itself, so only the closing tag was streamed. */
    get sawOrphanClose() {
      return sawOrphanClose;
    },
    push(chunk: string): FilterOutput {
      buffer += chunk;
      let text = '';
      let reset = false;

      for (;;) {
        const tags = mode === 'text' ? TEXT_TAGS : mode === 'think' ? THINK_CLOSE : TOOL_CLOSE;
        const hit = findFirst(buffer, tags);

        if (!hit) {
          if (mode === 'text') {
            const keep = partialTagLength(buffer, tags);
            text += buffer.slice(0, buffer.length - keep);
            buffer = keep > 0 ? buffer.slice(-keep) : '';
          } else if (mode === 'think') {
            const keep = partialTagLength(buffer, tags);
            if (assumedThink) discarded += buffer.slice(0, buffer.length - keep);
            buffer = keep > 0 ? buffer.slice(-keep) : '';
          }
          return { text, reset };
        }

        const before = buffer.slice(0, hit.index);
        buffer = buffer.slice(hit.index + hit.tag.length);

        if (mode === 'text') {
          if (hit.tag in OPEN_TAGS) {
            text += before;
            mode = OPEN_TAGS[hit.tag];
            if (mode === 'think') sawThink = true;
          } else {
            text = '';
            reset = true;
            sawThink = true;
            sawOrphanClose = true;
          }
        } else if (mode === 'think') {
          sawThink = true;
          assumedThink = false;
          discarded = '';
          mode = 'text';
        } else {
          toolBlocks.push(before.trim());
          mode = 'text';
        }
      }
    },
    flush(): string {
      const rest = buffer;
      buffer = '';
      if (mode === 'text') return rest;
      if (mode === 'tool') {
        toolBlocks.push(rest.trim());
        return '';
      }
      // We only guessed that the reply opened with reasoning; no closing tag means it did not.
      return assumedThink ? discarded + rest : '';
    },
  };
}

export function stripReasoning(raw: string): string {
  const filter = createReasoningFilter();
  const { text } = filter.push(raw);
  return (text + filter.flush()).trim();
}
