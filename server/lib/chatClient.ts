import type { ProviderId } from '../../src/types/roadmap.ts';
import { createReasoningFilter } from '../../src/utils/reasoningFilter.ts';
import { createSseParser } from '../../src/utils/sse.ts';
import {
  createToolCallAccumulator,
  parseTextToolCall,
  type ToolCall,
  type ToolCallDelta,
} from '../../src/utils/toolCalls.ts';

/** Request features a provider or model may reject. Each can be left out and the call retried. */
export type Feature =
  | 'thinking'
  | 'temperature'
  | 'tools'
  | 'vision'
  | 'json'
  | 'maxTokens'
  | 'streamOptions'
  | 'stream';

export interface ToolSpec {
  type: 'function';
  function: { name: string; description: string; parameters: Record<string, unknown> };
}

type ContentPart = { type: string; text?: string; image_url?: { url: string } };

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string | ContentPart[];
}

export interface ChatRequest {
  providerId: ProviderId;
  baseUrl: string;
  apiKey: string;
  model: string;
  messages: ChatMessage[];
  tools?: ToolSpec[];
  maxTokens: number;
  temperature: number;
  jsonMode?: boolean;
  /** Fail instead of quietly dropping the image when the model cannot see. */
  requireVision?: boolean;
  /** Longest silence allowed, not the total duration. */
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Setting this switches the upstream request to streaming. */
  onText?: (text: string) => void;
  /** Text already passed to onText turned out to be reasoning. */
  onReset?: () => void;
}

export interface ChatResult {
  text: string;
  toolCalls: ToolCall[];
  usage?: unknown;
  /** Capabilities the model turned out not to have. */
  missing: Array<'vision' | 'tools'>;
}

export class ProviderError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'ProviderError';
    this.status = status;
  }
}

export class NoVisionError extends ProviderError {
  constructor(model: string) {
    super(422, `${model} cannot read images. Pick a vision model in Settings.`);
    this.name = 'NoVisionError';
  }
}

interface ModelProfile {
  rejected: Set<Feature>;
  /** Spends output tokens on reasoning, so it needs a larger budget to reach the answer. */
  reasons: boolean;
  /** Streams `</think>` without the opening tag. */
  startsInThink: boolean;
}

const REASONING_TOKEN_RESERVE = 4096;
const MAX_ATTEMPTS = 7;
/** Kept low because every retry uses up the player's free daily requests. */
const MAX_CUT_OFF_RETRIES = 2;

// Remembering what a model rejects avoids paying for a failed request on every turn.
const profiles = new Map<string, ModelProfile>();

const profileKey = (baseUrl: string, model: string) => `${baseUrl}|${model}`;

function getProfile(baseUrl: string, model: string): ModelProfile {
  const key = profileKey(baseUrl, model);
  let profile = profiles.get(key);
  if (!profile) {
    profile = { rejected: new Set(), reasons: false, startsInThink: false };
    profiles.set(key, profile);
  }
  return profile;
}

export function forgetModelProfile(baseUrl: string, model: string): void {
  profiles.delete(profileKey(baseUrl, model));
}

export function isKnownBlind(baseUrl: string, model: string): boolean {
  return profiles.get(profileKey(baseUrl, model))?.rejected.has('vision') ?? false;
}

/** Each vendor's own switch for skipping, or at least shortening, the reasoning phase. */
export function reasoningParams(providerId: ProviderId, model: string): Record<string, unknown> {
  const id = model.toLowerCase();
  switch (providerId) {
    case 'qwen':
      return { enable_thinking: false };
    case 'kimi':
      // K3 always reasons and defaults to maximum effort; K2.5 and K2.6 can switch it off.
      if (id.startsWith('kimi-k3')) return { reasoning_effort: 'low' };
      if (/^kimi-k2\.[56]/.test(id)) return { thinking: { type: 'disabled' } };
      return {};
    case 'nemotron':
      return { chat_template_kwargs: { enable_thinking: false } };
    case 'openrouter':
      return { reasoning: { enabled: false } };
    case 'ollama':
      return { reasoning_effort: 'none' };
    case 'gemini':
      // Thinking can't be turned off, and only these models accept the near-off level.
      return { reasoning_effort: /flash-lite|helium/.test(id) ? 'minimal' : 'low' };
    default:
      return {};
  }
}

