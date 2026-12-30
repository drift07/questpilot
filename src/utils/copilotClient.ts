import type { ProviderConfig, WalkthroughRoadmap } from '../types/roadmap';
import { createSseParser } from './sse';
import type { ToolCall } from './toolCalls';

export interface CopilotTurnRequest {
  mode: 'interactive' | 'autonomous_watch';
  userMessage: string;
  imageBase64: string;
  currentVideoTimeSec: number;
  roadmap: WalkthroughRoadmap;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
}

export interface CopilotTurnResult {
  replyText: string;
  isNoAlert: boolean;
  toolCalls: ToolCall[];
  missing?: Array<'vision' | 'tools'>;
  model?: string;
  fallbackFrom?: string;
  fallbackReason?: 'busy' | 'limit';
}

export function providerHeaders(cfg: ProviderConfig): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'x-provider-id': cfg.providerId,
    'x-provider-base-url': cfg.baseUrl,
    'x-provider-model': cfg.model,
  };
  const key = cfg.apiKey.trim();
  if (key) headers['x-provider-api-key'] = key;
  return headers;
}

async function readFailure(resp: Response): Promise<string> {
  const data = (await resp.json().catch(() => null)) as { error?: string } | null;
  return data?.error || 'The local QuestPilot API is not responding. Is `npm run dev` running?';
}

/** Runs one streamed turn, reporting text as it arrives and resolving with the full result. */
export async function streamCopilotTurn(
  cfg: ProviderConfig,
  request: CopilotTurnRequest,
  handlers: { onDelta: (text: string) => void; onReset: () => void },
  signal: AbortSignal,
): Promise<CopilotTurnResult> {
  const resp = await fetch('/api/copilot-turn', {
    method: 'POST',
    headers: providerHeaders(cfg),
    body: JSON.stringify({ ...request, stream: true }),
    signal,
  });
  if (!resp.ok || !resp.body) throw new Error(await readFailure(resp));

  const parser = createSseParser();
  const decoder = new TextDecoder();
  const reader = resp.body.getReader();
  for (;;) {
    const { value, done } = await reader.read();
    const events = done ? parser.flush() : parser.push(decoder.decode(value, { stream: true }));
    for (const { event, data } of events) {
      const payload = JSON.parse(data) as Record<string, unknown>;
      if (event === 'delta') handlers.onDelta(String(payload.text ?? ''));
      else if (event === 'reset') handlers.onReset();
      else if (event === 'error') throw new Error(String(payload.error));
      else if (event === 'done') return payload as unknown as CopilotTurnResult;
    }
    if (done) throw new Error('The reply was cut off. Please try again.');
  }
}
