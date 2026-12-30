import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { createServer, type AddressInfo } from 'node:net';
import { networkInterfaces, tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { upsertEnvLine } from '../server/lib/envFile.ts';
import { createSseParser } from '../src/utils/sse.ts';
import { reply, startMockProvider, streamDeltas } from './mockProvider.ts';

const ORIGIN = 'http://localhost:5173';
let mock: Awaited<ReturnType<typeof startMockProvider>>;
let api: ChildProcess;
let port: number;
let dir: string;
let envPath: string;

async function findFreePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const { port: free } = probe.address() as AddressInfo;
  await new Promise((resolve) => probe.close(resolve));
  return free;
}

before(async () => {
  mock = await startMockProvider();
  dir = await mkdtemp(path.join(tmpdir(), 'questpilot-'));
  envPath = path.join(dir, '.env');
  await writeFile(envPath, '# my keys\r\nQWEN_API_KEY=\r\nOTHER=keep me\r\n');
  port = await findFreePort();
  api = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts'], {
    env: {
      ...process.env,
      API_PORT: String(port),
      QUESTPILOT_ENV_PATH: envPath,
      QWEN_API_KEY: '',
      ELEVENLABS_API_KEY: '',
      ELEVENLABS_BASE_URL: mock.baseUrl.replace('/v1', ''),
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise<void>((resolve, reject) => {
    api.stdout!.on('data', (d) => String(d).includes('Listening') && resolve());
    api.on('exit', (code) => reject(new Error(`API exited with ${code}`)));
  });
});

after(async () => {
  api.removeAllListeners('exit');
  api.kill();
  mock.close();
  await rm(dir, { recursive: true, force: true });
});

const post = (route: string, body: unknown, origin = ORIGIN) =>
  fetch(`http://127.0.0.1:${port}${route}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: origin },
    body: JSON.stringify(body),
  });

const turn = (extra: Record<string, unknown>) =>
  post('/api/copilot-turn', {
    providerId: 'custom',
    baseUrl: mock.baseUrl,
    model: 'm',
    stream: true,
    roadmap: { milestones: [] },
    ...extra,
  });

async function readEvents(resp: Response) {
  const parser = createSseParser();
  return [...parser.push(await resp.text()), ...parser.flush()].map((e) => ({
    event: e.event,
    data: JSON.parse(e.data) as Record<string, unknown>,
  }));
}

test('refuses other sites and rebinding hosts', async () => {
  const evil = await post('/api/save-env-key', { providerId: 'qwen', apiKey: 'sk-evil-key' }, 'https://evil.example');
  assert.equal(evil.status, 403);
  assert.equal(evil.headers.get('access-control-allow-origin'), null);

  const rebound = await new Promise<number>((resolve, reject) => {
    httpRequest(
      { host: '127.0.0.1', port, path: '/api/status', headers: { Host: 'evil.example' } },
      (res) => resolve(res.resume().statusCode!),
    ).on('error', reject).end();
  });
  assert.equal(rebound, 403);
  assert.equal((await fetch(`http://127.0.0.1:${port}/api/status`)).status, 200);
});

test('is unreachable from the network', async (t) => {
  const lan = Object.values(networkInterfaces()).flat().find((i) => i?.family === 'IPv4' && !i.internal);
  if (!lan) return t.skip('no network interface');
  await assert.rejects(
    fetch(`http://${lan.address}:${port}/api/status`, { signal: AbortSignal.timeout(3000) }),
  );
});

test('saves a key without disturbing .env or echoing the key', async () => {
  const resp = await post('/api/save-env-key', { providerId: 'qwen', apiKey: 'sk-test-12345' });
  const text = await resp.text();
  assert.equal(resp.status, 200);
  assert.equal(text.includes('sk-test-12345'), false);
  assert.equal(
    await readFile(envPath, 'utf8'),
    '# my keys\r\nQWEN_API_KEY=sk-test-12345\r\nOTHER=keep me\r\n',
  );
  const status = (await (await fetch(`http://127.0.0.1:${port}/api/status`)).json()) as {
    envKeysPresent: Record<string, boolean>;
  };
  assert.equal(status.envKeysPresent.qwen, true);
});

test('rejects keys that could inject lines, and unknown providers', async () => {
  const before = await readFile(envPath, 'utf8');
  for (const body of [
    { providerId: 'qwen', apiKey: 'sk-good-key\nNODE_OPTIONS=--inspect' },
    { providerId: 'qwen', apiKey: 'short' },
    { providerId: '__proto__', apiKey: 'sk-test-12345' },
  ]) {
    assert.equal((await post('/api/save-env-key', body)).status, 400);
  }
  assert.equal(await readFile(envPath, 'utf8'), before);
});

test('edits .env text safely', () => {
  assert.equal(upsertEnvLine('', 'A', '1'), 'A=1\n');
  assert.equal(upsertEnvLine('# A=old\nB=2', 'A', '1'), '# A=old\nB=2\nA=1\n');
  assert.equal(upsertEnvLine('A=old\nB=2\nA=older\n', 'A', '1'), 'A=1\nB=2\n');
});

