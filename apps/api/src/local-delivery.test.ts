/** The delivery allowance, as the API applies it when a destination is made. */
import { Logger } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { startTestApp } from './test-app.js';

type App = Awaited<ReturnType<typeof startTestApp>>;

const LOCAL = { PUBLIC_BASE_URL: 'http://localhost:3000' };
let off: App;
let on: App;
let warningsOff: string[];
let warningsOn: string[];

async function start(env: NodeJS.ProcessEnv) {
  const warned = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  try {
    const app = await startTestApp(env);
    const messages = warned.mock.calls
      .map(([message]) => String(message))
      .filter((message) => message.includes('LOCAL-ONLY ALLOWANCE'));
    return { app, messages };
  } finally {
    warned.mockRestore();
  }
}

beforeAll(async () => {
  const first = await start({ ...LOCAL, NODE_ENV: 'production' });
  [off, warningsOff] = [first.app, first.messages];
  const second = await start({
    ...LOCAL,
    NODE_ENV: 'production',
    LOCAL_ONLY_DELIVERY_HOSTS: 'sink:4000',
  });
  [on, warningsOn] = [second.app, second.messages];
});

afterAll(async () => {
  await off.stop();
  await on.stop();
});

const make = async (app: App, url: string) =>
  (await app.call('POST', '/destinations', { name: 'd', url })).status;

describe('a destination on a local name', () => {
  it('is refused by default', async () => {
    expect(await make(off, 'http://sink:4000/hook')).toBe(400);
  });

  it('is accepted for exactly the listed name and port', async () => {
    expect(await make(on, 'http://sink:4000/hook')).toBe(201);
    for (const url of ['http://sink:4001/', 'http://postgres:5432/', 'http://127.0.0.1:4000/']) {
      expect(await make(on, url), url).toBe(400);
    }
  });

  it('is announced loudly at startup, and only then', () => {
    expect(warningsOff).toEqual([]);
    expect(warningsOn).toHaveLength(1);
    expect(warningsOn[0]).toContain('sink:4000');
  });

  it('cannot be allowed by an API whose public address is not local', async () => {
    await expect(startTestApp({ LOCAL_ONLY_DELIVERY_HOSTS: 'sink:4000' })).rejects.toThrow(
      'PUBLIC_BASE_URL must be on',
    );
  });
});
