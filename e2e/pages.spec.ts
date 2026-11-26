/** Login, the policy, untrusted data, and axe-core on the main pages. */
import { api, expect, expectAccessible, signIn, stack, test } from './fixtures';

test('the policy check itself catches a violation', async ({ page, problems }) => {
  await page.goto('/login');

  await page.evaluate(() => {
    const style = document.createElement('style');
    style.textContent = 'body { outline: 1px solid red }';
    document.head.append(style);
  });

  await expect.poll(() => problems.join('\n')).toContain('style-src-elem');
  problems.length = 0;
});

test('nothing is shown without a session', async ({ page, baseURL }) => {
  for (const path of ['/', '/events', '/deliveries?status=dead', '/sources']) {
    await page.goto(path);
    await expect(page).toHaveURL(/\/login$/);
  }
  // Sent from here: a browser refuses to store a __Host- cookie for an http address.
  const forged = `v1.${String(Math.floor(Date.now() / 1000) + 600)}.${'a'.repeat(43)}`;
  const response = await fetch(`${baseURL ?? ''}/destinations`, {
    headers: { cookie: `__Host-hookline_session=${forged}` },
    redirect: 'manual',
  });
  expect(response.status).toBe(307);
  expect(response.headers.get('location')).toBe('/login');
});

test('sign in and out, with the theme switched after client navigations', async ({ page }) => {
  await page.goto('/login');
  await page.getByLabel('Password').fill('not-the-password-at-all');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('Wrong password')).toBeVisible();

  await signIn(page);
  await expect(page.locator('html')).toHaveClass(/\blight\b/);
  // A policy violation here would mean that something styles the page with the nonce of
  // a later request than the document's.
  const toggle = page.getByRole('button', { name: 'Toggle dark mode' });
  await toggle.click();
  await expect(page.locator('html')).toHaveClass(/\bdark\b/);
  await page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name: 'Events' })
    .click();
  await expect(page.getByRole('heading', { name: 'Events', level: 1 })).toBeVisible();
  await toggle.click();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/login$/);
  await toggle.click();
  await expect(page.locator('html')).toHaveClass(/\bdark\b/);
});

test('hostile data stays text', async ({ page }) => {
  await signIn(page);
  await page.goto('/events');
  await page.getByRole('row').filter({ hasText: stack().seed.hostile }).getByRole('link').click();
  await expect(page.getByRole('heading', { level: 1 })).toContainText(stack().seed.hostile);
  await expect(page.getByRole('group').filter({ hasText: 'Show signature' })).not.toHaveAttribute(
    'open',
  );
  await page.getByRole('row').filter({ hasText: 'delivered' }).getByRole('link').click();
  await expect(page.getByText('Start of the response body')).toBeVisible();

  expect(await page.evaluate(() => (window as { __pwned?: number }).__pwned)).toBeUndefined();
  await expect(page.locator('main img, main [onerror]')).toHaveCount(0);
});

for (const theme of ['light', 'dark'] as const) {
  test(`the main pages pass axe-core in the ${theme} theme`, async ({ page }) => {
    await page.addInitScript((value) => {
      localStorage.setItem('theme', value);
    }, theme);

    await page.goto('/login');
    await expectAccessible(page, 'login');
    await page.getByLabel('Password').fill('not-the-password-at-all');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByText('Wrong password')).toBeVisible();
    await expectAccessible(page, 'login with an error');
    await signIn(page);
    await expect(page.locator('html')).toHaveClass(new RegExp(`\\b${theme}\\b`));

    const events = await api<{ items: { id: string }[] }>('/events?limit=1');
    const delivered = await api<{ items: { id: string }[] }>(
      '/deliveries?status=delivered&limit=1',
    );
    const dead = await api<{ items: { id: string }[] }>('/deliveries?status=dead&limit=1');
    const paths = [
      '/',
      '/events',
      `/events/${events.items[0]?.id ?? ''}`,
      '/deliveries',
      `/deliveries?status=dead&destinationId=${stack().seed.bulk.destinationId}`,
      `/deliveries/${delivered.items[0]?.id ?? ''}`,
      `/deliveries/${dead.items[0]?.id ?? ''}`,
      '/destinations',
      '/sources',
      '/routes',
      '/events?eventType=nothing-has-this-type',
      '/deliveries/not-an-id',
    ];
    for (const path of paths) {
      await page.goto(path);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await expectAccessible(page, path);
    }
  });
}

test('the main pages do not scroll sideways on a phone', async ({ page }) => {
  await signIn(page);
  await page.setViewportSize({ width: 375, height: 812 });
  for (const path of ['/', '/events', '/deliveries', '/destinations', '/sources', '/routes']) {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow, path).toBe(0);
  }
});