test('streams a spoken reply with reasoning removed', async () => {
  mock.respond((_body, res) =>
    streamDeltas(res, [{ content: '<think>x</think>Go left. ' }, { content: 'Then down.' }]),
  );
  const resp = await turn({ userMessage: 'Where?' });
  assert.match(resp.headers.get('content-type')!, /event-stream/);
  const events = await readEvents(resp);
  assert.equal(events.filter((e) => e.event === 'delta').map((e) => e.data.text).join(''), 'Go left. Then down.');
  assert.equal(events.at(-1)?.event, 'done');
  assert.equal(events.at(-1)?.data.replyText, 'Go left. Then down.');
});

test('a quiet automatic check never emits text', async () => {
  mock.respond((_body, res) => streamDeltas(res, [{ content: 'NO_' }, { content: 'ALERT' }]));
  const events = await readEvents(await turn({ mode: 'autonomous_watch', imageBase64: 'AA' }));
  assert.deepEqual(events.map((e) => e.event), ['done']);
  assert.equal(events[0].data.isNoAlert, true);
});

test('a real automatic alert is streamed in full', async () => {
  mock.respond((_body, res) => streamDeltas(res, [{ content: 'No' }, { content: 'w stop. Orin first.' }]));
  const events = await readEvents(await turn({ mode: 'autonomous_watch', imageBase64: 'AA' }));
  assert.equal(events[0].data.text, 'Now stop. Orin first.');
  assert.equal(events.at(-1)?.data.isNoAlert, false);
});

test('an automatic check stays quiet about objectives that are already ticked', async () => {
  const mark = (id: string, i: number) => ({
    index: i,
    id: `c${i}`,
    function: {
      name: 'mark_objective_status',
      arguments: JSON.stringify({ milestone_id: id, status: 'completed' }),
    },
  });
  const roadmap = {
    milestones: [{ id: 'm-01', status: 'completed' }, { id: 'm-02', status: 'pending' }],
  };
  const check = async (ids: string[]) => {
    mock.respond((_body, res) => streamDeltas(res, [{ tool_calls: ids.map(mark) }]));
    const events = await readEvents(
      await turn({ mode: 'autonomous_watch', imageBase64: 'AA', roadmap }),
    );
    return events.at(-1)!.data;
  };
  assert.equal((await check(['m-01'])).isNoAlert, true);
  const news = await check(['m-01', 'm-02']);
  assert.equal(news.isNoAlert, false);
  assert.equal((news.toolCalls as unknown[]).length, 1);
});

test('still answers with plain JSON when streaming is not requested', async () => {
  mock.respond((_body, res) => reply(res, { content: 'Go left.' }));
  const data = (await (await turn({ stream: false })).json()) as { replyText: string };
  assert.equal(data.replyText, 'Go left.');
});

test('hanging up cancels the provider request', { timeout: 10_000 }, async () => {
  const cancelled = new Promise<void>((resolve) => {
    mock.respond((_body, res) => {
      res.on('close', resolve);
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Hello. ' } }] })}\n\n`);
    });
  });
  const resp = await turn({ userMessage: 'Hi' });
  await resp.body!.cancel();
  await cancelled;
});

test('speaks through ElevenLabs without exposing the key, and explains refusals', async () => {
  assert.equal((await post('/api/speak', { text: 'Hi' })).status, 401, 'no key yet');
  await post('/api/save-env-key', { providerId: 'elevenlabs', apiKey: 'sk_eleven_test' });
  assert.match(await readFile(envPath, 'utf8'), /^ELEVENLABS_API_KEY=sk_eleven_test$/m);

  let seen: { url?: string; key?: unknown } = {};
  mock.respond((_body, res, req) => {
    seen = { url: req.url, key: req.headers['xi-api-key'] };
    res.writeHead(200, { 'Content-Type': 'audio/mpeg' });
    res.end('mp3-bytes');
  });
  const ok = await post('/api/speak', { text: 'Turn back.', voiceId: '../../v1/user' });
  assert.equal(ok.headers.get('content-type'), 'audio/mpeg');
  assert.equal(await ok.text(), 'mp3-bytes');
  assert.match(seen.url!, /^\/v1\/text-to-speech\/OZ0L6eISlOejga3XjDFt\/stream/);
  assert.equal(seen.key, 'sk_eleven_test');
  assert.equal(mock.requests[0].model_id, 'eleven_flash_v2_5');

  for (const [status, detail, expected] of [
    [401, { status: 'quota_exceeded', message: 'x' }, /credits have run out/],
    [402, { code: 'paid_plan_required', message: 'x' }, /paid plan/],
    [401, { status: 'invalid_api_key', message: 'x' }, /rejected the API key/],
  ] as const) {
    mock.respond((_body, res) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ detail }));
    });
    const data = (await (await post('/api/speak', { text: 'Hi' })).json()) as { error: string };
    assert.match(data.error, expected);
  }
});
