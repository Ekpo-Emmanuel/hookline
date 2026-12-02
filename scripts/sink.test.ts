import { request, type IncomingHttpHeaders } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CONTROL_HEADER, CONTROL_VALUE, startSink, type SinkState } from './sink.mjs';

let sink: Awaited<ReturnType<typeof startSink>>;

beforeAll(async () => {
  sink = await startSink({ host: '127.0.0.1', deliveryPort: 0, controlPort: 0 });
});

afterAll(async () => {
  await sink.stop();
});

interface Answer {
  status: number;
  body: string;
}

/** A request with exactly the headers given, Host included. */
function send(
  port: number,
  method: string,
  path: string,
  headers: IncomingHttpHeaders,
  body = '',
): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const outgoing = request({ host: '127.0.0.1', port, method, path, headers }, (response) => {
      let text = '';
      response.setEncoding('utf8');
      response.on('data', (chunk: string) => (text += chunk));
      response.on('end', () => {
        resolve({ status: response.statusCode ?? 0, body: text });
      });
    });
    outgoing.on('error', reject);
    outgoing.end(body);
  });
}

const control = () => sink.ports.control;
const good = () => ({ host: `127.0.0.1:${String(control())}`, [CONTROL_HEADER]: CONTROL_VALUE });
const deliver = (headers: IncomingHttpHeaders = {}, body = '{"n":1}') =>
  send(sink.ports.delivery, 'POST', '/hook', { 'x-hookline-delivery-id': 'abc', ...headers }, body);
const state = async () =>
  JSON.parse((await send(control(), 'GET', '/state', good())).body) as SinkState;
const setMode = (mode: string, headers: IncomingHttpHeaders = good()) =>
  send(control(), 'POST', '/mode', headers, JSON.stringify({ mode }));

describe('the delivery port', () => {
  it('answers 200 while succeeding, and keeps what it received', async () => {
    await send(control(), 'POST', '/reset', good());

    const answer = await deliver();

    expect(answer.status).toBe(200);
    const seen = await state();
    expect(seen.received).toBe(1);
    expect(seen.recent[0]).toMatchObject({ deliveryId: 'abc', bytes: 7, answered: 200 });
  });

  it('answers 500 once it is set to fail, and 200 again after it is set to succeed', async () => {
    expect((await setMode('fail')).status).toBe(200);
    expect((await deliver()).status).toBe(500);
    expect((await state()).recent[0]?.answered).toBe(500);

    expect((await setMode('succeed')).status).toBe(200);
    expect((await deliver()).status).toBe(200);
  });

  it('answers 500 on /fail whatever the switch says, and says so in what it kept', async () => {
    await send(control(), 'POST', '/reset', good());
    expect((await setMode('succeed')).status).toBe(200);

    const answer = await send(
      sink.ports.delivery,
      'POST',
      '/fail',
      { 'x-hookline-delivery-id': 'f' },
      '{}',
    );

    expect(answer.status).toBe(500);
    expect((await state()).recent[0]).toMatchObject({ deliveryId: 'f', answered: 500 });
    // Another path that only starts the same way is not caught by it.
    expect((await send(sink.ports.delivery, 'POST', '/failure', {}, '{}')).status).toBe(200);
    expect((await send(sink.ports.delivery, 'POST', '/fail?x=1', {}, '{}')).status).toBe(500);
  });

  it('takes any path and method, and checks no credential', async () => {
    const answer = await send(sink.ports.delivery, 'PUT', '/anything/at/all', {});
    expect(answer.status).toBe(200);
  });

  it('keeps at most 100 recent deliveries', async () => {
    for (let i = 0; i < 105; i++) await deliver();
    expect((await state()).recent).toHaveLength(100);
  });
});