const UNSUPPORTED =
  /not (?:currently )?support|unsupported|n['o]t support|no endpoints found|not (?:available|allowed|enabled|permitted)|cannot|can't|unable|invalid|unknown|unrecognized|unexpected|requires?|must be|only|expected|missing|does not|extra inputs/i;

// Stricter than the rest: a complaint about one bad image must not mark the model as blind.
const BLIND =
  /(?:not (?:currently )?support|unsupported|n['o]t support|no endpoints found|only supports? text|unknown variant|expected (?:a )?(?:string|text)|must be a string|not a (?:vision|multi-?modal)|missing data required|mmproj)/i;

const FEATURE_PATTERNS: Array<[Feature, RegExp]> = [
  ['thinking', /enable_thinking|chat_template|reasoning|thinking/i],
  ['temperature', /temperature/i],
  ['json', /response_format|json_object|json_schema|json mode/i],
  ['maxTokens', /max_tokens|max_completion_tokens/i],
  ['streamOptions', /stream_options|include_usage/i],
  ['tools', /\btools?\b|tool_choice|function[ _-]?call/i],
  ['vision', /image|vision|multi-?modal|mmproj/i],
  ['stream', /\bstream(?:ing)?\b/i],
];

/** Works out which optional feature a provider's error is complaining about, if any. */
export function classifyRejection(
  status: number,
  message: string,
  active: ReadonlySet<Feature>,
): Feature | null {
  if (![400, 404, 415, 422, 500, 501].includes(status)) return null;
  if (UNSUPPORTED.test(message)) {
    for (const [feature, pattern] of FEATURE_PATTERNS) {
      if (feature === 'vision' && !BLIND.test(message)) continue;
      if (active.has(feature) && pattern.test(message)) return feature;
    }
  }
  // An unexplained rejection: first suspect the extras the user never asked for.
  if (status === 400 || status === 422) {
    if (active.has('thinking')) return 'thinking';
    if (active.has('streamOptions')) return 'streamOptions';
  }
  return null;
}

/** Providers disagree on error shape: object, bare string, or an array around either. */
export function readErrorMessage(body: string): string {
  try {
    let data: unknown = JSON.parse(body);
    if (Array.isArray(data)) data = data[0];
    const root = (data || {}) as Record<string, unknown>;
    const error = root.error ?? root;
    if (typeof error === 'string') return error;
    const e = error as Record<string, unknown>;
    const detail = e.message ?? root.message ?? root.detail;
    const upstream = (e.metadata as Record<string, unknown> | undefined)?.raw;
    const text = typeof detail === 'string' ? detail : body.slice(0, 260);
    return typeof upstream === 'string' ? `${text} (${upstream.slice(0, 200)})` : text;
  } catch {
    return body.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 220);
  }
}

function describeToolsAsText(tools: ToolSpec[]): string {
  const list = tools.map(
    ({ function: f }) =>
      `- ${f.name}: ${f.description} Arguments: ${JSON.stringify(f.parameters.properties)}`,
  );
  return [
    '',
    'ACTIONS: To act on the HUD, add one line per action at the very end of your reply, exactly like',
    '<tool_call>{"name": "mark_objective_status", "arguments": {"milestone_id": "m-01", "status": "completed"}}</tool_call>',
    'Available actions:',
    ...list,
  ].join('\n');
}

function adaptMessages(req: ChatRequest, active: ReadonlySet<Feature>): ChatMessage[] {
  const toolText = req.tools?.length && !active.has('tools') ? describeToolsAsText(req.tools) : '';
  return req.messages.map((m) => {
    if (m.role === 'system' && toolText && typeof m.content === 'string') {
      return { ...m, content: m.content + toolText };
    }
    if (Array.isArray(m.content) && !active.has('vision')) {
      const text = m.content.flatMap((p) => (p.type === 'text' && p.text ? [p.text] : []));
      return {
        ...m,
        content: `${text.join('\n')}\n(No screenshot is available. Answer from the roadmap and do not describe the screen.)`,
      };
    }
    return m;
  });
}

interface CompletionChunk {
  choices?: Array<{
    delta?: ChunkMessage;
    message?: ChunkMessage;
    finish_reason?: string | null;
  }>;
  usage?: unknown;
  error?: unknown;
}

interface ChunkMessage {
  content?: string | Array<{ text?: string }> | null;
  reasoning_content?: string | null;
  reasoning?: string | null;
  tool_calls?: ToolCallDelta[] | null;
}

function contentToText(content: ChunkMessage['content']): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((part) => part?.text ?? '').join('');
  return '';
}

interface AttemptOutcome {
  text: string;
  toolCalls: ToolCall[];
  usage?: unknown;
  ranOutOfTokens: boolean;
  isCutOff: boolean;
}

async function attempt(
  req: ChatRequest,
  profile: ModelProfile,
  active: ReadonlySet<Feature>,
): Promise<AttemptOutcome> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (req.apiKey) headers.Authorization = `Bearer ${req.apiKey}`;
  if (req.providerId === 'openrouter') {
    headers['HTTP-Referer'] = 'http://localhost:5173';
    headers['X-Title'] = 'QuestPilot Local Companion';
  }

  const body: Record<string, unknown> = {
    model: req.model,
    messages: adaptMessages(req, active),
    ...(active.has('thinking') ? reasoningParams(req.providerId, req.model) : {}),
  };
  if (active.has('temperature')) body.temperature = req.temperature;
  if (active.has('maxTokens')) {
    body.max_tokens = req.maxTokens + (profile.reasons ? REASONING_TOKEN_RESERVE : 0);
  }
  if (active.has('tools')) {
    body.tools = req.tools;
    body.tool_choice = 'auto';
  }
  if (active.has('json')) body.response_format = { type: 'json_object' };
  if (active.has('stream')) body.stream = true;
  if (active.has('streamOptions')) body.stream_options = { include_usage: true };

  const idle = new AbortController();
  const timeoutMs = req.timeoutMs ?? 60_000;
  let timer = setTimeout(() => idle.abort(), timeoutMs);
  const signal = req.signal ? AbortSignal.any([idle.signal, req.signal]) : idle.signal;

  try {
    const resp = await fetch(`${req.baseUrl}/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal,
    });
    if (!resp.ok) throw new ProviderError(resp.status, readErrorMessage(await resp.text()));

    const filter = createReasoningFilter({ startInThink: profile.startsInThink });
    const tools = createToolCallAccumulator();
    let text = '';
    let usage: unknown;
    let finishReason = '';
    let isCutOff = false;

    const emit = (piece: string) => {
      if (!piece) return;
      text += piece;
      req.onText?.(piece);
    };

    const consume = (chunk: CompletionChunk) => {
      if (chunk.error) {
        throw new ProviderError(502, readErrorMessage(JSON.stringify({ error: chunk.error })));
      }
      if (chunk.usage) usage = chunk.usage;
      const choice = chunk.choices?.[0];
      if (!choice) return;
      if (choice.finish_reason) finishReason = choice.finish_reason;
      const message = choice.delta || choice.message;
      if (!message) return;
      if (message.reasoning_content || message.reasoning) profile.reasons = true;
      if (message.tool_calls) tools.add(message.tool_calls);
      const out = filter.push(contentToText(message.content));
      if (out.reset) {
        text = '';
        req.onReset?.();
      }
      emit(out.text);
    };

    if (resp.body && resp.headers.get('content-type')?.includes('text/event-stream')) {
      const parser = createSseParser();
      const decoder = new TextDecoder();
      let sawEnd = false;
      const consumeEvents = (events: ReturnType<typeof parser.push>) => {
        for (const e of events) {
          if (e.data.trim() === '[DONE]') sawEnd = true;
          else consume(JSON.parse(e.data) as CompletionChunk);
        }
      };
      for await (const bytes of resp.body) {
        clearTimeout(timer);
        timer = setTimeout(() => idle.abort(), timeoutMs);
        consumeEvents(parser.push(decoder.decode(bytes, { stream: true })));
      }
      consumeEvents(parser.flush());
      // Busy providers can drop a stream halfway without reporting any error.
      isCutOff = !sawEnd && !finishReason;
    } else {
      const raw = await resp.text();
      let parsed: CompletionChunk;
      try {
        parsed = JSON.parse(raw) as CompletionChunk;
      } catch {
        throw new ProviderError(
          502,
          `Unexpected reply from ${req.baseUrl}. Check the Base URL. ${readErrorMessage(raw)}`,
        );
      }
      consume(parsed);
    }

    emit(filter.flush());
    if (filter.sawThink) profile.reasons = true;
    if (filter.sawOrphanClose) profile.startsInThink = true;
    else if (profile.startsInThink && !filter.sawThink) profile.startsInThink = false;

    const textCalls = filter.toolBlocks.flatMap(
      (block, i) => parseTextToolCall(block, `text-call-${i}`) ?? [],
    );
    return {
      text: text.trim(),
      toolCalls: [...tools.finish(), ...textCalls],
      usage,
      ranOutOfTokens: finishReason === 'length',
      isCutOff,
    };
  } catch (err) {
    if (err instanceof ProviderError || req.signal?.aborted) throw err;
    if (idle.signal.aborted) {
      throw new ProviderError(504, `${req.model} did not respond within ${timeoutMs / 1000}s.`);
    }
    if (err instanceof TypeError) {
      const isLocal = /\/\/(?:127\.0\.0\.1|localhost|\[::1\])/.test(req.baseUrl);
      throw new ProviderError(
        502,
        `Cannot reach ${req.baseUrl}. ${isLocal ? 'Is Ollama or LM Studio running?' : 'Check your connection and the Base URL.'}`,
      );
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function requestedFeatures(req: ChatRequest): Set<Feature> {
  const features = new Set<Feature>(['maxTokens']);
  // Current Kimi models accept only their own fixed temperature.
  if (req.providerId !== 'kimi') features.add('temperature');
  if (Object.keys(reasoningParams(req.providerId, req.model)).length > 0) features.add('thinking');
  if (req.tools?.length) features.add('tools');
  if (req.jsonMode) features.add('json');
  if (req.messages.some((m) => Array.isArray(m.content))) features.add('vision');
  if (req.onText) features.add('stream').add('streamOptions');
  return features;
}

function explainStatus(err: ProviderError, req: ChatRequest): ProviderError {
  if (err.status === 401 || err.status === 403) {
    return new ProviderError(err.status, `The API key was rejected: ${err.message}`);
  }
  if (err.status === 429) {
    return new ProviderError(429, `Rate limit or quota reached for ${req.model}: ${err.message}`);
  }
  return err;
}

/** Calls any OpenAI-compatible endpoint, dropping whatever features this model turns out to lack. */
export async function runChat(req: ChatRequest): Promise<ChatResult> {
  const profile = getProfile(req.baseUrl, req.model);
  if (req.providerId === 'kimi' && /^kimi-k(?:3|2\.7)/i.test(req.model)) profile.reasons = true;

  const requested = requestedFeatures(req);
  const dropped = new Set<Feature>();
  let emitted = false;
  let cutOffs = 0;
  const tracked: ChatRequest = {
    ...req,
    onText: req.onText && ((text) => {
      emitted = true;
      req.onText?.(text);
    }),
  };

  for (let tries = 1; ; tries++) {
    const active = new Set(
      [...requested].filter((f) => !profile.rejected.has(f) && !dropped.has(f)),
    );
    if (!active.has('stream')) active.delete('streamOptions');
    if (req.requireVision && requested.has('vision') && !active.has('vision')) {
      for (const f of dropped) profile.rejected.add(f);
      throw new NoVisionError(req.model);
    }

    try {
      const hadReserve = profile.reasons;
      const outcome = await attempt(tracked, profile, active);
      // Only a request that then succeeds proves that the dropped feature was the problem.
      for (const f of dropped) profile.rejected.add(f);

      const isEmpty = !outcome.text && outcome.toolCalls.length === 0;
      // Half a spoken answer is still useful, but half a JSON document is not.
      if (outcome.isCutOff && (isEmpty || req.jsonMode)) {
        if (cutOffs++ < MAX_CUT_OFF_RETRIES) continue;
        throw new ProviderError(502, `${req.model} kept cutting its reply short. Please try again.`);
      }
      if (isEmpty && outcome.ranOutOfTokens && !hadReserve && tries < MAX_ATTEMPTS) {
        profile.reasons = true;
        continue;
      }
      return {
        text: outcome.text,
        toolCalls: outcome.toolCalls,
        usage: outcome.usage,
        missing: (['vision', 'tools'] as const).filter(
          (f) => requested.has(f) && !active.has(f),
        ),
      };
    } catch (err) {
      if (!(err instanceof ProviderError)) throw err;
      const culprit = classifyRejection(err.status, err.message, active);
      if (!culprit || emitted || tries >= MAX_ATTEMPTS) throw explainStatus(err, req);
      dropped.add(culprit);
    }
  }
}
