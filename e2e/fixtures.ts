/**
 * Every test fails on a Content-Security-Policy violation or an uncaught page error,
 * whatever else it checks.
 */
import { AxeBuilder } from '@axe-core/playwright';
import { test as base, expect, type Page } from '@playwright/test';
import type { PEOPLE } from './people.mjs';
import type { Stack } from './stack';

export const stack = () => JSON.parse(process.env['E2E_STACK'] ?? '') as Stack;
export const dashboardSecrets = () =>
  JSON.parse(process.env['E2E_DASHBOARD_SECRETS'] ?? '[]') as string[];

export const test = base.extend<{ problems: string[] }>({
  problems: [
    async ({ context, page }, use) => {
      const problems: string[] = [];
      // Survives navigations, and is in place before any script of a page runs.
      await context.exposeBinding('reportViolation', (_source, violation: string) => {
        problems.push(violation);
      });
      await context.addInitScript(() => {
        document.addEventListener('securitypolicyviolation', (event) => {
          const report = (window as unknown as { reportViolation: (text: string) => void })
            .reportViolation;
          report(`CSP ${event.effectiveDirective} ${event.blockedURI} on ${location.pathname}`);
        });
      });
      // Also what the browser only logs, for example before the listener exists.
      page.on('console', (message) => {
        if (message.text().includes('Content Security Policy')) problems.push(message.text());
      });
      page.on('pageerror', (error) => {
        problems.push(`Page error: ${error.message}`);
      });

      await use(problems);

      expect(problems, 'CSP violations and page errors').toEqual([]);
    },
    { auto: true },
  ],
});

export { expect };

export type Person = keyof typeof PEOPLE;

/**
 * Presses the button and answers as GitHub's consent page would for this person: it
 * sends the browser back with a code, which here is the person's name.
 */
export async function trySignIn(page: Page, person: Person): Promise<void> {
  const github = 'https://github.com/login/oauth/authorize**';
  await page.route(github, async (route) => {
    const asked = new URL(route.request().url());
    const back = new URL(asked.searchParams.get('redirect_uri') ?? '');
    back.searchParams.set('code', person);
    back.searchParams.set('state', asked.searchParams.get('state') ?? '');
    await route.fulfill({ status: 302, headers: { location: back.href } });
  });
  await page.goto('/login');
  await page.getByRole('button', { name: 'Sign in with GitHub' }).click();
  // Back from GitHub: either in, or at the login page with an error.
  await page.waitForURL((url) => url.pathname === '/' || url.searchParams.has('error'));
  await page.unroute(github);
}

export async function signIn(page: Page, person: Person = 'owner'): Promise<void> {
  await trySignIn(page, person);
  await expect(page.getByRole('heading', { name: 'Overview', level: 1 })).toBeVisible();
}

/** What the API itself says, to check that a change happened or did not. */
export async function api<T>(path: string): Promise<T> {
  const response = await fetch(`${stack().apiUrl}${path}`, {
    headers: { authorization: `Bearer ${stack().adminKey}` },
  });
  expect(response.status, path).toBe(200);
  return (await response.json()) as T;
}

export async function control<T = unknown>(path: string): Promise<T> {
  const response = await fetch(`${stack().controlUrl}${path}`, { method: 'POST' });
  expect(response.status, path).toBe(200);
  return (await response.json()) as T;
}

/** axe-core, for the WCAG 2.0 and 2.1 rules at levels A and AA. */
export async function expectAccessible(page: Page, where: string): Promise<void> {
  await expect(page.getByRole('status').filter({ hasText: /^Loading$/ })).toHaveCount(0);
  // Colors are wrong while something is still fading in.
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((animation) => animation.effect?.getTiming().iterations !== Infinity)
        .map((animation) => animation.finished),
    ),
  );
  const { violations } = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  const found = violations.map(
    (violation) =>
      `${violation.id} (${violation.help}): ${violation.nodes
        .slice(0, 4)
        .map((node) => `${node.target.join(' ')} ${node.any[0]?.message ?? ''}`)
        .join(' | ')}`,
  );
  expect.soft(found, `accessibility of ${where}`).toEqual([]);
}
