/** Every change that the dashboard can make, checked against the API. */
import { createHmac, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import {
  api,
  control,
  dashboardSecrets,
  expect,
  expectAccessible,
  signIn,
  stack,
  test,
} from './fixtures';

interface Delivery {
  id: string;
  status: string;
  replayCount: number;
}

interface Destination {
  id: string;
  name: string;
  circuit: { pausedAt: string | null };
}

const delivery = (id: string) => api<Delivery>(`/deliveries/${id}`);
const destination = async (id: string) => {
  const found = (await api<Destination[]>('/destinations')).find((row) => row.id === id);
  if (!found) throw new Error('No such destination');
  return found;
};

/** Values that were shown once, to look for where they must never be. */
const secrets: string[] = [];

const dialog = (page: Page) => page.getByRole('alertdialog');

test.beforeEach(async ({ page }) => {
  await signIn(page);
});

test('replay one dead delivery', async ({ page }) => {
  const { deliveryId } = stack().seed.replayOne;
  await page.goto(`/deliveries/${deliveryId}`);

  await page.getByRole('button', { name: 'Replay', exact: true }).click();

  await expect(page.getByText('Replayed. The delivery is pending again.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Replay', exact: true })).toHaveCount(0);
  expect(await delivery(deliveryId)).toMatchObject({ status: 'pending', replayCount: 1 });
});

test('a delivery that ran since the page was loaded is not replayed', async ({ page }) => {
  const { deliveryId } = stack().seed.stale;
  await page.goto(`/deliveries/${deliveryId}`);
  await expect(page.getByRole('button', { name: 'Replay', exact: true })).toBeVisible();
  await control(`/advance/${deliveryId}`);

  await page.getByRole('button', { name: 'Replay', exact: true }).click();

  await expect(page.getByRole('alert').filter({ hasText: 'the state has changed' })).toBeVisible();
  expect(await delivery(deliveryId)).toMatchObject({ status: 'dead', replayCount: 0 });
});

test('bulk replay previews, asks, and leaves out what died after the preview', async ({ page }) => {
  const { destinationId, deliveryIds } = stack().seed.bulk;
  const statuses = async (ids: string[]) =>
    Promise.all(ids.map(async (id) => (await delivery(id)).status));

  await page.goto('/deliveries?status=dead');
  await expect(page.getByText('To replay in bulk, apply at least one filter')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Preview bulk replay' })).toHaveCount(0);

  await page.goto(`/deliveries?status=dead&destinationId=${destinationId}`);
  await page.getByRole('button', { name: 'Preview bulk replay' }).click();
  await expect(dialog(page)).toContainText('The preview found 3 deliveries.');
  await expectAccessible(page, 'the bulk replay question');
  await dialog(page).getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog(page)).toHaveCount(0);
  expect(await statuses(deliveryIds)).toEqual(['dead', 'dead', 'dead']);

  await page.getByRole('button', { name: 'Preview bulk replay' }).click();
  await expect(dialog(page)).toContainText('3 deliveries');
  const late = await control<{ id: string }>('/late-death');
  await dialog(page).getByRole('button', { name: 'Replay 3 deliveries' }).click();

  await expect(page.getByText('Replayed 3 deliveries.')).toBeVisible();
  expect(await statuses(deliveryIds)).toEqual(['pending', 'pending', 'pending']);
  expect(await statuses([late.id])).toEqual(['dead']);
});

test('pause and resume ask first', async ({ page }) => {
  const { destinationId } = stack().seed.toPause;
  await page.goto('/destinations');

  await page.getByRole('button', { name: 'Pause To pause' }).click();
  await expect(dialog(page)).toContainText('Attempts already in progress finish.');
  await expectAccessible(page, 'the pause question');
  await dialog(page).getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog(page)).toHaveCount(0);
  expect((await destination(destinationId)).circuit.pausedAt).toBeNull();

  await page.getByRole('button', { name: 'Pause To pause' }).click();
  await dialog(page).getByRole('button', { name: 'Pause destination' }).click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Resume To pause' })).toBeVisible();
  expect((await destination(destinationId)).circuit.pausedAt).not.toBeNull();

  await page.getByRole('button', { name: 'Resume To pause' }).click();
  await expect(dialog(page)).toContainText('the circuit is closed');
  await expect(dialog(page)).toContainText('new 72 hours');
  await dialog(page).getByRole('button', { name: 'Resume destination' }).click();
  await expect(page.getByRole('button', { name: 'Pause To pause' })).toBeVisible();
  expect((await destination(destinationId)).circuit.pausedAt).toBeNull();
});

