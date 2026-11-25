import http from 'node:http';
import type { AddressInfo } from 'node:net';

export interface ReceivedRequest {
  method: string;
  path: string;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}

export type Respond = (response: http.ServerResponse, request: ReceivedRequest) => void;

const ok: Respond = (response) => {
  response.writeHead(200).end('ok');
};

/** A local destination for tests. It records every complete request. */
export async function startReceiver(respond: Respond = ok) {
  const requests: ReceivedRequest[] = [];
  let current = respond;
  const server = http.createServer((incoming, response) => {
    const chunks: Buffer[] = [];
    incoming.on('data', (chunk: Buffer) => chunks.push(chunk));
    incoming.on('end', () => {
      const request = {
        method: incoming.method ?? '',
        path: incoming.url ?? '',
        headers: incoming.headers,
        body: Buffer.concat(chunks),
      };
      requests.push(request);
      current(response, request);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;

  return {
    port,
    /** The `ip:port` entry for DELIVERY_ALLOWED_PRIVATE_TARGETS. */
    target: `127.0.0.1:${String(port)}`,
    url: `http://127.0.0.1:${String(port)}/hook`,
    requests,
    respondWith: (next: Respond) => {
      current = next;
    },
    close: async () => {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
