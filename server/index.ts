import path from 'node:path';
import cors from 'cors';
import dotenv from 'dotenv';
import express, { type NextFunction, type Request, type Response } from 'express';
import { ELEVENLABS_KEY_ENV } from '../src/data/elevenLabs.ts';
import { DEFAULT_PROVIDER_ID, PROVIDER_ORDER, PROVIDER_PRESETS } from '../src/data/providers.ts';
import type { ProviderId } from '../src/types/roadmap.ts';
import { extractYouTubeId } from '../src/utils/youtubeId.ts';
import {
  forgetModelProfile,
  isKnownBlind,
  NoVisionError,
  ProviderError,
  type ChatMessage,
  type ToolSpec,
} from './lib/chatClient.ts';
import { formatTimecode } from '../src/utils/timecode.ts';
import type { ToolCall } from '../src/utils/toolCalls.ts';
import { forgetCooldown, runChatWithFallback } from './lib/fallback.ts';
import { listVoices, synthesizeSpeech } from './lib/elevenLabs.ts';
import { isSafeKeyValue, saveEnvKey } from './lib/envFile.ts';
import { extractJsonObject, normalizeMilestones } from './lib/jsonRoadmap.ts';
import { detectLocalModels } from './lib/localModels.ts';
import { fetchYouTubeLightweightContext, type YouTubeContext } from './lib/youtube.ts';

const ENV_PATH =
  process.env.QUESTPILOT_ENV_PATH || path.resolve(import.meta.dirname, '..', '.env');
dotenv.config({ path: ENV_PATH, quiet: true });

const app = express();
const HOST = '127.0.0.1';
const PORT = Number(process.env.API_PORT || 3001);
const ALLOWED_ORIGINS = ['http://localhost:5173', 'http://127.0.0.1:5173'];
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1']);

// CORS only hides responses from other sites; it does not stop their requests from running.
// The Host check also defeats DNS rebinding, where a hostile domain resolves to 127.0.0.1.
app.use((req: Request, res: Response, next: NextFunction) => {
  const host = (req.headers.host || '').replace(/:\d+$/, '');
  const origin = req.headers.origin;
  if (!LOOPBACK_HOSTS.has(host) || (origin && !ALLOWED_ORIGINS.includes(origin))) {
    res.status(403).json({ error: 'QuestPilot only accepts requests from its own local page.' });
    return;
  }
  next();
});
app.use(cors({ origin: ALLOWED_ORIGINS }));
app.use(express.json({ limit: '25mb' }));

