/**
 * A local receiver for trying Hookline out: it takes deliveries on one port and has a
 * switch, on a second port, that makes it fail or succeed. With the switch on `fail`,
 * retries, the dead-letter queue, replay and the circuit breaker can be watched.
 *
 * For local use only. The delivery port checks nothing: a destination is where anyone
 * may post. The control port is the one that changes behavior, so it answers only
 * requests whose Host is loopback (a name pointed at this machine is refused) and that
 * carry a custom header (a web page on another site cannot send one without a
 * preflight, which this server never allows).
 *
 *   node scripts/sink.mjs
 *
 * Settings: SINK_DELIVERY_PORT (4000), SINK_CONTROL_PORT (4001),
 * SINK_CONTROL_PUBLISHED_PORT (the port that the control port is reached on from the
 * host, 4001), SINK_HOST (0.0.0.0).
 */
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';

export const CONTROL_HEADER = 'x-hookline-sink';
export const CONTROL_VALUE = 'control';
const MODES = ['succeed', 'fail'];
const KEEP_RECENT = 100;
const MAX_CONTROL_BODY = 1024;
// Enough to read what a webhook carries, without letting one request fill memory.
const MAX_DELIVERY_BYTES = 1024 * 1024;

/** The state, and the two request handlers over it. */
export function createSink({ publishedControlPort }) {
  const state = { mode: 'succeed', received: 0, recent: [] };
  // The port that the host reaches the control port on. Set once the port is bound,
  // when it was not given.
  const config = { publishedControlPort };
  const allowedHosts = () =>
    new Set(
      ['localhost', '127.0.0.1', '[::1]'].map((name) => `${name}:${config.publishedControlPort}`),
    );

  const deliver = (request, response) => {
    let bytes = 0;
    let tooBig = false;
    request.on('data', (chunk) => {
      bytes += chunk.length;
      if (bytes > MAX_DELIVERY_BYTES) tooBig = true;
    });
    request.on('end', () => {
      // /fail is for the demo: it never succeeds, so that retries show without a switch.
      const failing = state.mode === 'fail' || (request.url ?? '').split('?')[0] === '/fail';
      const status = failing ? 500 : 200;
      state.received += 1;
      state.recent.unshift({
        at: new Date().toISOString(),
        method: request.method,
        deliveryId: String(request.headers['x-hookline-delivery-id'] ?? ''),
        bytes,
        answered: tooBig ? 413 : status,
      });
      state.recent.length = Math.min(state.recent.length, KEEP_RECENT);
      response.writeHead(tooBig ? 413 : status, { 'content-type': 'text/plain' });
      response.end(failing ? 'the sink is set to fail\n' : 'ok\n');
    });
  };

  const json = (response, status, body) => {
    response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    response.end(`${JSON.stringify(body)}\n`);
  };

  const control = (request, response) => {
    // Without a Host that is loopback, a name that someone pointed at this machine could
    // reach this from a web page (DNS rebinding).
    if (!allowedHosts().has(request.headers.host ?? ''))
      return json(response, 403, { error: 'host' });
    if (request.headers[CONTROL_HEADER] !== CONTROL_VALUE) {
      return json(response, 403, { error: `send the header ${CONTROL_HEADER}: ${CONTROL_VALUE}` });
    }
    const path = (request.url ?? '').split('?')[0];
    if (request.method === 'GET' && path === '/state') return json(response, 200, state);
    if (request.method !== 'POST' || (path !== '/mode' && path !== '/reset')) {
      return json(response, 404, { error: 'not found' });
    }
    const chunks = [];
    let size = 0;
    request.on('data', (chunk) => {
      size += chunk.length;
      if (size <= MAX_CONTROL_BODY) chunks.push(chunk);
    });
    request.on('end', () => {
      if (size > MAX_CONTROL_BODY) return json(response, 413, { error: 'too large' });
      if (path === '/reset') {
        state.received = 0;
        state.recent = [];
        return json(response, 200, state);
      }
      let mode;
      try {
        mode = JSON.parse(Buffer.concat(chunks).toString('utf8')).mode;
      } catch {
        mode = undefined;
      }
      if (!MODES.includes(mode))
        return json(response, 400, { error: `mode is one of ${MODES.join(', ')}` });
      state.mode = mode;
      return json(response, 200, state);
    });
  };

  return { state, config, deliver, control };
}

/** Listens on both ports. Resolves with what was bound, and a way to stop. */
export async function startSink({
  host = '0.0.0.0',
  deliveryPort = 4000,
  controlPort = 4001,
  publishedControlPort,
} = {}) {
  const sink = createSink({ publishedControlPort });
  const deliveryServer = createServer(sink.deliver);
  const controlServer = createServer(sink.control);
  const listen = (server, port) =>
    new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, () => resolve(server.address().port));
    });
  const ports = {
    delivery: await listen(deliveryServer, deliveryPort),
    control: await listen(controlServer, controlPort),
  };
  sink.config.publishedControlPort ??= ports.control;
  const stop = () =>
    Promise.all(
      [deliveryServer, controlServer].map(
        (server) =>
          new Promise((resolve) => {
            server.close(resolve);
            server.closeAllConnections();
          }),
      ),
    );
  return { ...sink, ports, stop };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const number = (name, fallback) => Number(process.env[name] ?? fallback);
  const sink = await startSink({
    host: process.env.SINK_HOST ?? '0.0.0.0',
    deliveryPort: number('SINK_DELIVERY_PORT', 4000),
    controlPort: number('SINK_CONTROL_PORT', 4001),
    publishedControlPort: number('SINK_CONTROL_PUBLISHED_PORT', 4001),
  });
  console.log(
    `sink: taking deliveries on ${sink.ports.delivery}, control on ${sink.ports.control}`,
  );
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => void sink.stop().then(() => process.exit(0)));
  }
}
