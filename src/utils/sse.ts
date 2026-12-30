export interface SseEvent {
  event: string;
  data: string;
}

/**
 * Incremental Server-Sent Events parser. Feed it decoded text in any chunking; it returns the
 * events completed so far. Comment lines (": keep-alive") are ignored.
 */
export function createSseParser() {
  let buffer = '';
  let event = '';
  let data: string[] = [];

  const takeEvent = (out: SseEvent[]) => {
    if (data.length > 0) out.push({ event: event || 'message', data: data.join('\n') });
    event = '';
    data = [];
  };

  const readLine = (line: string, out: SseEvent[]) => {
    if (line === '') {
      takeEvent(out);
      return;
    }
    if (line.startsWith(':')) return;
    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    const value = colon === -1 ? '' : line.slice(colon + 1).replace(/^ /, '');
    if (field === 'data') data.push(value);
    else if (field === 'event') event = value;
  };

  return {
    push(chunk: string): SseEvent[] {
      buffer += chunk;
      const out: SseEvent[] = [];
      let newline = buffer.indexOf('\n');
      while (newline !== -1) {
        readLine(buffer.slice(0, newline).replace(/\r$/, ''), out);
        buffer = buffer.slice(newline + 1);
        newline = buffer.indexOf('\n');
      }
      return out;
    },
    /** Some servers end the stream without the final blank line. */
    flush(): SseEvent[] {
      const out: SseEvent[] = [];
      if (buffer) readLine(buffer.replace(/\r$/, ''), out);
      buffer = '';
      takeEvent(out);
      return out;
    },
  };
}