const CO_PILOT_TOOLS: ToolSpec[] = [
  {
    type: 'function',
    function: {
      name: 'mark_objective_status',
      description:
        'Updates a 100% completion milestone on the player HUD checklist when you see them complete it on screen or when they confirm verbally.',
      parameters: {
        type: 'object',
        properties: {
          milestone_id: {
            type: 'string',
            description: 'Milestone ID from the walkthrough roadmap (e.g. "m-02").',
          },
          status: {
            type: 'string',
            enum: ['pending', 'in_progress', 'completed', 'missed'],
          },
          note: { type: 'string' },
        },
        required: ['milestone_id', 'status'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'seek_walkthrough_video',
      description:
        'Jumps the background playthrough video player to a specific timestamp in seconds so the player can see a secret entrance, puzzle, or collectible.',
      parameters: {
        type: 'object',
        properties: {
          timestamp_sec: { type: 'integer' },
          auto_play: { type: 'boolean' },
          reason: { type: 'string' },
        },
        required: ['timestamp_sec'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'control_walkthrough_playback',
      description: 'Pauses or plays the background playthrough video.',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['pause', 'play'] },
        },
        required: ['action'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'trigger_hud_alert',
      description:
        'Shows a high-visibility tactical alert card on the player HUD when approaching a missable 100% objective, hidden collectible, or point of no return.',
      parameters: {
        type: 'object',
        properties: {
          milestone_id: { type: 'string' },
          urgency: { type: 'string', enum: ['info', 'tactical', 'critical_missable'] },
          title: { type: 'string' },
          message: { type: 'string' },
          timestamp_sec: { type: 'integer' },
        },
        required: ['urgency', 'title', 'message'],
      },
    },
  },
];

/** Only the default model has a backup; a model the player picked is always respected. */
function fallbackPlan(cfg: ReturnType<typeof resolveProviderConfig>, patienceMs: number) {
  const isDefault = cfg.model === cfg.preset.defaultVisionModel;
  return { model: isDefault ? cfg.preset.fallbackModel : undefined, patienceMs };
}

function resolveProviderConfig(req: Request, bodyOverride?: Record<string, unknown>) {
  const rawId = String(bodyOverride?.providerId || req.header('x-provider-id') || DEFAULT_PROVIDER_ID);
  const providerId: ProviderId =
    rawId in PROVIDER_PRESETS ? (rawId as ProviderId) : DEFAULT_PROVIDER_ID;
  const preset = PROVIDER_PRESETS[providerId];

  const baseUrlRaw = String(
    bodyOverride?.baseUrl || req.header('x-provider-base-url') || preset.baseUrl,
  ).trim();
  const baseUrl = baseUrlRaw.replace(/\/+$/, '');

  const model = String(
    bodyOverride?.model || req.header('x-provider-model') || preset.defaultVisionModel,
  ).trim();

  let apiKey = String(req.header('x-provider-api-key') || '').trim();
  if (!apiKey) {
    for (const envName of preset.keyEnvVars) {
      const val = (process.env[envName] || '').trim();
      if (val) {
        apiKey = val;
        break;
      }
    }
  }

  return { providerId, preset, baseUrl, model, apiKey };
}

function sendError(res: Response, err: unknown, fallback: string) {
  const status = err instanceof ProviderError ? err.status : 500;
  if (!(err instanceof ProviderError)) console.error(`[${fallback}]`, err);
  res
    .status(status >= 400 && status < 600 ? status : 502)
    .json({ ok: false, error: err instanceof Error ? err.message : fallback });
}

/** Aborts the upstream model call as soon as the browser hangs up, for example on barge-in. */
function abortOnDisconnect(res: Response): AbortSignal {
  const controller = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) controller.abort();
  });
  return controller.signal;
}

app.get('/api/status', (_req: Request, res: Response) => {
  const envKeysPresent: Record<ProviderId, boolean> = {
    qwen: false,
    kimi: false,
    nemotron: false,
    ollama: true,
    openrouter: false,
    custom: true,
    gemini: false,
  };

  for (const id of PROVIDER_ORDER) {
    const preset = PROVIDER_PRESETS[id];
    if (!preset.requiresApiKey) {
      envKeysPresent[id] = true;
    } else {
      envKeysPresent[id] = preset.keyEnvVars.some((k) => Boolean((process.env[k] || '').trim()));
    }
  }

  res.json({
    ok: true,
    mode: 'local-eco-tier',
    envKeysPresent,
    elevenLabsReady: Boolean((process.env[ELEVENLABS_KEY_ENV] || '').trim()),
    providers: PROVIDER_ORDER.map((id) => PROVIDER_PRESETS[id]),
  });
});

// Looks for Ollama and LM Studio on this PC only; the addresses are fixed.
app.get('/api/ollama-models', async (_req: Request, res: Response) => {
  res.json(await detectLocalModels());
});

