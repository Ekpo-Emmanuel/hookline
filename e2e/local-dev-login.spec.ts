/**
 * The local development sign-in on a second production dashboard that has it on and has
 * no GitHub settings. The dashboard of the other files has it off.
 */
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { connect } from 'node:net';
import { createRequire } from 'node:module';
import { startDashboard } from './dashboard';
import { expect, expectAccessible, stack, test } from './fixtures';

const PORT = 3102;
const HOST = `127.0.0.1:${String(PORT)}`;
const BASE = `http://${HOST}`;
const SESSION_COOKIE = '__Secure-hookline.session_token';

let dashboard: Awaited<ReturnType<typeof startDashboard>>;
/** The little of pg that is used here. The package belongs to the dashboard. */
interface Client {
  connect(): Promise<void>;
  end(): Promise<void>;
  query(text: string): Promise<{ rows: { n: number }[] }>;
}
let database: Client;

test.beforeAll(async () => {
  dashboard = await startDashboard({
    port: PORT,
    logName: 'dev-login.log',
    env: {
      HOOKLINE_API_URL: stack().apiUrl,
      DASHBOARD_TOKEN_PRIVATE_KEY: stack().dashboardPrivateKey,
      AUTH_DATABASE_URL: stack().authDatabaseUrl,
      BETTER_AUTH_SECRET: randomBytes(32).toString('base64url'),
      BETTER_AUTH_URL: BASE,
      LOCAL_ONLY_DEV_LOGIN: 'enabled',
      GITHUB_CLIENT_ID: '',
      GITHUB_CLIENT_SECRET: '',
      ALLOWED_GITHUB_IDS: '',
      QUEUE_PREFIX: `hookline-test-e2e-${randomBytes(6).toString('hex')}`,
    },
  });
  const pg = createRequire(new URL('../apps/web/package.json', import.meta.url))('pg') as {
    Client: new (options: { connectionString: string }) => Client;
  };
  database = new pg.Client({ connectionString: stack().authDatabaseUrl });
  await database.connect();
});

test.afterAll(async () => {
  await database.end();
  await dashboard.stop();
});

const count = async (table: 'users' | 'accounts' | 'sessions') =>
  (await database.query(`SELECT count(*)::int AS n FROM auth.${table}`)).rows[0]?.n;

