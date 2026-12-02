import { existsSync } from 'node:fs';
import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

// Local runs read .env. CI sets the variables directly.
const envFile = new URL('.env', import.meta.url);
if (existsSync(envFile)) {
  process.loadEnvFile(envFile);
}

export default defineConfig({
  plugins: [
    // NestJS dependency injection needs decorator metadata, which Vite's own
    // transformer does not emit.
    swc.vite({
      jsc: {
        target: 'es2024',
        parser: { syntax: 'typescript', decorators: true },
        transform: { legacyDecorator: true, decoratorMetadata: true },
      },
      module: { type: 'es6' },
    }),
  ],
  // SWC does the TypeScript transform, so Vite's built-in one is turned off.
  oxc: false,
  test: {
    include: [
      '{apps,packages}/*/src/**/*.test.ts',
      'apps/web/lib/**/*.test.ts',
      'scripts/**/*.test.ts',
    ],
    // Many tests create a database and start the application. With every file running
    // in parallel, that can take well over the default 5 seconds.
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
