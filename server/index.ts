import 'dotenv/config';
import cors from 'cors';
import express, { type Request, type Response } from 'express';
import { PROVIDER_ORDER, PROVIDER_PRESETS } from '../src/data/providers.ts';
import type { ProviderId } from '../src/types/roadmap.ts';

const app = express();
const PORT = Number(process.env.API_PORT || 3001);

app.use(cors());
app.use(express.json({ limit: '25mb' }));

interface OpenAiToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
}

interface OpenAiChatResponse {
  choices?: Array<{
    message?: {
      role?: string;
      content?: string | Array<{ type?: string; text?: string }> | null;
      tool_calls?: OpenAiToolCall[];
    };
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
  };
  error?: { message?: string };
}

const CO_PILOT_OPENAI_TOOLS = [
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

function resolveProviderConfig(req: Request, bodyOverride?: Record<string, unknown>) {
  const rawId = String(bodyOverride?.providerId || req.header('x-provider-id') || 'qwen');
  const providerId: ProviderId =
    rawId in PROVIDER_PRESETS ? (rawId as ProviderId) : 'qwen';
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

function extractAssistantText(
  content: string | Array<{ type?: string; text?: string }> | null | undefined,
): string {
  if (!content) return '';
  if (typeof content === 'string') return content.trim();
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part?.text === 'string' ? part.text : ''))
      .join('')
      .trim();
  }
  return '';
}

function extractJsonObject(raw: string): Record<string, unknown> {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  try {
    return JSON.parse(candidate) as Record<string, unknown>;
  } catch {
    const start = candidate.indexOf('{');
    const end = candidate.lastIndexOf('}');
    if (start >= 0 && end > start) {
      return JSON.parse(candidate.slice(start, end + 1)) as Record<string, unknown>;
    }
    throw new Error('Model response did not contain valid JSON roadmap data.');
  }
}

async function callOpenAiCompatibleChat(params: {
  baseUrl: string;
  apiKey: string;
  model: string;
  messages: Array<Record<string, unknown>>;
  tools?: Array<Record<string, unknown>>;
  maxTokens?: number;
  temperature?: number;
  jsonMode?: boolean;
  timeoutMs?: number;
}): Promise<OpenAiChatResponse> {
  const endpoint = `${params.baseUrl}/chat/completions`;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (params.apiKey) {
    headers.Authorization = `Bearer ${params.apiKey}`;
  }
  if (params.baseUrl.includes('openrouter.ai')) {
    headers['HTTP-Referer'] = 'http://localhost:5173';
    headers['X-Title'] = 'QuestPilot Local Companion';
  }

  const body: Record<string, unknown> = {
    model: params.model,
    messages: params.messages,
    temperature: params.temperature ?? 0.35,
    max_tokens: params.maxTokens ?? 700,
  };

  if (params.tools && params.tools.length > 0) {
    body.tools = params.tools;
    body.tool_choice = 'auto';
  }

  if (params.jsonMode) {
    body.response_format = { type: 'json_object' };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), params.timeoutMs ?? 60_000);

  try {
    const resp = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    const text = await resp.text();
    let data: OpenAiChatResponse;
    try {
      data = JSON.parse(text) as OpenAiChatResponse;
    } catch {
      throw new Error(`Provider returned non-JSON HTTP ${resp.status}: ${text.slice(0, 220)}`);
    }

    if (!resp.ok) {
      const errMsg =
        data.error?.message ||
        (typeof (data as Record<string, unknown>).message === 'string'
          ? String((data as Record<string, unknown>).message)
          : text.slice(0, 260));
      throw new Error(`HTTP ${resp.status}: ${errMsg}`);
    }

    return data;
  } finally {
    clearTimeout(timer);
  }
}