test('an action after the session has ended changes nothing', async ({ page, context }) => {
  const { destinationId } = stack().seed.toPause;
  await page.goto('/destinations');
  await page.getByRole('button', { name: 'Pause To pause' }).click();
  await context.clearCookies();

  await dialog(page).getByRole('button', { name: 'Pause destination' }).click();

  await expect(page).toHaveURL(/\/login$/);
  expect((await destination(destinationId)).circuit.pausedAt).toBeNull();
});

test('delete a route, after asking, and create it again once', async ({ page }) => {
  const { routeId } = stack().seed.routed;
  const routes = () => api<{ id: string; sourceId: string; destinationId: string }[]>('/routes');
  const before = (await routes()).find((route) => route.id === routeId);
  await page.goto('/routes');
  const button = page.getByRole('button', {
    name: 'Delete the route from Route to delete source to Route to delete',
  });

  await button.click();
  await dialog(page).getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog(page)).toHaveCount(0);
  expect((await routes()).map((route) => route.id)).toContain(routeId);
  await button.click();
  await expect(dialog(page)).toContainText('Deliveries that already exist are not changed.');
  await dialog(page).getByRole('button', { name: 'Delete route' }).click();
  // First: while a dialog is open, the page behind it is hidden from role queries, so
  // the button would count as gone before anything was deleted.
  await expect(dialog(page)).toHaveCount(0);
  await expect(button).toHaveCount(0);
  expect((await routes()).map((route) => route.id)).not.toContain(routeId);

  const form = page.getByRole('form', { name: 'New route' });
  const createAgain = async () => {
    await form.getByLabel('From source').selectOption(before?.sourceId ?? '');
    await form.getByLabel('To destination').selectOption(before?.destinationId ?? '');
    await form.getByRole('button', { name: 'Create route' }).click();
  };
  await createAgain();
  await expect(page.getByText('The route is created.')).toBeVisible();
  await createAgain();
  await expect(page.getByRole('alert').filter({ hasText: 'already exists' })).toBeVisible();
});

/** Nowhere that outlives the screen: not the address, cookies, storage or a reload. */
async function expectNotKept(page: Page, value: string) {
  expect(page.url()).not.toContain(value);
  const kept = await page.evaluate(() =>
    JSON.stringify([
      document.cookie,
      Object.entries(localStorage),
      Object.entries(sessionStorage),
      history.state as unknown,
    ]),
  );
  expect(kept).not.toContain(value);
  expect(JSON.stringify(await page.context().cookies())).not.toContain(value);
  await page.reload();
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  expect(await page.content()).not.toContain(value);
}

test('a new source shows its ingest URL once, and it works', async ({ page }) => {
  await page.goto('/sources');
  const form = page.getByRole('form', { name: 'New source' });
  const providerSecret = `e2e-typed-secret-${randomUUID()}`;
  await form.getByLabel('Name').fill('Made in the browser');
  await form.getByLabel('Signing secret (optional)').fill(providerSecret);
  await form.getByRole('button', { name: 'Create source' }).click();

  const shown = page.getByRole('textbox', { name: 'Ingest URL' });
  await expect(shown).toHaveValue(/\/i\/[A-Za-z0-9_-]{40,}$/);
  const ingestUrl = await shown.inputValue();
  secrets.push(providerSecret, new URL(ingestUrl).pathname.slice(3));
  // A second creation would replace a value that may not have been saved.
  await expect(form.getByRole('button', { name: 'Create source' })).toBeDisabled();
  await expect(form.getByLabel('Signing secret (optional)')).toHaveValue('');
  await expectAccessible(page, 'the ingest URL');

  const body = '{"from":"e2e"}';
  const received = await fetch(`${stack().apiUrl}${new URL(ingestUrl).pathname}`, {
    method: 'POST',
    headers: {
      'x-github-event': 'push',
      'x-github-delivery': randomUUID(),
      'x-hub-signature-256': `sha256=${createHmac('sha256', providerSecret).update(body).digest('hex')}`,
    },
    body,
  });
  expect(received.status).toBe(200);

  await page.getByRole('button', { name: 'I have saved it' }).click();
  await expect(shown).toHaveCount(0);
  await expectNotKept(page, ingestUrl);
  await expectNotKept(page, providerSecret);
});