describe('the control port', () => {
  it('works with a loopback Host and the header', async () => {
    expect((await send(control(), 'GET', '/state', good())).status).toBe(200);
  });

  it.each([
    ['a public name', 'hookline.example.com'],
    ['a public name on the right port', 'hookline.example.com:PORT'],
    ['another loopback port', '127.0.0.1:1'],
    ['no port', '127.0.0.1'],
    ['localhost with a trailing dot', 'localhost.:PORT'],
    ['an address that is not loopback', '192.168.1.4:PORT'],
  ])('refuses %s as Host, the header being there', async (_name, host) => {
    const headers = {
      host: host.replace('PORT', String(control())),
      [CONTROL_HEADER]: CONTROL_VALUE,
    };
    const before = (await state()).mode;

    const answer = await setMode('fail', headers);

    expect(answer.status).toBe(403);
    expect(answer.body).toContain('host');
    expect((await state()).mode).toBe(before);
  });

  it.each([
    ['no header', undefined],
    ['the wrong value', 'yes'],
    ['an empty value', ''],
  ])('refuses %s, the Host being right', async (_name, value) => {
    const headers: IncomingHttpHeaders = { host: good().host };
    if (value !== undefined) headers[CONTROL_HEADER] = value;

    const answer = await setMode('fail', headers);

    expect(answer.status).toBe(403);
    expect((await state()).mode).toBe('succeed');
  });

  it('refuses a request from a web page: it sends an Origin and no header', async () => {
    const answer = await setMode('fail', { host: good().host, origin: 'https://evil.example.com' });
    expect(answer.status).toBe(403);
    expect((await state()).mode).toBe('succeed');
  });

  it('sets no CORS header, so that a browser never sends the custom header across sites', async () => {
    const preflight = await new Promise<IncomingHttpHeaders>((resolve, reject) => {
      const outgoing = request(
        {
          host: '127.0.0.1',
          port: control(),
          method: 'OPTIONS',
          path: '/mode',
          headers: { ...good(), origin: 'https://evil.example.com' },
        },
        (response) => {
          response.resume();
          resolve(response.headers);
        },
      );
      outgoing.on('error', reject);
      outgoing.end();
    });

    expect(Object.keys(preflight).filter((name) => name.startsWith('access-control'))).toEqual([]);
  });

  it.each(['', 'fail please', '{"mode":"explode"}', '{"mode":1}', '[]'])(
    'refuses the mode %j',
    async (body) => {
      const answer = await send(control(), 'POST', '/mode', good(), body);
      expect(answer.status).toBe(400);
      expect((await state()).mode).toBe('succeed');
    },
  );

  it('refuses a large body and an unknown path', async () => {
    expect((await send(control(), 'POST', '/mode', good(), 'x'.repeat(2000))).status).toBe(413);
    expect((await send(control(), 'GET', '/nothing', good())).status).toBe(404);
    expect((await send(control(), 'DELETE', '/state', good())).status).toBe(404);
  });

  it('is not the delivery port', async () => {
    const wrongPort = await send(sink.ports.delivery, 'POST', '/mode', good(), '{"mode":"fail"}');
    // It was taken as a delivery, and changed nothing.
    expect(wrongPort.status).toBe(200);
    expect((await state()).mode).toBe('succeed');
  });
});

describe('a published port that differs from the bound one', () => {
  it('judges Host by the published port', async () => {
    const other = await startSink({
      host: '127.0.0.1',
      deliveryPort: 0,
      controlPort: 0,
      publishedControlPort: 4001,
    });
    const headers = (host: string) => ({ host, [CONTROL_HEADER]: CONTROL_VALUE });
    try {
      expect(
        (await send(other.ports.control, 'GET', '/state', headers('127.0.0.1:4001'))).status,
      ).toBe(200);
      expect(
        (
          await send(
            other.ports.control,
            'GET',
            '/state',
            headers(`127.0.0.1:${String(other.ports.control)}`),
          )
        ).status,
      ).toBe(403);
    } finally {
      await other.stop();
    }
  });
});
