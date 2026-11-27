/** Signing in, the policy, untrusted data, and axe-core on the main pages. */
import { api, expect, expectAccessible, signIn, stack, test, trySignIn } from './fixtures';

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
  // A made-up cookie gets past the proxy, which does not judge it. The page does, and
  // because pages stream, the refusal comes inside a 200.
  const response = await fetch(`${baseURL ?? ''}/destinations`, {
    headers: { cookie: '__Secure-hookline.session_token=made-up.signature' },
    redirect: 'manual',
  });
  const body = await response.text();
  expect(body).not.toContain('Always fails');
  expect(body).not.toContain(stack().seed.bulk.destinationId);
});

for (const person of ['unlisted', 'unverified'] as const) {
  test(`the ${person} GitHub account is turned away`, async ({ page, context }) => {
    await trySignIn(page, person);

    await expect(page).toHaveURL(/\/login\?error=/);
    await expect(page.getByRole('alert').filter({ hasText: 'did not succeed' })).toBeVisible();
    expect((await context.cookies()).map((cookie) => cookie.name)).not.toContain(
      '__Secure-hookline.session_token',
    );
    await page.goto('/events');
    await expect(page).toHaveURL(/\/login$/);
  });
}

test('another user gets an empty workspace of their own', async ({ page }) => {
  // The owner first, whose workspace holds the seeded data.
  await signIn(page);
  await page.goto('/destinations');
  await expect(page.getByRole('cell', { name: 'Always fails' }).first()).toBeVisible();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/login$/);

  await signIn(page, 'second');

  for (const path of ['/destinations', '/sources', '/routes', '/events', '/deliveries']) {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.getByRole('status').filter({ hasText: /^Loading$/ })).toHaveCount(0);
    await expect(page.getByText('Always fails')).toHaveCount(0);
  }
  await page.goto(`/deliveries/${stack().seed.replayOne.deliveryId}`);
  await expect(page.getByText('Not found').first()).toBeVisible();
});

test('signing out ends the session, even for a copy of its cookie', async ({ page, context }) => {
  await signIn(page);
  const copied = await context.cookies();

  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/login$/);
  await context.addCookies(copied);
  await page.goto('/destinations');

  await expect(page).toHaveURL(/\/login$/);
});

test('sign in and out, with the theme switched after client navigations', async ({ page }) => {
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
    await page.goto('/login?error=anything');
    await expect(page.getByRole('alert').filter({ hasText: 'did not succeed' })).toBeVisible();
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
      '/api-keys',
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
  for (const path of [
    '/',
    '/events',
    '/deliveries',
    '/destinations',
    '/sources',
    '/routes',
    '/api-keys',
  ]) {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow, path).toBe(0);
  }
});