// Saves a key to .env so it survives restarts. Only runs when the user presses the button.
app.post('/api/save-env-key', async (req: Request, res: Response) => {
  const body = (req.body || {}) as Record<string, unknown>;
  const providerId = String(body.providerId || '');
  const apiKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : '';

  if (providerId !== 'elevenlabs' && !Object.hasOwn(PROVIDER_PRESETS, providerId)) {
    res.status(400).json({ ok: false, error: 'Unknown provider.' });
    return;
  }
  if (!isSafeKeyValue(apiKey)) {
    res.status(400).json({
      ok: false,
      error: 'That does not look like an API key. Check for spaces or missing characters.',
    });
    return;
  }

  const envVar =
    providerId === 'elevenlabs'
      ? ELEVENLABS_KEY_ENV
      : PROVIDER_PRESETS[providerId as ProviderId].keyEnvVars[0];
  try {
    await saveEnvKey(ENV_PATH, envVar, apiKey);
    process.env[envVar] = apiKey;
    res.json({ ok: true, envVar });
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException).code || 'unknown error';
    res.status(500).json({ ok: false, error: `Could not write .env (${code}).` });
  }
});

function requireElevenLabsKey(): string {
  const apiKey = (process.env[ELEVENLABS_KEY_ENV] || '').trim();
  if (!apiKey) throw new ProviderError(401, 'Add your ElevenLabs API key in Settings first.');
  return apiKey;
}

app.get('/api/elevenlabs-voices', async (_req: Request, res: Response) => {
  try {
    res.json({ voices: await listVoices(requireElevenLabsKey()) });
  } catch (err: unknown) {
    sendError(res, err, 'Could not load ElevenLabs voices.');
  }
});

// Turns one sentence into MP3 audio. The key stays on this side of the proxy.
app.post('/api/speak', async (req: Request, res: Response) => {
  const body = (req.body || {}) as Record<string, unknown>;
  const text = typeof body.text === 'string' ? body.text.trim() : '';
  if (!text) {
    res.status(400).json({ error: 'Nothing to say.' });
    return;
  }
  try {
    const speech = await synthesizeSpeech({
      apiKey: requireElevenLabsKey(),
      text,
      voiceId: String(body.voiceId || ''),
      modelId: String(body.modelId || ''),
      previousText: String(body.previousText || ''),
      signal: abortOnDisconnect(res),
    });
    const audio = Buffer.from(await speech.arrayBuffer());
    res.type('audio/mpeg').send(audio);
  } catch (err: unknown) {
    if (res.destroyed) return;
    sendError(res, err instanceof ProviderError ? err : new ProviderError(502, 'ElevenLabs could not be reached.'), 'Speech failed.');
  }
});

app.post('/api/verify-provider', async (req: Request, res: Response) => {
  try {
    const cfg = resolveProviderConfig(req, req.body as Record<string, unknown>);
    if (cfg.preset.requiresApiKey && !cfg.apiKey) {
      res.status(401).json({
        ok: false,
        error: `Missing API key for ${cfg.preset.name}. Paste your key in Settings or set ${cfg.preset.keyEnvVars.join(' / ')} in .env.`,
      });
      return;
    }

    // Testing the connection is also how to re-check a model whose abilities have changed.
    forgetModelProfile(cfg.baseUrl, cfg.model);
    forgetCooldown(cfg.baseUrl, cfg.model);
    const result = await runChatWithFallback({
      ...cfg,
      messages: [{ role: 'user', content: 'Reply with OK.' }],
      maxTokens: 16,
      temperature: 0,
      // A local model may still have to load from disk.
      timeoutMs: cfg.preset.requiresApiKey ? 30_000 : 120_000,
      signal: abortOnDisconnect(res),
    }, fallbackPlan(cfg, 10_000));
    res.json({
      ok: true,
      providerId: cfg.providerId,
      model: result.model,
      fallbackFrom: result.fallbackFrom,
      fallbackReason: result.fallbackReason,
      reply: result.text || 'OK',
    });
  } catch (err: unknown) {
    sendError(res, err, 'Provider verification failed.');
  }
});

