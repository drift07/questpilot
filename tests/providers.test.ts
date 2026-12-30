import assert from 'node:assert/strict';
import type { ServerResponse } from 'node:http';
import { after, before, test } from 'node:test';
import {
  classifyRejection,
  NoVisionError,
  readErrorMessage,
  runChat,
  type ChatRequest,
} from '../server/lib/chatClient.ts';
import { reject, reply, startMockProvider, streamDeltas } from './mockProvider.ts';

let mock: Awaited<ReturnType<typeof startMockProvider>>;
before(async () => {
  mock = await startMockProvider();
});
after(() => mock.close());

const TOOL = {
  type: 'function' as const,
  function: { name: 'seek', description: 'Seek.', parameters: { properties: {} } },
};
const IMAGE_MESSAGE = {
  role: 'user' as const,
  content: [
    { type: 'text', text: 'Look' },
    { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,AA' } },
  ],
};

// Each test uses its own model name because learned limits are remembered per model.
const request = (model: string, extra: Partial<ChatRequest> = {}): ChatRequest => ({
  providerId: 'custom',
  baseUrl: mock.baseUrl,
  apiKey: 'test-key',
  model,
  messages: [{ role: 'system', content: 'SYS' }, { role: 'user', content: 'Hi' }],
  maxTokens: 100,
  temperature: 0.4,
  ...extra,
});

test('Ollama without tools: falls back to text actions and remembers', async () => {
  mock.respond((body, res) => {
    if (body.tools) reject(res, 400, { message: 'registry.ollama.ai/library/qwen2.5vl:7b does not support tools' });
    else reply(res, { content: 'Jumping.<tool_call>{"name":"seek","arguments":{"timestamp_sec":5}}</tool_call>' });
  });
  const req = request('no-tools', { providerId: 'ollama', tools: [TOOL] });
  const first = await runChat(req);
  assert.equal(first.text, 'Jumping.');
  assert.deepEqual(first.toolCalls[0].arguments, { timestamp_sec: 5 });
  assert.deepEqual(first.missing, ['tools']);
  assert.match(String(mock.requests[1].messages[0].content), /ACTIONS/);

  await runChat(req);
  assert.equal(mock.requests.length, 3, 'the second turn must not repeat the failed request');
});

test('OpenRouter 404 for images: answers from text, or fails when sight is required', async () => {
  mock.respond((body, res) => {
    if (JSON.stringify(body.messages).includes('image_url')) {
      reject(res, 404, { message: 'No endpoints found that support image input' });
    } else reply(res, { content: 'From the roadmap.' });
  });
  const result = await runChat(request('blind-a', { messages: [IMAGE_MESSAGE] }));
  assert.deepEqual(result.missing, ['vision']);
  assert.match(String(mock.requests[1].messages[0].content), /Look\n\(No screenshot/);
  await assert.rejects(
    runChat(request('blind-b', { messages: [IMAGE_MESSAGE], requireVision: true })),
    NoVisionError,
  );
});

test('LM Studio string errors: drops JSON mode', async () => {
  mock.respond((body, res) => {
    if (body.response_format) reject(res, 400, "'response_format.type' must be 'json_schema' or 'text'");
    else reply(res, { content: '{}' });
  });
  assert.equal((await runChat(request('lmstudio', { jsonMode: true }))).text, '{}');
});

test('Kimi K3: fixed temperature, low effort and room for reasoning', async () => {
  mock.respond((_body, res) => reply(res, { reasoning_content: 'hmm', content: 'Go.' }));
  await runChat(request('kimi-k3.1-pro', { providerId: 'kimi' }));
  const [body] = mock.requests;
  assert.equal('temperature' in body, false);
  assert.equal(body.reasoning_effort, 'low');
  assert.ok(Number(body.max_tokens) > 4000);
});

test('Gemini: near-off thinking only where the model accepts it', async () => {
  mock.respond((_body, res) => reply(res, { content: 'Go.' }));
  for (const [model, effort] of [
    ['gemini-3.5-flash-lite', 'minimal'],
    ['gemini-helium', 'minimal'],
    ['gemini-4-hydrogen', 'low'],
    ['gemini-flash-latest', 'low'],
  ]) {
    await runChat(request(model, { providerId: 'gemini' }));
    assert.equal(mock.requests.at(-1)?.reasoning_effort, effort, model);
  }
});

test('retries with a larger budget when reasoning used up the reply', async () => {
  mock.respond((body, res) => {
    if (Number(body.max_tokens) < 1000) reply(res, { content: '<think>so long' }, 'length');
    else reply(res, { content: '<think>ok</think>Left.' });
  });
  assert.equal((await runChat(request('thinker'))).text, 'Left.');
});

test('streams text and tool calls, hiding reasoning', async () => {
  mock.respond((_body, res) =>
    streamDeltas(res, [
      { reasoning_content: 'secret' },
      { content: '<thi' },
      { content: 'nk>secret</think>Go ' },
      { content: 'left.' },
      { tool_calls: [{ index: 0, id: 'a', function: { name: 'seek', arguments: '{"timestamp' } }] },
      { tool_calls: [{ index: 0, function: { arguments: '_sec":9}' } }] },
    ]),
  );
  const pieces: string[] = [];
  const result = await runChat(request('streamer', { tools: [TOOL], onText: (t) => pieces.push(t) }));
  assert.equal(pieces.join(''), 'Go left.');
  assert.equal(result.text, 'Go left.');
  assert.deepEqual(result.toolCalls, [{ id: 'a', name: 'seek', arguments: { timestamp_sec: 9 } }]);
});

test('retries JSON that was cut off mid-stream, then gives up instead of keeping half', async () => {
  const dropStream = (res: ServerResponse) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: '{"milestones":[{}' } }] })}\n\n`);
  };
  const json = { jsonMode: true, onText: () => {} };
  mock.respond((_body, res) => {
    if (mock.requests.length === 1) dropStream(res);
    else streamDeltas(res, [{ content: '{"milestones":[]}' }]);
  });
  assert.equal((await runChat(request('dropper', json))).text, '{"milestones":[]}');

  mock.respond((_body, res) => dropStream(res));
  await assert.rejects(runChat(request('dropper', json)), /cutting its reply short/);
  assert.equal(mock.requests.length, 3);
});

test('handles a provider that ignores the stream flag', async () => {
  mock.respond((_body, res) => reply(res, { content: 'All at once.' }));
  const pieces: string[] = [];
  await runChat(request('no-stream', { onText: (t) => pieces.push(t) }));
  assert.deepEqual(pieces, ['All at once.']);
});

test('does not retry on bad keys or rate limits', async () => {
  for (const [status, pattern] of [[401, /key was rejected/], [429, /Rate limit/]] as const) {
    mock.respond((_body, res) => reject(res, status, { message: 'tools not supported' }));
    await assert.rejects(runChat(request(`status-${status}`, { tools: [TOOL] })), pattern);
    assert.equal(mock.requests.length, 1);
  }
});

test('explains an unreachable local server', async () => {
  await assert.rejects(
    runChat(request('offline', { baseUrl: 'http://127.0.0.1:9/v1' })),
    /Is Ollama or LM Studio running/,
  );
});

test('classifies errors without blaming the model for one bad image', () => {
  const all = new Set(['tools', 'vision'] as const);
  assert.equal(classifyRejection(400, 'Invalid image: size must be at least 28x28', all), null);
  assert.equal(classifyRejection(400, 'unknown variant `image_url`, expected `text`', all), 'vision');
  assert.equal(classifyRejection(404, 'model "llava-vision" not found', all), null);
});

test('reads every known error shape', () => {
  assert.equal(readErrorMessage('{"error":{"message":"a"}}'), 'a');
  assert.equal(readErrorMessage('{"error":"b"}'), 'b');
  assert.equal(readErrorMessage('[{"error":{"message":"c"}}]'), 'c');
  assert.equal(readErrorMessage('{"message":"d"}'), 'd');
  assert.equal(readErrorMessage('<html><h1>Bad gateway</h1></html>'), 'Bad gateway');
});
