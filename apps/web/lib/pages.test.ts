/**
 * Neither a layout nor the proxy protects a page, so each page must check the session
 * itself. This reads the source, so it shows that the call is written, not that every
 * path through the page reaches it.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const app = fileURLToPath(new URL('../app', import.meta.url));

const files = readdirSync(app, { recursive: true, encoding: 'utf8' }).map((file) =>
  file.replaceAll('\\', '/'),
);

const CALLBACK = 'api/auth/callback/github/route.ts';

describe('what Better Auth serves over HTTP', () => {
  it('is the GitHub callback alone, for GET alone', () => {
    expect(files.filter((file) => /(^|\/)route\.ts$/.test(file))).toEqual([CALLBACK]);
    const source = readFileSync(`${app}/${CALLBACK}`, 'utf8');
    expect(source.match(/^export .*$/gm)).toEqual([
      'export function GET(request: Request): Promise<Response> {',
    ]);
  });
});

describe('every page behind the login', () => {
  const pages = files.filter(
    (file) =>
      /(^|\/)(page\.tsx|route\.ts)$/.test(file) && file !== 'login/page.tsx' && file !== CALLBACK,
  );

  it('is found', () => {
    expect(pages).toContain('(dashboard)/page.tsx');
    expect(pages).toHaveLength(9);
  });

  it.each(pages)('%s requires a session before anything else it awaits', (file) => {
    const source = readFileSync(`${app}/${file}`, 'utf8');

    expect(source).toMatch(/export (default )?async function /);
    expect(/\bawait [^\n;]*/.exec(source)?.[0]).toBe('await requireSession()');
  });
});

/** A value import, from a module that loads zod. */
const ZOD_IMPORT =
  /^import (?!type )[^;]*from '(zod|@hookline\/shared\/api|@\/lib\/(action-input|query|api[a-z-]*))';/m;

const LINK_TAG = /<Link\b[^>]*/g;

describe('untrusted data', () => {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const sources = ['app', 'components'].flatMap((folder) =>
    readdirSync(`${root}/${folder}`, { recursive: true, encoding: 'utf8' })
      .filter((file) => file.endsWith('.tsx'))
      .map((file) => `${folder}/${file.replaceAll('\\', '/')}`),
  );

  const linksIn = (file: string) => readFileSync(`${root}/${file}`, 'utf8').match(LINK_TAG) ?? [];

  it('is checked for links in files that have them', () => {
    // Guards the pattern itself: one that matched nothing would pass every file.
    expect(sources.flatMap(linksIn).length).toBeGreaterThanOrEqual(7);
  });

  it.each(sources)('stays out of prefetching: every link in %s turns it off', (file) => {
    const links = linksIn(file);

    // Each automatic refresh would otherwise fetch every visible link again.
    for (const link of links) expect(link).toContain('prefetch={false}');
  });

  it.each(sources)('keeps zod out of the browser: %s', (file) => {
    const source = readFileSync(`${root}/${file}`, 'utf8');
    if (!source.startsWith("'use client'")) return;
    // zod tries eval when it loads, which the policy blocks and reports. Types are fine.
    expect(source).not.toMatch(ZOD_IMPORT);
  });

  it('would catch such an import', () => {
    // Guards the pattern itself: one that matched nothing would pass every file.
    expect("import { PROVIDERS } from '@hookline/shared/api';").toMatch(ZOD_IMPORT);
    expect("import { REPLAY_BATCH, type ReplayFilter } from '@/lib/action-input';").toMatch(
      ZOD_IMPORT,
    );
    expect("import type { ReplayFilter } from '@/lib/action-input';").not.toMatch(ZOD_IMPORT);
    expect("import { PROVIDERS } from '@hookline/shared/values';").not.toMatch(ZOD_IMPORT);
  });

  it.each(sources)('is never inserted as HTML by %s', (file) => {
    expect(readFileSync(`${root}/${file}`, 'utf8')).not.toMatch(
      /dangerouslySetInnerHTML|\.innerHTML|insertAdjacentHTML/,
    );
  });
});
