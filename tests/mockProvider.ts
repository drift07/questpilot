import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export type RequestBody = Record<string, unknown> & {
  messages: Array<{ role: string; content: unknown }>;
};
export type Handler = (body: RequestBody, res: ServerResponse, req: IncomingMessage) => void;

/** A local stand-in for an OpenAI-compatible provider that records every request. */
export async function startMockProvider() {
  const requests: RequestBody[] = [];
  let handler: Handler = (_body, res) => res.end();

  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw) as RequestBody;
    requests.push(body);
    handler(body, res, req);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

  return {
    baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
    requests,
    respond(next: Handler) {
      requests.length = 0;
      handler = next;
    },
    close() {
      server.closeAllConnections();
      server.close();
    },
  };
}

export function reject(res: ServerResponse, status: number, error: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error }));
}

export function reply(res: ServerResponse, message: unknown, finish_reason = 'stop') {
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ choices: [{ message, finish_reason }] }));
}

export function streamDeltas(res: ServerResponse, deltas: unknown[]) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  res.write(': PROCESSING\n\n');
  for (const delta of deltas) res.write(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`);
  res.end('data: [DONE]\n\n');
}
