import { stripReasoning } from '../../src/utils/reasoningFilter.ts';
import { formatTimecode, parseTimecode } from '../../src/utils/timecode.ts';
import type { MilestoneCategory, WalkthroughMilestone } from '../../src/types/roadmap.ts';

function tryParseObject(text: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(text);
    if (Array.isArray(parsed)) return { milestones: parsed };
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Closes a reply that hit the token limit, keeping every milestone that was finished. */
function repairTruncated(text: string): Record<string, unknown> | null {
  const closers: string[] = [];
  let inString = false;
  let best: string | null = null;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (ch === '\\') i++;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') closers.push('}');
    else if (ch === '[') closers.push(']');
    else if (ch === '}' || ch === ']') {
      closers.pop();
      best = text.slice(0, i + 1) + closers.toReversed().join('');
    }
  }
  return best ? tryParseObject(best) : null;
}

export function extractJsonObject(raw: string): Record<string, unknown> {
  const text = stripReasoning(raw);
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)(?:```|$)/i)?.[1].trim();

  for (const candidate of fenced ? [fenced, text] : [text]) {
    const whole = tryParseObject(candidate);
    if (whole) return whole;
    const start = candidate.indexOf('{');
    if (start === -1) continue;
    const end = candidate.lastIndexOf('}');
    const parsed =
      (end > start && tryParseObject(candidate.slice(start, end + 1))) ||
      repairTruncated(candidate.slice(start));
    if (parsed) return parsed;
  }
  throw new Error('The model did not return a readable roadmap. Try again or pick another model.');
}

const CATEGORIES = new Set<string>([
  'main_quest',
  'side_quest',
  'collectible',
  'missable',
  'achievement',
  'secret',
]);

/** The label comes first: small models copy "7:32" correctly but convert it to 732 seconds. */
function readTimestamp(m: Record<string, unknown>): number | null {
  const label = String(m.timestamp_label ?? '').match(/\d{1,3}(?::\d{2}){1,2}/)?.[0];
  const fromLabel = label ? parseTimecode(label) : null;
  if (fromLabel !== null) return fromLabel;
  const direct = m.timestamp_sec;
  if (direct !== undefined && direct !== null && direct !== '') {
    const numeric = Number(direct);
    if (Number.isFinite(numeric)) return numeric;
    return parseTimecode(String(direct));
  }
  return null;
}

export function normalizeMilestones(raw: unknown, durationSec = 0): WalkthroughMilestone[] {
  if (!Array.isArray(raw)) return [];
  const usedIds = new Set<string>();
  return raw
    .filter((m): m is Record<string, unknown> => Boolean(m) && typeof m === 'object')
    .map((m, idx) => {
      const limit = durationSec > 0 ? durationSec : Number.MAX_SAFE_INTEGER;
      const sec = Math.min(limit, Math.max(0, Math.round(readTimestamp(m) ?? idx * 45)));
      const category = String(m.category || 'main_quest');
      const warning = String(m.point_of_no_return_warning ?? '').trim();

      let id = String(m.id ?? '').trim() || `m-${String(idx + 1).padStart(2, '0')}`;
      while (usedIds.has(id)) id = `${id}-${idx + 1}`;
      usedIds.add(id);

      return {
        id,
        timestamp_sec: sec,
        timestamp_label: formatTimecode(sec),
        title: String(m.title || `Objective ${idx + 1}`),
        category: (CATEGORIES.has(category) ? category : 'main_quest') as MilestoneCategory,
        is_missable: m.is_missable === true || m.is_missable === 'true' || category === 'missable',
        point_of_no_return_warning: warning || undefined,
        location: String(m.location || 'Game Area'),
        visual_cues: String(m.visual_cues || ''),
        action_steps: String(m.action_steps || ''),
        status: 'pending' as const,
      };
    })
    .sort((a, b) => a.timestamp_sec - b.timestamp_sec);
}