function normalizeYouTubeUrl(rawUrl: string): { normalizedUrl: string; videoId: string | null } {
  const trimmed = rawUrl.trim();
  try {
    const parsed = new URL(trimmed);
    let id: string | null = null;
    if (parsed.hostname === 'youtu.be') {
      id = parsed.pathname.replace(/^\//, '') || null;
    } else if (parsed.searchParams.get('v')) {
      id = parsed.searchParams.get('v');
    } else if (parsed.pathname.startsWith('/embed/')) {
      id = parsed.pathname.replace('/embed/', '').split('/')[0] || null;
    }
    if (id) {
      return { normalizedUrl: `https://www.youtube.com/watch?v=${id}`, videoId: id };
    }
  } catch {
    // Ignore malformed URL
  }
  return { normalizedUrl: trimmed, videoId: null };
}

// Lightweight zero-CPU YouTube metadata & description/chapter extractor (no ffmpeg/video download!)
async function fetchYouTubeLightweightContext(videoId: string): Promise<{
  title: string;
  author: string;
  description: string;
}> {
  let title = '';
  let author = '';
  let description = '';

  try {
    const oembedResp = await fetch(
      `https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=${videoId}&format=json`,
      { signal: AbortSignal.timeout(8000) },
    );
    if (oembedResp.ok) {
      const oembed = (await oembedResp.json()) as { title?: string; author_name?: string };
      title = oembed.title || '';
      author = oembed.author_name || '';
    }
  } catch {
    // Continue gracefully
  }

  try {
    const pageResp = await fetch(`https://www.youtube.com/watch?v=${videoId}`, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36',
        'Accept-Language': 'en-US,en;q=0.9',
      },
      signal: AbortSignal.timeout(10_000),
    });
    if (pageResp.ok) {
      const html = await pageResp.text();
      const descMatch = html.match(/"shortDescription":"((?:\\.|[^"\\])*)"/);
      if (descMatch && descMatch[1]) {
        description = JSON.parse(`"${descMatch[1]}"`) as string;
      }
      if (!title) {
        const titleMatch = html.match(/<title>(.*?)<\/title>/i);
        if (titleMatch) title = titleMatch[1].replace(/\s*-\s*YouTube$/i, '').trim();
      }
    }
  } catch {
    // Optional metadata scrape fallback
  }

  return { title, author, description: description.slice(0, 12_000) };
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
    providers: PROVIDER_ORDER.map((id) => PROVIDER_PRESETS[id]),
  });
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

    const resp = await callOpenAiCompatibleChat({
      baseUrl: cfg.baseUrl,
      apiKey: cfg.apiKey,
      model: cfg.model,
      messages: [{ role: 'user', content: 'Reply with OK.' }],
      maxTokens: 16,
      temperature: 0,
      timeoutMs: 20_000,
    });

    const reply = extractAssistantText(resp.choices?.[0]?.message?.content) || 'OK';
    res.json({
      ok: true,
      providerId: cfg.providerId,
      model: cfg.model,
      reply,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Provider verification failed.';
    res.status(401).json({ ok: false, error: message });
  }
});

