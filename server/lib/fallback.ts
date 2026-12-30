import { ProviderError, runChat, type ChatRequest, type ChatResult } from './chatClient.ts';

/** Rate limits, outages, dropped replies and timeouts: another model may still answer. */
const BUSY_STATUSES = [429, 500, 502, 503, 504];
/** Long enough that a player is not kept waiting on a busy model at every question. */
const COOLDOWN_MS = 10 * 60_000;

export interface FallbackPlan {
  model?: string;
  /** Longest silence allowed from the first model before moving on. */
  patienceMs: number;
}

export interface FallbackResult extends ChatResult {
  /** The model that actually answered. */
  model: string;
  fallbackFrom?: string;
  fallbackReason?: 'busy' | 'limit';
}

const resting = new Map<string, { until: number; reason: 'busy' | 'limit' }>();
const keyOf = (req: ChatRequest) => `${req.baseUrl}|${req.model}`;

export function forgetCooldown(baseUrl: string, model: string): void {
  resting.delete(`${baseUrl}|${model}`);
}

/** Like runChat, but answers with a second model while the first is overloaded or used up. */
export async function runChatWithFallback(
  req: ChatRequest,
  plan: FallbackPlan,
): Promise<FallbackResult> {
  const { model: backup, patienceMs } = plan;
  if (!backup || backup === req.model) return { ...(await runChat(req)), model: req.model };

  const askBackup = async (reason: 'busy' | 'limit'): Promise<FallbackResult> => ({
    ...(await runChat({ ...req, model: backup })),
    model: backup,
    fallbackFrom: req.model,
    fallbackReason: reason,
  });

  const rest = resting.get(keyOf(req));
  if (rest && rest.until > Date.now()) return askBackup(rest.reason);

  let emitted = false;
  try {
    const result = await runChat({
      ...req,
      timeoutMs: Math.min(patienceMs, req.timeoutMs ?? patienceMs),
      onText: req.onText && ((text) => {
        emitted = true;
        req.onText?.(text);
      }),
    });
    resting.delete(keyOf(req));
    return { ...result, model: req.model };
  } catch (err) {
    // Once words have been spoken, a second model would start the answer over.
    const isBusy = err instanceof ProviderError && BUSY_STATUSES.includes(err.status);
    if (!isBusy || (emitted && !req.jsonMode) || req.signal?.aborted) throw err;

    const reason = err.status === 429 ? 'limit' : 'busy';
    try {
      const result = await askBackup(reason);
      resting.set(keyOf(req), { until: Date.now() + COOLDOWN_MS, reason });
      return result;
    } catch (backupErr) {
      if (!(backupErr instanceof ProviderError)) throw backupErr;
      throw new ProviderError(
        backupErr.status,
        `${req.model} and its backup ${backup} both failed. ${backupErr.message}`,
      );
    }
  }
}
