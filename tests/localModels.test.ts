import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test, type TestContext } from 'node:test';
import { listLmStudioModels, listOllamaModels } from '../server/lib/localModels.ts';

async function serve(t: TestContext, answer: (url: string, body: string) => unknown) {
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const data = answer(req.url!, body);
    res.writeHead(data ? 200 : 404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(data ?? {}));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

test('lists installed Ollama models and which of them can see', async (t) => {
  const abilities: Record<string, string[]> = {
    'qwen2.5vl:3b': ['completion', 'vision'],
    'llama3.1:8b': ['completion', 'tools'],
  };
  const url = await serve(t, (path, body) => {
    if (path === '/api/tags') {
      return {
        models: [
          { name: 'llama3.1:8b', size: 4_920_000_000 },
          { name: 'qwen2.5vl:3b', size: 3_200_000_000 },
          { name: 'llava:7b', size: 4_700_000_000 },
          { name: 'qwen3-vl:235b-cloud', size: 400 },
        ],
      };
    }
    const capabilities = abilities[(JSON.parse(body) as { model: string }).model];
    return capabilities && { capabilities };
  });
  assert.deepEqual(await listOllamaModels(url), {
    isRunning: true,
    models: [
      { name: 'llama3.1:8b', sizeGb: 4.9, canSee: false },
      { name: 'qwen2.5vl:3b', sizeGb: 3.2, canSee: true },
      // No abilities reported, so it is recognised by name. The cloud model is left out.
      { name: 'llava:7b', sizeGb: 4.7, canSee: true },
    ],
  });
});

test('tells LM Studio vision models from the rest', async (t) => {
  const url = await serve(t, () => ({
    data: [
      { id: 'qwen2.5-vl-7b-instruct', type: 'vlm' },
      { id: 'llama-3', type: 'llm' },
      { id: 'nomic-embed', type: 'embeddings' },
    ],
  }));
  const { models } = await listLmStudioModels(url);
  assert.deepEqual(models.map((m) => [m.name, m.canSee]), [
    ['qwen2.5-vl-7b-instruct', true],
    ['llama-3', false],
  ]);
});

test('reports a missing or foreign server as not running', async (t) => {
  const foreign = await serve(t, () => undefined);
  const offline = { isRunning: false, models: [] };
  assert.deepEqual(await listOllamaModels(foreign), offline);
  assert.deepEqual(await listLmStudioModels('http://127.0.0.1:9'), offline);
});