// Unified ultra-low-CPU Co-Pilot turn (handles live voice questions, typed prompts, and autonomous screen watch checks)
app.post('/api/copilot-turn', async (req: Request, res: Response) => {
  try {
    const body = (req.body || {}) as Record<string, unknown>;
    const cfg = resolveProviderConfig(req, body);

    if (cfg.preset.requiresApiKey && !cfg.apiKey) {
      res.status(401).json({
        error: `Missing API key for ${cfg.preset.name}. Open Provider Settings to enter your ${cfg.preset.shortName} API key (or switch to Local Ollama).`,
      });
      return;
    }

    const mode = body.mode === 'autonomous_watch' ? 'autonomous_watch' : 'interactive';
    const userMessage = typeof body.userMessage === 'string' ? body.userMessage.trim() : '';
    const imageBase64 = typeof body.imageBase64 === 'string' ? body.imageBase64.trim() : '';
    const currentVideoTimeSec = Math.round(Number(body.currentVideoTimeSec || 0));
    const roadmap = body.roadmap as Record<string, unknown> | undefined;
    const history = Array.isArray(body.history)
      ? (body.history as Array<{ role: string; content: string }>).slice(-6)
      : [];

    const systemPrompt = [
      'You are QuestPilot, a low-latency 100% completionist video game AI co-pilot.',
      'You cross-reference the player live gameplay screen against a timestamped playthrough roadmap running in the background.',
      '',
      'RULES:',
      '1. CONCISE TACTICAL VOICE: Keep spoken replies crisp (1-3 short sentences) so you never talk over gameplay unnecessarily.',
      '2. MISSABLE PROTECTION: If you see the player near an uncompleted `is_missable: true` milestone or point of no return, warn them immediately and call `trigger_hud_alert` with urgency="critical_missable".',
      '3. CHECKLIST & VIDEO SYNC: Call `mark_objective_status` when an objective is visually confirmed done or started. Call `seek_walkthrough_video` when the player asks to jump/rewind the background guide.',
      mode === 'autonomous_watch'
        ? '4. SILENT WATCH PROTOCOL: This is an automated eco screen check. ONLY speak or call a tool if you spot an uncompleted missable nearby, a hidden secret/collectible visible on screen, or a milestone just completed. If nothing urgent is happening, reply with the exact token `NO_ALERT` and nothing else.'
        : '4. INTERACTIVE PROTOCOL: Directly answer the player question using both their current screen and the 100% roadmap.',
      '',
      `CURRENT BACKGROUND VIDEO TIME: ${currentVideoTimeSec}s`,
      `ACTIVE 100% ROADMAP:\n${JSON.stringify(roadmap || {}, null, 2)}`,
    ].join('\n');

    const userContentParts: Array<Record<string, unknown>> = [];
    const promptText =
      mode === 'autonomous_watch'
        ? 'Inspect this current gameplay frame against my remaining 100% milestones. Reply `NO_ALERT` unless there is an actionable missable warning, secret/collectible right here, or completed milestone to check off.'
        : userMessage || 'Look at my current gameplay screen and tell me what I should do next for 100% completion.';

    userContentParts.push({ type: 'text', text: promptText });

    if (imageBase64) {
      userContentParts.push({
        type: 'image_url',
        image_url: {
          url: `data:image/jpeg;base64,${imageBase64}`,
        },
      });
    }

    const messages: Array<Record<string, unknown>> = [
      { role: 'system', content: systemPrompt },
      ...history.map((h) => ({
        role: h.role === 'assistant' ? 'assistant' : 'user',
        content: h.content,
      })),
      {
        role: 'user',
        content: imageBase64 ? userContentParts : promptText,
      },
    ];

    // Some smaller local models reject `tools`; retry cleanly without tools if provider returns 400
    let data: OpenAiChatResponse;
    try {
      data = await callOpenAiCompatibleChat({
        baseUrl: cfg.baseUrl,
        apiKey: cfg.apiKey,
        model: cfg.model,
        messages,
        tools: CO_PILOT_OPENAI_TOOLS,
        maxTokens: mode === 'autonomous_watch' ? 220 : 380,
        temperature: mode === 'autonomous_watch' ? 0.2 : 0.4,
      });
    } catch (firstErr: unknown) {
      const msg = firstErr instanceof Error ? firstErr.message : '';
      if (msg.includes('HTTP 400') && /tool|function/i.test(msg)) {
        data = await callOpenAiCompatibleChat({
          baseUrl: cfg.baseUrl,
          apiKey: cfg.apiKey,
          model: cfg.model,
          messages,
          maxTokens: mode === 'autonomous_watch' ? 220 : 380,
          temperature: mode === 'autonomous_watch' ? 0.2 : 0.4,
        });
      } else {
        throw firstErr;
      }
    }

    const choiceMsg = data.choices?.[0]?.message;
    const rawReplyText = extractAssistantText(choiceMsg?.content);
    const toolCalls = (choiceMsg?.tool_calls || []).map((tc) => {
      let parsedArgs: Record<string, unknown> = {};
      try {
        parsedArgs = JSON.parse(tc.function.arguments || '{}') as Record<string, unknown>;
      } catch {
        parsedArgs = {};
      }
      return {
        id: tc.id,
        name: tc.function.name,
        arguments: parsedArgs,
      };
    });

    const isNoAlert =
      mode === 'autonomous_watch' &&
      toolCalls.length === 0 &&
      (!rawReplyText || /^NO_ALERT\b/i.test(rawReplyText.trim()));

    res.json({
      replyText: isNoAlert ? '' : rawReplyText,
      isNoAlert,
      toolCalls,
      providerId: cfg.providerId,
      model: cfg.model,
      usage: data.usage,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Co-Pilot turn failed.';
    console.error('[copilot-turn error]', err);
    res.status(500).json({ error: message });
  }
});

// Low-CPU Walkthrough Roadmap Extractor (works with Qwen, Kimi, Nemotron, Ollama, OpenRouter, Gemini)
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

    const youtubeUrl = typeof body.youtubeUrl === 'string' ? body.youtubeUrl.trim() : '';
    const notesText = typeof body.notesText === 'string' ? body.notesText.trim() : '';
    const gameTitle = typeof body.gameTitle === 'string' ? body.gameTitle.trim() : '';
    const focusNotes = typeof body.focusNotes === 'string' ? body.focusNotes.trim() : '';
    const sourceFilename =
      typeof body.sourceFilename === 'string' ? body.sourceFilename.trim() : undefined;
    const sampledFrames = Array.isArray(body.sampledFrames)
      ? (body.sampledFrames as Array<{ timestampSec: number; imageBase64: string }>).slice(0, 10)
      : [];

    if (!youtubeUrl && !notesText && sampledFrames.length === 0) {
      res.status(400).json({
        error:
          'Provide a YouTube walkthrough URL, select a local playthrough video (for lightweight keyframe sampling), or paste walkthrough timestamps/notes.',
      });
      return;
    }

    let ytMeta: { title: string; author: string; description: string } | null = null;
    let normalizedYtUrl: string | undefined;

    if (youtubeUrl) {
      const { normalizedUrl, videoId } = normalizeYouTubeUrl(youtubeUrl);
      normalizedYtUrl = normalizedUrl;
      if (videoId) {
        ytMeta = await fetchYouTubeLightweightContext(videoId);
      }
    }

    const schemaInstruction = [
      'Return ONLY a valid JSON object matching this exact structure (no markdown commentary outside JSON):',
      '{',
      '  "game_title": "string",',
      '  "region_or_chapter": "string",',
      '  "overview": "2-3 sentence 100% route summary",',
      '  "completion_tips": ["3-5 concise 100% completion tips"],',
      '  "milestones": [',
      '    {',
      '      "id": "m-01",',
      '      "timestamp_sec": 45,',
      '      "timestamp_label": "00:45",',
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

    const contextSections: string[] = [
      'You are an expert 100% completionist video game walkthrough analyst.',
      'Build an accurate, chronological 100% completion roadmap containing main quests, side quests, collectibles, secrets, achievements, and MISSABLE point-of-no-return warnings.',
    ];

    if (gameTitle) contextSections.push(`Game Title Hint: ${gameTitle}`);
    if (focusNotes) contextSections.push(`Focus Instructions: ${focusNotes}`);

    if (ytMeta) {
      contextSections.push(
        `YouTube Video Title: ${ytMeta.title || 'Unknown'}\nChannel: ${ytMeta.author || 'Unknown'}\nVideo Description & Chapters:\n${ytMeta.description || '(No chapters in description—infer key chronological milestones for this game section and map realistic timestamps.)'}`,
      );
    }

    if (notesText) {
      contextSections.push(`Walkthrough Transcript / Timestamps / Guide Text:\n${notesText.slice(0, 18_000)}`);
    }

    if (sampledFrames.length > 0) {
      contextSections.push(
        `Attached are ${sampledFrames.length} chronological keyframes sampled from the local playthrough video at timestamps (seconds): ${sampledFrames.map((f) => `${Math.round(f.timestampSec)}s`).join(', ')}. Analyze each scene and map quests, collectibles, visual landmarks, and missable warnings to these timestamps.`,
      );
    }

    contextSections.push(schemaInstruction);

    const userContent: Array<Record<string, unknown>> = [
      { type: 'text', text: contextSections.join('\n\n') },
    ];

    for (const frame of sampledFrames) {
      if (frame.imageBase64) {
        userContent.push({
          type: 'text',
          text: `[Keyframe at ${Math.round(frame.timestampSec)}s]`,
        });
        userContent.push({
          type: 'image_url',
          image_url: {
            url: `data:image/jpeg;base64,${frame.imageBase64}`,
          },
        });
      }
    }

    let data: OpenAiChatResponse;
    try {
      data = await callOpenAiCompatibleChat({
        baseUrl: cfg.baseUrl,
        apiKey: cfg.apiKey,
        model: cfg.model,
        messages: [
          {
            role: 'user',
            content: sampledFrames.length > 0 ? userContent : contextSections.join('\n\n'),
          },
        ],
        maxTokens: 2800,
        temperature: 0.25,
        jsonMode: true,
        timeoutMs: 120_000,
      });
    } catch (firstErr: unknown) {
      const msg = firstErr instanceof Error ? firstErr.message : '';
      if (msg.includes('HTTP 400') && /response_format|json_object/i.test(msg)) {
        data = await callOpenAiCompatibleChat({
          baseUrl: cfg.baseUrl,
          apiKey: cfg.apiKey,
          model: cfg.model,
          messages: [
            {
              role: 'user',
              content: sampledFrames.length > 0 ? userContent : contextSections.join('\n\n'),
            },
          ],
          maxTokens: 2800,
          temperature: 0.25,
          jsonMode: false,
          timeoutMs: 120_000,
        });
      } else {
        throw firstErr;
      }
    }

    const rawText = extractAssistantText(data.choices?.[0]?.message?.content);
    if (!rawText) {
      throw new Error(`${cfg.preset.shortName} returned an empty analysis response.`);
    }

    const parsed = extractJsonObject(rawText);
    const validCategories = new Set([
      'main_quest',
      'side_quest',
      'collectible',
      'missable',
      'achievement',
      'secret',
    ]);

    const milestones = Array.isArray(parsed.milestones)
      ? parsed.milestones
          .map((m: Record<string, unknown>, idx: number) => {
            const sec = Math.max(0, Math.round(Number(m.timestamp_sec) || idx * 45));
            const mins = Math.floor(sec / 60);
            const remSecs = sec % 60;
            const fallbackLabel = `${String(mins).padStart(2, '0')}:${String(remSecs).padStart(2, '0')}`;
            const rawCat = String(m.category || 'main_quest');
            return {
              id:
                typeof m.id === 'string' && m.id.trim()
                  ? m.id.trim()
                  : `m-${String(idx + 1).padStart(2, '0')}`,
              timestamp_sec: sec,
              timestamp_label:
                typeof m.timestamp_label === 'string' && m.timestamp_label.trim()
                  ? m.timestamp_label.trim()
                  : fallbackLabel,
              title: String(m.title || `Objective ${idx + 1}`),
              category: validCategories.has(rawCat) ? rawCat : 'main_quest',
              is_missable: Boolean(m.is_missable || rawCat === 'missable'),
              point_of_no_return_warning:
                typeof m.point_of_no_return_warning === 'string' && m.point_of_no_return_warning.trim()
                  ? m.point_of_no_return_warning.trim()
                  : undefined,
              location: String(m.location || 'Game Area'),
              visual_cues: String(m.visual_cues || ''),
              action_steps: String(m.action_steps || ''),
              status: 'pending',
            };
          })
          .sort(
            (a: { timestamp_sec: number }, b: { timestamp_sec: number }) =>
              a.timestamp_sec - b.timestamp_sec,
          )
      : [];

    res.json({
      roadmap: {
        id: `rm-${Date.now()}`,
        game_title: String(parsed.game_title || gameTitle || ytMeta?.title || 'Playthrough Guide'),
        region_or_chapter: String(parsed.region_or_chapter || '100% Completion Route'),
        overview: String(parsed.overview || ''),
        completion_tips: Array.isArray(parsed.completion_tips)
          ? parsed.completion_tips.map(String)
          : [],
        source_type: youtubeUrl
          ? 'youtube'
          : sampledFrames.length > 0
            ? 'local_video'
            : 'notes',
        source_url: normalizedYtUrl,
        source_filename: sourceFilename,
        milestones,
        analyzed_at: new Date().toISOString(),
      },
      providerId: cfg.providerId,
      model: cfg.model,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Walkthrough analysis failed.';
    console.error('[analyze-walkthrough error]', err);
    res.status(500).json({ error: message });
  }
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`[QuestPilot Local Eco API] Listening on http://localhost:${PORT}`);
});
