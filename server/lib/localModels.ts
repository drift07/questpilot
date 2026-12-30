import type { LocalModel, LocalModels, LocalServer } from '../../src/types/localModels.ts';

const PROBE_TIMEOUT_MS = 1500;
const MAX_MODELS = 20;
const OFFLINE: LocalServer = { isRunning: false, models: [] };

/** For older Ollama versions that do not report what a model can do. */
const VISION_NAME = /vl\b|vision|llava|minicpm-v|moondream|gemma[34]/i;
/** Ollama also lists models that run on its cloud, which are neither local nor always free. */
const CLOUD_NAME = /[-:]cloud$/i;

async function getJson(url: string, body?: unknown): Promise<unknown> {
  const resp = await fetch(url, {
    ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
  });
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  return resp.json();
}

export async function listOllamaModels(baseUrl: string): Promise<LocalServer> {
  try {
    const { models = [] } = (await getJson(`${baseUrl}/api/tags`)) as {
      models?: Array<{ name: string; size?: number }>;
    };
    const local = models.filter((m) => !CLOUD_NAME.test(m.name)).slice(0, MAX_MODELS);
    return {
      isRunning: true,
      models: await Promise.all(
        local.map(async ({ name, size = 0 }): Promise<LocalModel> => {
          const info = (await getJson(`${baseUrl}/api/show`, { model: name }).catch(() => ({}))) as {
            capabilities?: string[];
          };
          return {
            name,
            sizeGb: Math.round(size / 1e8) / 10,
            canSee: info.capabilities?.includes('vision') ?? VISION_NAME.test(name),
          };
        }),
      ),
    };
  } catch {
    return OFFLINE;
  }
}

export async function listLmStudioModels(baseUrl: string): Promise<LocalServer> {
  try {
    const { data = [] } = (await getJson(`${baseUrl}/api/v0/models`)) as {
      data?: Array<{ id: string; type?: string }>;
    };
    return {
      isRunning: true,
      models: data
        .filter((m) => m.type !== 'embeddings')
        .slice(0, MAX_MODELS)
        .map((m) => ({ name: m.id, sizeGb: 0, canSee: m.type === 'vlm' })),
    };
  } catch {
    return OFFLINE;
  }
}

export async function detectLocalModels(): Promise<LocalModels> {
  const [ollama, lmStudio] = await Promise.all([
    listOllamaModels('http://127.0.0.1:11434'),
    listLmStudioModels('http://127.0.0.1:1234'),
  ]);
  return { ollama, lmStudio };
}
