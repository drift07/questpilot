import type { HudAlert, ObjectiveStatus } from '../types/roadmap.ts';

export interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface ToolCallDelta {
  index?: number;
  id?: string | null;
  function?: { name?: string | null; arguments?: unknown };
}

function parseArguments(raw: string): Record<string, unknown> | null {
  if (!raw.trim()) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** Rebuilds complete tool calls from streamed fragments. */
export function createToolCallAccumulator() {
  const slots: Array<{ id: string; name: string; args: string }> = [];
  const slotByIndex = new Map<number, number>();

  const openSlot = () => slots.push({ id: '', name: '', args: '' }) - 1;

  const resolveSlot = (delta: ToolCallDelta): number => {
    if (typeof delta.index === 'number') {
      const known = slotByIndex.get(delta.index);
      // Some gateways reuse index 0 for every call; a new id means a new call.
      const isReused =
        known !== undefined && delta.id && slots[known].id && slots[known].id !== delta.id;
      if (known !== undefined && !isReused) return known;
      const created = openSlot();
      slotByIndex.set(delta.index, created);
      return created;
    }
    if (delta.id) {
      const known = slots.findIndex((s) => s.id === delta.id);
      return known !== -1 ? known : openSlot();
    }
    return delta.function?.name || slots.length === 0 ? openSlot() : slots.length - 1;
  };

  return {
    add(deltas: ToolCallDelta[]) {
      for (const delta of deltas) {
        const slot = slots[resolveSlot(delta)];
        if (delta.id) slot.id = delta.id;
        if (delta.function?.name) slot.name = delta.function.name;
        const args = delta.function?.arguments;
        if (typeof args === 'string') slot.args += args;
        else if (args && typeof args === 'object') slot.args = JSON.stringify(args);
      }
    },
    /** Calls whose arguments were cut off or malformed are dropped, not run with defaults. */
    finish(): ToolCall[] {
      const calls: ToolCall[] = [];
      slots.forEach((slot, i) => {
        const args = parseArguments(slot.args);
        if (slot.name && args) {
          calls.push({ id: slot.id || `call-${i}`, name: slot.name, arguments: args });
        }
      });
      return calls;
    },
  };
}

/** Parses a `<tool_call>` block: Hermes JSON (Qwen) or `<function=...>` XML (Nemotron 3). */
export function parseTextToolCall(block: string, id: string): ToolCall | null {
  const xml = block.match(/<function=([\w-]+)>([\s\S]*)/);
  if (xml) {
    const args: Record<string, unknown> = {};
    for (const p of xml[2].matchAll(/<parameter=([\w-]+)>([\s\S]*?)<\/parameter>/g)) {
      const value = p[2].trim();
      try {
        args[p[1]] = JSON.parse(value);
      } catch {
        args[p[1]] = value;
      }
    }
    return { id, name: xml[1], arguments: args };
  }
  const parsed = parseArguments(block);
  if (!parsed || typeof parsed.name !== 'string') return null;
  const rawArgs = parsed.arguments ?? parsed.parameters ?? {};
  const args = typeof rawArgs === 'string' ? parseArguments(rawArgs) : rawArgs;
  if (!args || typeof args !== 'object') return null;
  return { id, name: parsed.name, arguments: args as Record<string, unknown> };
}

export interface ToolCallbacks {
  onUpdateMilestoneStatus: (id: string, status: ObjectiveStatus, note?: string) => void;
  onSeekVideo: (timestampSec: number, autoPlay?: boolean, reason?: string) => void;
  onControlPlayback: (action: 'pause' | 'play') => void;
  onPushAlert: (alert: Omit<HudAlert, 'id' | 'createdAt'>) => void;
}

const STATUS_ALIASES: Record<string, ObjectiveStatus> = {
  pending: 'pending',
  in_progress: 'in_progress',
  completed: 'completed',
  complete: 'completed',
  done: 'completed',
  missed: 'missed',
};

function toSeconds(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const sec = Math.round(Number(value));
  return Number.isFinite(sec) && sec >= 0 ? sec : undefined;
}

/**
 * Runs the model's tool calls. Calls that name an unknown objective or lack required values are
 * ignored. Returns a short description of each action taken, for replies with no text of their own.
 */
export function executeToolCalls(
  toolCalls: ToolCall[],
  milestones: ReadonlyArray<{ id: string; title: string }>,
  callbacks: ToolCallbacks,
): string[] {
  const performed: string[] = [];
  for (const { name, arguments: args } of toolCalls) {
    if (name === 'mark_objective_status') {
      const milestone = milestones.find((m) => m.id === String(args.milestone_id ?? ''));
      const status = STATUS_ALIASES[String(args.status ?? '').toLowerCase()];
      if (!milestone || !status) continue;
      callbacks.onUpdateMilestoneStatus(
        milestone.id,
        status,
        typeof args.note === 'string' ? args.note : undefined,
      );
      performed.push(`Marked ${milestone.title} as ${status.replace('_', ' ')}.`);
    } else if (name === 'seek_walkthrough_video') {
      const sec = toSeconds(args.timestamp_sec);
      if (sec === undefined) continue;
      callbacks.onSeekVideo(
        sec,
        args.auto_play !== false,
        typeof args.reason === 'string' ? args.reason : undefined,
      );
      performed.push('Jumped the guide video.');
    } else if (name === 'control_walkthrough_playback') {
      if (args.action !== 'pause' && args.action !== 'play') continue;
      callbacks.onControlPlayback(args.action);
      performed.push(args.action === 'pause' ? 'Paused the guide.' : 'Playing the guide.');
    } else if (name === 'trigger_hud_alert') {
      const title = String(args.title ?? '').trim();
      const message = String(args.message ?? '').trim();
      if (!title && !message) continue;
      const urgency = args.urgency;
      callbacks.onPushAlert({
        milestoneId: milestones.find((m) => m.id === args.milestone_id)?.id,
        urgency: urgency === 'critical_missable' || urgency === 'info' ? urgency : 'tactical',
        title: title || 'QuestPilot Alert',
        message,
        timestampSec: toSeconds(args.timestamp_sec),
      });
      performed.push([title, message].filter(Boolean).join('. '));
    }
  }
  return performed;
}