/** Finished objectives shrink to one line each, which keeps the prompt short on every turn. */
function compactRoadmap(raw: unknown): string {
  const roadmap = (raw || {}) as Record<string, unknown>;
  const milestones = Array.isArray(roadmap.milestones)
    ? (roadmap.milestones as Array<Record<string, unknown>>)
    : [];
  return JSON.stringify({
    game: roadmap.game_title,
    region: roadmap.region_or_chapter,
    tips: roadmap.completion_tips,
    milestones: milestones.map((m) =>
      m.status === 'completed'
        ? { id: m.id, title: m.title, status: m.status }
        : {
            id: m.id,
            timestamp_sec: m.timestamp_sec,
            title: m.title,
            category: m.category,
            is_missable: m.is_missable,
            warning: m.point_of_no_return_warning,
            location: m.location,
            visual_cues: m.visual_cues,
            action_steps: m.action_steps,
            status: m.status,
          },
    ),
  });
}

/** Models re-tick finished objectives when they still see them on screen; that is not news. */
function dropUnchangedStatuses(calls: ToolCall[], rawRoadmap: unknown): ToolCall[] {
  const { milestones } = (rawRoadmap || {}) as { milestones?: Array<Record<string, unknown>> };
  if (!Array.isArray(milestones)) return calls;
  return calls.filter((call) => {
    if (call.name !== 'mark_objective_status') return true;
    const milestone = milestones.find((m) => m.id === call.arguments.milestone_id);
    return !milestone || milestone.status !== call.arguments.status;
  });
}