test('a Stripe source gets its secret afterwards', async ({ page }) => {
  await page.goto('/sources');
  const form = page.getByRole('form', { name: 'New source' });
  await form.getByLabel('Name').fill('Stripe later');
  await form.getByLabel('Provider').selectOption('stripe');
  await form.getByRole('button', { name: 'Create source' }).click();
  await expect(page.getByRole('textbox', { name: 'Ingest URL' })).toBeVisible();
  secrets.push(
    (await page.getByRole('textbox', { name: 'Ingest URL' }).inputValue()).split('/i/')[1] ??
      'missing',
  );
  await page.getByRole('button', { name: 'I have saved it' }).click();
  const row = page.getByRole('row').filter({ hasText: 'Stripe later' });
  await expect(row).toContainText('Not set: webhooks are refused');

  const later = page.getByRole('form', { name: 'Set a source’s signing secret' });
  const secret = `whsec_e2e_${randomUUID()}`;
  secrets.push(secret);
  await later.getByLabel('Source').selectOption({ label: 'Stripe later' });
  await later.getByLabel('New signing secret').fill(secret);
  await later.getByRole('button', { name: 'Set secret' }).click();

  await expect(page.getByText('The signing secret is set.')).toBeVisible();
  await expect(row).toContainText('Set');
  await expect(row).not.toContainText('Not set');
  await expectNotKept(page, secret);
});

test('a new destination shows its signing secret once', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/destinations');
  const form = page.getByRole('form', { name: 'New destination' });
  await form.getByLabel('Name').fill('Made in the browser');
  await form.getByLabel('URL').fill('http://example.com/hook');
  await form.getByRole('button', { name: 'Create destination' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'url:' })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Signing secret' })).toHaveCount(0);

  await form.getByLabel('URL').fill('https://example.com/hook');
  await form.getByRole('button', { name: 'Create destination' }).click();
  const shown = page.getByRole('textbox', { name: 'Signing secret' });
  await expect(shown).toHaveValue(/^hlsec_/);
  const secret = await shown.inputValue();
  secrets.push(secret);
  await expectAccessible(page, 'the destination secret');
  await page.getByRole('button', { name: 'Copy' }).click();
  await expect(page.getByText('Copied.')).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(secret);
  // It survives the page rendering itself again after another action.
  await page.getByRole('button', { name: 'Pause To pause' }).click();
  await dialog(page).getByRole('button', { name: 'Pause destination' }).click();
  await expect(page.getByRole('button', { name: 'Resume To pause' })).toBeVisible();
  await expect(shown).toHaveValue(secret);

  await page.getByRole('button', { name: 'I have saved it' }).click();
  await expectNotKept(page, secret);
});

test('a new API key is shown once, works, cannot make keys, and can be revoked', async ({
  page,
}) => {
  await page.goto('/api-keys');
  const form = page.getByRole('form', { name: 'New API key' });
  await form.getByLabel('Name').fill('Browser script');
  await form.getByRole('button', { name: 'Create key' }).click();

  const shown = page.getByRole('textbox', { name: 'API key' });
  await expect(shown).toHaveValue(/^hlk_[A-Za-z0-9_-]{43}$/);
  const key = await shown.inputValue();
  secrets.push(key);
  await expect(form.getByRole('button', { name: 'Create key' })).toBeDisabled();
  await expectAccessible(page, 'the new API key');

  const withKey = (path: string, method = 'GET') =>
    fetch(`${stack().apiUrl}${path}`, {
      method,
      headers: { authorization: `Bearer ${key}` },
    }).then((response) => response.status);
  expect(await withKey('/sources')).toBe(200);
  expect(await withKey('/api-keys', 'POST')).toBe(403);

  await page.getByRole('button', { name: 'I have saved it' }).click();
  await expectNotKept(page, key);
  const row = page.getByRole('row').filter({ hasText: 'Browser script' });
  await expect(row).toContainText(key.slice(0, 12));
  await expect(row).not.toContainText('Never');

  await row.getByRole('button', { name: /^Revoke/ }).click();
  await expectAccessible(page, 'the revoke question');
  await dialog(page).getByRole('button', { name: 'Revoke key' }).click();

  await expect(row).toContainText('Revoked');
  await expect(row.getByRole('button')).toHaveCount(0);
  expect(await withKey('/sources')).toBe(401);
});

// Last, after every value above has passed through the server.
test('the dashboard’s log holds none of the secrets', () => {
  const log = readFileSync(process.env['E2E_DASHBOARD_LOG'] ?? '', 'utf8');

  expect(secrets.length).toBeGreaterThanOrEqual(5);
  for (const value of [...secrets, ...dashboardSecrets(), stack().apiKey])
    expect(log).not.toContain(value);
});