test('the page says what the sign-in is, and signs the local developer in and out', async ({
  page,
}) => {
  const users = await count('users');
  const sessions = await count('sessions');
  await page.goto(`${BASE}/login`);
  await expect(page.getByRole('heading', { name: 'Local development sign-in' })).toBeVisible();
  await expect(page.getByText('No password.', { exact: false })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sign in with GitHub' })).toHaveCount(0);
  await expectAccessible(page, 'the local sign-in page, light');
  await page.getByRole('button', { name: 'Toggle dark mode' }).click();
  await expectAccessible(page, 'the local sign-in page, dark');

  await page.getByRole('button', { name: 'Sign in as local developer' }).click();

  await expect(page.getByRole('heading', { name: 'Overview', level: 1 })).toBeVisible();
  await expect(page.getByText('Local developer session')).toBeVisible();
  await expectAccessible(page, 'the overview with the label');
  // Its own workspace: none of the owner's data.
  await page.goto(`${BASE}/destinations`);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(page.getByText('Local developer session')).toBeVisible();
  await expect(page.getByText('Always fails')).toHaveCount(0);
  expect(await count('users')).toBe(users);

  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(`${BASE}/login`);
  expect(await count('sessions')).toBe(sessions);
});

test('a dashboard with the setting off shows no such sign-in', async ({ page }) => {
  await page.goto('/login');

  await expect(page.getByRole('button', { name: 'Sign in with GitHub' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sign in as local developer' })).toHaveCount(0);
  await expect(page.getByText('Local development sign-in')).toHaveCount(0);
});

/**
 * Posts the sign-in form without a browser, as anyone could, with whatever headers.
 * Both dashboards run the same build, so the form's action has the same ID on both.
 */
async function post(port: number, headers: Record<string, string>) {
  const html = await (await fetch(`${BASE}/login`)).text();
  const field = /name="(\$ACTION_ID_[0-9a-f]+)"/.exec(html)?.[1];
  if (!field) throw new Error('The form has no action field');
  const boundary = `----e2e${randomBytes(8).toString('hex')}`;
  const body = `--${boundary}\r\nContent-Disposition: form-data; name="${field}"\r\n\r\n\r\n--${boundary}--\r\n`;
  return new Promise<{ status: number; cookies: string[] }>((resolve, reject) => {
    const sent = httpRequest(
      {
        host: '127.0.0.1',
        port,
        path: '/login',
        method: 'POST',
        // node:http sends the Host header given here, which fetch would not.
        headers: {
          ...headers,
          'content-type': `multipart/form-data; boundary=${boundary}`,
          'content-length': String(Buffer.byteLength(body)),
        },
      },
      (response) => {
        response.resume();
        response.on('end', () => {
          resolve({
            status: response.statusCode ?? 0,
            cookies: response.headers['set-cookie'] ?? [],
          });
        });
      },
    );
    sent.on('error', reject);
    sent.end(body);
  });
}

const signedIn = (cookies: string[]) =>
  cookies.some((cookie) => cookie.startsWith(`${SESSION_COOKIE}=`));

const GOOD = { host: HOST, origin: BASE };
const EVIL = `hookline.example.com:${String(PORT)}`;

test('the form works without a browser when its headers are local', async () => {
  const before = (await count('sessions')) ?? 0;

  const answer = await post(PORT, GOOD);

  expect(answer.status).toBe(303);
  expect(signedIn(answer.cookies)).toBe(true);
  expect(await count('sessions')).toBe(before + 1);
});

/**
 * Next.js compares Origin with X-Forwarded-Host, or with Host. In each of these the two
 * agree or Next.js does not look, so it runs the action, and Hookline's own check has to
 * refuse. The log shows that it did.
 */
const REFUSED_BY_HOOKLINE: [string, Record<string, string>, string][] = [
  // A name that was pointed at this machine: the page's own origin, and its Host.
  ['a name pointed at this machine', { host: EVIL, origin: `http://${EVIL}` }, 'host'],
  [
    'a proxy that forwards a public host',
    { ...GOOD, 'x-forwarded-host': EVIL, origin: `http://${EVIL}` },
    'x-forwarded-host',
  ],
  ['a public X-Original-Host', { ...GOOD, 'x-original-host': EVIL }, 'x-original-host'],
  ['a public X-Host', { ...GOOD, 'x-host': EVIL }, 'x-host'],
  ['a public X-Forwarded-Server', { ...GOOD, 'x-forwarded-server': EVIL }, 'x-forwarded-server'],
  ['a public Forwarded host', { ...GOOD, forwarded: `for=192.0.2.1;host=${EVIL}` }, 'forwarded'],
  ['no Origin', { host: HOST }, 'origin'],
  [
    'another local name as Origin',
    { host: `localhost:${String(PORT)}`, origin: `http://localhost:${String(PORT)}` },
    'origin',
  ],
];

for (const [name, headers, reason] of REFUSED_BY_HOOKLINE) {
  test(`the running server refuses ${name}`, async () => {
    const sessions = await count('sessions');
    const refusals = () =>
      readFileSync(dashboard.logFile, 'utf8').split(
        `local development sign-in refused: ${reason}\n`,
      ).length;
    const before = refusals();

    const answer = await post(PORT, headers);

    expect(signedIn(answer.cookies)).toBe(false);
    expect(await count('sessions')).toBe(sessions);
    await expect.poll(refusals).toBeGreaterThan(before);
  });
}

/**
 * The same form, written by hand onto a socket, so that it can carry a header twice.
 * node:http refuses to send two Host headers.
 */
async function postRaw(port: number, lines: string[]) {
  const html = await (await fetch(`${BASE}/login`)).text();
  const field = /name="(\$ACTION_ID_[0-9a-f]+)"/.exec(html)?.[1];
  if (!field) throw new Error('The form has no action field');
  const boundary = `----e2e${randomBytes(8).toString('hex')}`;
  const body = `--${boundary}\r\nContent-Disposition: form-data; name="${field}"\r\n\r\n\r\n--${boundary}--\r\n`;
  const head = [
    'POST /login HTTP/1.1',
    ...lines,
    `Content-Type: multipart/form-data; boundary=${boundary}`,
    `Content-Length: ${String(Buffer.byteLength(body))}`,
    'Connection: close',
    '',
    '',
  ].join('\r\n');
  return new Promise<{ status: number; cookies: string[] }>((resolve, reject) => {
    let text = '';
    const socket = connect(port, '127.0.0.1', () => socket.write(head + body));
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => {
      text += chunk;
    });
    socket.on('error', reject);
    socket.on('close', () => {
      const answer = text.split('\r\n\r\n')[0] ?? '';
      resolve({
        status: Number(/^HTTP\/1\.1 (\d+)/.exec(answer)?.[1] ?? 0),
        cookies: answer
          .split('\r\n')
          .filter((line) => /^set-cookie:/i.test(line))
          .map((line) => line.slice('set-cookie:'.length).trim()),
      });
    });
  });
}

/**
 * Two Host headers. Node's HTTP server keeps the first and silently drops the rest, so
 * the dashboard never sees a second one: the check judges the first alone. A request
 * whose first Host is public is refused; one whose first is local is not, whatever
 * follows. The second test records that limit, so that a change in it shows up here. It
 * does not matter while nothing sits in front of the dashboard (the port is on
 * 127.0.0.1 only), but a proxy that reads the other Host would see it differently.
 */
test('two Host headers, a public one first, get no session', async () => {
  const sessions = await count('sessions');
  const refusals = () =>
    readFileSync(dashboard.logFile, 'utf8').split('local development sign-in refused: host\n')
      .length;
  const before = refusals();

  const answer = await postRaw(PORT, [`Host: ${EVIL}`, `Host: ${HOST}`, `Origin: http://${EVIL}`]);

  expect(signedIn(answer.cookies)).toBe(false);
  expect(await count('sessions')).toBe(sessions);
  await expect.poll(refusals).toBeGreaterThan(before);
});

test('two Host headers, a local one first, are read as that one alone (a known limit)', async () => {
  for (const second of [EVIL, HOST]) {
    const before = (await count('sessions')) ?? 0;

    const answer = await postRaw(PORT, [`Host: ${HOST}`, `Host: ${second}`, `Origin: ${BASE}`]);

    expect(signedIn(answer.cookies)).toBe(true);
    expect(await count('sessions')).toBe(before + 1);
  }
});

test("another site's Origin gets no session", async () => {
  const sessions = await count('sessions');

  const answer = await post(PORT, { ...GOOD, origin: 'https://evil.example.com' });

  expect(signedIn(answer.cookies)).toBe(false);
  expect(await count('sessions')).toBe(sessions);
});

test('a dashboard with the setting off gives no session for the same form', async () => {
  const sessions = await count('sessions');

  const answer = await post(3101, { host: '127.0.0.1:3101', origin: 'http://127.0.0.1:3101' });

  expect(signedIn(answer.cookies)).toBe(false);
  expect(await count('sessions')).toBe(sessions);
});

test('startup warned that anyone can sign in', () => {
  const log = readFileSync(dashboard.logFile, 'utf8');

  expect(log).toContain('LOCAL-ONLY ALLOWANCE ENABLED: LOCAL_ONLY_DEV_LOGIN');
  expect(log).toContain('WITHOUT A PASSWORD');
});