const NO_ALERT = /^[\s"'`*[(]*NO_ALERT\b/i;

/**
 * One co-pilot turn: a spoken or typed question, or an automatic screen check.
 * With `stream: true` the reply is Server-Sent Events: `delta` (text), `reset` (drop the text so
 * far), then `done` (full result) or `error`. Otherwise it is one JSON object shaped like `done`.
 */
app.post('/api/copilot-turn', async (req: Request, res: Response) => {
  const body = (req.body || {}) as Record<string, unknown>;
  const cfg = resolveProviderConfig(req, body);

  if (cfg.preset.requiresApiKey && !cfg.apiKey) {
    res.status(401).json({
      error: `Missing API key for ${cfg.preset.name}. Open Provider Settings to enter your ${cfg.preset.shortName} API key (or switch to Local Ollama).`,
    });
    return;
  }

  const isWatch = body.mode === 'autonomous_watch';
  const wantsStream = body.stream === true;
  const userMessage = typeof body.userMessage === 'string' ? body.userMessage.trim() : '';
  const imageBase64 = typeof body.imageBase64 === 'string' ? body.imageBase64.trim() : '';
  const currentVideoTimeSec = Math.round(Number(body.currentVideoTimeSec || 0));
  const history = Array.isArray(body.history)
    ? (body.history as Array<{ role: string; content: string }>).slice(-6)
    : [];

  const systemPrompt = [
    'You are QuestPilot, a low-latency 100% completionist video game AI co-pilot.',
    'You cross-reference the player live gameplay screen against a timestamped playthrough roadmap running in the background.',
    '',
    'RULES:',
    '1. CONCISE TACTICAL VOICE: Your reply is read aloud. Use 1-3 short plain sentences with no markdown, so you never talk over gameplay unnecessarily.',
    '2. MISSABLE PROTECTION: If you see the player near an uncompleted `is_missable: true` milestone or point of no return, warn them immediately and call `trigger_hud_alert` with urgency="critical_missable".',
    '3. CHECKLIST & VIDEO SYNC: Call `mark_objective_status` when an objective is visually confirmed done or started. Call `seek_walkthrough_video` when the player asks to jump/rewind the background guide.',
    isWatch
      ? '4. SILENT WATCH PROTOCOL: This is an automated eco screen check. ONLY speak or call a tool if you spot an uncompleted missable nearby, a hidden secret/collectible visible on screen, or a milestone just completed. If nothing urgent is happening, reply with the exact token `NO_ALERT` and nothing else.'
      : '4. INTERACTIVE PROTOCOL: Always answer the player question in words first, using their current screen and the 100% roadmap. Tool calls are extras in the same reply and never replace the spoken answer, not even for a missable warning.',
    '',
    `ACTIVE 100% ROADMAP:\n${compactRoadmap(body.roadmap)}`,
    `CURRENT BACKGROUND VIDEO TIME: ${currentVideoTimeSec}s`,
  ].join('\n');

  const promptText = isWatch
    ? 'Inspect this current gameplay frame against my remaining 100% milestones. Reply `NO_ALERT` unless there is an actionable missable warning, secret/collectible right here, or completed milestone to check off.'
    : userMessage ||
      'Look at my current gameplay screen and tell me what I should do next for 100% completion.';

  const messages: ChatMessage[] = [
    { role: 'system', content: systemPrompt },
    ...history.map((h): ChatMessage => ({
      role: h.role === 'assistant' ? 'assistant' : 'user',
      content: String(h.content),
    })),
    {
      role: 'user',
      content: imageBase64
        ? [
            { type: 'text', text: promptText },
            { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${imageBase64}` } },
          ]
        : promptText,
    },
  ];

  const send = (event: string, data: unknown) => {
    if (!res.headersSent) {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        'X-Accel-Buffering': 'no',
      });
    }
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };
  const finish = (result: Record<string, unknown>) => {
    const payload = { model: cfg.model, ...result, providerId: cfg.providerId };
    if (wantsStream) {
      send('done', payload);
      res.end();
    } else {
      res.json(payload);
    }
  };
  const nothingToReport = { replyText: '', isNoAlert: true, toolCalls: [] };

  // An automatic check is pointless without sight, so do not spend a request on it.
  if (isWatch && imageBase64 && isKnownBlind(cfg.baseUrl, cfg.model)) {
    finish({ ...nothingToReport, missing: ['vision'] });
    return;
  }

  // Hold back the opening of an automatic check until it can no longer turn out to be NO_ALERT.
  let held = '';
  let isHolding = isWatch;
  const onText = (text: string) => {
    if (!isHolding) {
      send('delta', { text });
      return;
    }
    held += text;
    const opening = held.replace(/^[\s"'`*[(]+/, '').toUpperCase();
    if ('NO_ALERT'.startsWith(opening) || opening.startsWith('NO_ALERT')) return;
    isHolding = false;
    send('delta', { text: held });
  };
  const onReset = () => {
    held = '';
    isHolding = isWatch;
    if (res.headersSent) send('reset', {});
  };

  try {
    const result = await runChatWithFallback({
      ...cfg,
      messages,
      tools: CO_PILOT_TOOLS,
      maxTokens: isWatch ? 220 : 380,
      temperature: isWatch ? 0.2 : 0.4,
      requireVision: isWatch,
      timeoutMs: cfg.preset.requiresApiKey ? 60_000 : 180_000,
      signal: abortOnDisconnect(res),
      ...(wantsStream ? { onText, onReset } : {}),
    }, fallbackPlan(cfg, 10_000));

    const saysNoAlert = !result.text || NO_ALERT.test(result.text);
    const toolCalls = isWatch
      ? dropUnchangedStatuses(result.toolCalls, body.roadmap)
      : result.toolCalls;
    if (!isWatch && !result.text && result.toolCalls.length === 0) {
      throw new ProviderError(
        502,
        `${result.model} returned an empty reply. A faster, non-reasoning model may work better.`,
      );
    }
    finish({
      replyText: isWatch && saysNoAlert ? '' : result.text,
      isNoAlert: isWatch && saysNoAlert && toolCalls.length === 0,
      toolCalls,
      missing: result.missing,
      usage: result.usage,
      model: result.model,
      fallbackFrom: result.fallbackFrom,
      fallbackReason: result.fallbackReason,
    });
  } catch (err: unknown) {
    if (res.destroyed) return;
    if (err instanceof NoVisionError) {
      finish({ ...nothingToReport, missing: ['vision'] });
    } else if (res.headersSent) {
      send('error', { error: err instanceof Error ? err.message : 'Co-Pilot turn failed.' });
      res.end();
    } else {
      sendError(res, err, 'Co-Pilot turn failed.');
    }
  }
});

const ROADMAP_SCHEMA = [
  'Return ONLY a valid JSON object matching this exact structure (no markdown commentary outside JSON):',
  '{',
  '  "game_title": "string",',
  '  "region_or_chapter": "string",',
  '  "overview": "2-3 sentence 100% route summary",',
  '  "completion_tips": ["3-5 concise 100% completion tips"],',
  '  "milestones": [',
  '    {',
  '      "id": "m-01",',
  '      "timestamp_label": "07:32 (copy the time as written in the source, do not convert it)",',
  '      "title": "Concise quest/collectible/secret name",',
  '      "category": "main_quest | side_quest | collectible | missable | achievement | secret",',
  '      "is_missable": true,',
  '      "point_of_no_return_warning": "Optional warning if missable",',
  '      "location": "In-game landmark or area",',
  '      "visual_cues": "Distinctive landmarks/UI cues a vision AI can spot on screen",',
  '      "action_steps": "Clear 1-3 sentence instructions"',
  '    }',
  '  ]',
  '}',
].join('\n');

function describeYouTubeVideo(video: YouTubeContext): string {
  const facts = [
    `YouTube Video Title: ${video.title || 'Unknown'}`,
    `Channel: ${video.author || 'Unknown'}`,
    video.durationSec > 0 ? `Video Length: ${formatTimecode(video.durationSec)}` : '',
    `Video Description:\n${video.description || '(empty)'}`,
  ];
  if (video.timingSource === 'chapters') {
    facts.push('Take every timestamp from the chapter list in the description.');
  } else if (video.timingSource === 'captions') {
    facts.push(
      `Timed Captions (each line starts with its [time]; long videos are condensed):\n${video.transcript}`,
      'Take every timestamp from the caption line where that quest, item or warning is reached. Do not estimate.',
      'Cover the whole video from start to end, with a separate milestone for every quest, collectible, item, secret and optional enemy it shows.',
    );
  } else {
    facts.push(
      'No chapters or captions are available. List only objectives you are confident belong to this section, in order, with approximate timestamps inside the video length.',
    );
  }
  return facts.filter(Boolean).join('\n');
}

// Low-CPU walkthrough indexer: text and sparse keyframes only, no video download.
app.post('/api/analyze-walkthrough', async (req: Request, res: Response) => {
  try {
    const body = (req.body || {}) as Record<string, unknown>;
    const cfg = resolveProviderConfig(req, body);

    if (cfg.preset.requiresApiKey && !cfg.apiKey) {
      res.status(401).json({
        error: `Missing API key for ${cfg.preset.name}. Open Provider Settings to add your key (or switch to Local Ollama).`,
      });
      return;
    }

    const readText = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
    const youtubeUrl = readText(body.youtubeUrl);
    const notesText = readText(body.notesText);
    const gameTitle = readText(body.gameTitle);
    const focusNotes = readText(body.focusNotes);
    const sourceFilename = readText(body.sourceFilename) || undefined;
    const sampledFrames = (
      Array.isArray(body.sampledFrames)
        ? (body.sampledFrames as Array<{ timestampSec: number; imageBase64: string }>)
        : []
    )
      .filter((f) => f?.imageBase64)
      .slice(0, 10);

    if (!youtubeUrl && !notesText && sampledFrames.length === 0) {
      res.status(400).json({
        error:
          'Provide a YouTube walkthrough URL, select a local playthrough video (for lightweight keyframe sampling), or paste walkthrough timestamps/notes.',
      });
      return;
    }

    let video: YouTubeContext | null = null;
    let sourceUrl: string | undefined;
    if (youtubeUrl) {
      const videoId = extractYouTubeId(youtubeUrl);
      if (!videoId) {
        res.status(400).json({ error: 'That is not a YouTube video link.' });
        return;
      }
      sourceUrl = `https://www.youtube.com/watch?v=${videoId}`;
      // Local models usually run with a small context window.
      video = await fetchYouTubeLightweightContext(
        videoId,
        cfg.preset.requiresApiKey ? 48_000 : 12_000,
      );
    }

    const promptText = [
      'You are an expert 100% completionist video game walkthrough analyst.',
      'Build an accurate, chronological 100% completion roadmap containing main quests, side quests, collectibles, secrets, achievements, and MISSABLE point-of-no-return warnings.',
      gameTitle && `Game Title Hint: ${gameTitle}`,
      focusNotes && `Focus Instructions: ${focusNotes}`,
      video && describeYouTubeVideo(video),
      notesText && `Walkthrough Transcript / Timestamps / Guide Text:\n${notesText.slice(0, 18_000)}`,
      sampledFrames.length > 0 &&
        `Attached are ${sampledFrames.length} chronological keyframes sampled from the local playthrough video at timestamps ${sampledFrames.map((f) => formatTimecode(Math.round(f.timestampSec))).join(', ')}. Analyze each scene and map quests, collectibles, visual landmarks, and missable warnings to these timestamps.`,
      ROADMAP_SCHEMA,
    ]
      .filter(Boolean)
      .join('\n\n');

    const result = await runChatWithFallback({
      ...cfg,
      messages: [
        {
          role: 'user',
          content:
            sampledFrames.length > 0
              ? [
                  { type: 'text', text: promptText },
                  ...sampledFrames.flatMap((f) => [
                    { type: 'text', text: `[Keyframe at ${formatTimecode(Math.round(f.timestampSec))}]` },
                    {
                      type: 'image_url',
                      image_url: { url: `data:image/jpeg;base64,${f.imageBase64}` },
                    },
                  ]),
                ]
              : promptText,
        },
      ],
      maxTokens: 6000,
      temperature: 0.25,
      jsonMode: true,
      requireVision: true,
      timeoutMs: 180_000,
      signal: abortOnDisconnect(res),
      // Streaming keeps long generations from hitting a gateway's idle timeout.
      onText: () => {},
    }, fallbackPlan(cfg, 30_000));

    const parsed = extractJsonObject(result.text);
    const milestones = normalizeMilestones(parsed.milestones, video?.durationSec);
    if (milestones.length === 0) {
      throw new ProviderError(502, `${cfg.preset.shortName} found no objectives in this source.`);
    }

    res.json({
      roadmap: {
        id: `rm-${Date.now()}`,
        game_title: String(parsed.game_title || gameTitle || video?.title || 'Playthrough Guide'),
        region_or_chapter: String(parsed.region_or_chapter || '100% Completion Route'),
        overview: String(parsed.overview || ''),
        completion_tips: Array.isArray(parsed.completion_tips)
          ? parsed.completion_tips.map(String)
          : [],
        source_type: youtubeUrl ? 'youtube' : sampledFrames.length > 0 ? 'local_video' : 'notes',
        source_url: sourceUrl,
        source_filename: sourceFilename,
        milestones,
        analyzed_at: new Date().toISOString(),
      },
      timingSource: video?.timingSource,
      providerId: cfg.providerId,
      model: result.model,
    });
  } catch (err: unknown) {
    if (res.destroyed) return;
    sendError(res, err, 'Walkthrough analysis failed.');
  }
});

app.listen(PORT, HOST, (err?: Error) => {
  if (err) {
    console.error(`[QuestPilot Local Eco API] Could not start on ${HOST}:${PORT}: ${err.message}`);
    process.exit(1);
  }
  console.log(`[QuestPilot Local Eco API] Listening on http://${HOST}:${PORT}`);
});
