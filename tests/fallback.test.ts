import assert from 'node:assert/strict';
import type { ServerResponse } from 'node:http';
import { after, before, test } from 'node:test';
import type { ChatRequest } from '../server/lib/chatClient.ts';
import { forgetCooldown, runChatWithFallback } from '../server/lib/fallback.ts';
import { reject, reply, startMockProvider, type RequestBody } from './mockProvider.ts';

let mock: Awaited<ReturnType<typeof startMockProvider>>;
before(async () => {
  mock = await startMockProvider();
});
after(() => mock.close());

const PLAN = { model: 'backup', patienceMs: 300 };
const request = (model: string, extra: Partial<ChatRequest> = {}): ChatRequest => ({
  providerId: 'gemini',
  baseUrl: mock.baseUrl,
  apiKey: 'test-key',
  model,
  messages: [{ role: 'user', content: 'Hi' }],
  maxTokens: 100,
  temperature: 0.4,
  ...extra,
});
const backupAnswers = (failure: (res: ServerResponse) => void) =>
  mock.respond((body: RequestBody, res) => {
    if (body.model === 'backup') reply(res, { content: 'Go left.' });
    else failure(res);
  });
const asked = () => mock.requests.map((r) => r.model);

test('overload, limits and silence all move on to the backup model', async () => {
  const failures = [
    ['overloaded', (res: ServerResponse) => reject(res, 503, { message: 'high demand' }), 'busy'],
    ['used-up', (res: ServerResponse) => reject(res, 429, { message: 'quota' }), 'limit'],
    ['silent', () => {}, 'busy'],
  ] as const;
  for (const [model, fail, reason] of failures) {
    backupAnswers(fail);
    const result = await runChatWithFallback(request(model), PLAN);
    assert.deepEqual(
      [result.text, result.model, result.fallbackFrom, result.fallbackReason],
      ['Go left.', 'backup', model, reason],
    );
  }
});

test('rests the busy model, and Test Connection tries it again', async () => {
  backupAnswers((res) => reject(res, 503, { message: 'high demand' }));
  await runChatWithFallback(request('resting'), PLAN);
  await runChatWithFallback(request('resting'), PLAN);
  assert.deepEqual(asked(), ['resting', 'backup', 'backup']);

  mock.respond((_body, res) => reply(res, { content: 'Back.' }));
  forgetCooldown(mock.baseUrl, 'resting');
  const result = await runChatWithFallback(request('resting'), PLAN);
  assert.deepEqual([result.model, result.fallbackFrom], ['resting', undefined]);
});

test('a bad key or a model without a backup fails as before', async () => {
  backupAnswers((res) => reject(res, 401, { message: 'bad key' }));
  await assert.rejects(runChatWithFallback(request('bad-key'), PLAN), /key was rejected/);
  backupAnswers((res) => reject(res, 503, { message: 'high demand' }));
  await assert.rejects(
    runChatWithFallback(request('picked'), { patienceMs: 300 }),
    /high demand/,
  );
  assert.deepEqual(asked(), ['picked']);
});

test('does not restart an answer that is already being spoken', async () => {
  backupAnswers((res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Go right' } }] })}\n\n`);
  });
  const spoken: string[] = [];
  const talking = request('stalls', { onText: (t) => spoken.push(t) });
  await assert.rejects(runChatWithFallback(talking, PLAN), /did not respond/);
  assert.deepEqual([spoken, asked()], [['Go right'], ['stalls']]);
});

test('says so when both models fail, and does not rest the first one', async () => {
  mock.respond((_body, res) => reject(res, 503, { message: 'high demand' }));
  await assert.rejects(runChatWithFallback(request('both'), PLAN), /both failed/);
  await assert.rejects(runChatWithFallback(request('both'), PLAN), /both failed/);
  assert.deepEqual(asked(), ['both', 'backup', 'both', 'backup']);
});
