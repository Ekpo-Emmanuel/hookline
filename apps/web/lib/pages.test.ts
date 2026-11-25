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

describe('every page behind the login', () => {
  const pages = files.filter(
    (file) => /(^|\/)(page\.tsx|route\.ts)$/.test(file) && file !== 'login/page.tsx',
  );

  it('is found', () => {
    expect(pages).toContain('(dashboard)/page.tsx');
  });

  it.each(pages)('%s starts by requiring a session', (file) => {
    const source = readFileSync(`${app}/${file}`, 'utf8');

    // The first statement of an exported function.
    expect(source).toMatch(/export (default )?async function [^{]*\{\s*await requireSession\(\);/);
  });
});
