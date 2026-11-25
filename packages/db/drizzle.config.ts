import { defineConfig } from 'drizzle-kit';

// drizzle-kit cannot resolve the ".js" import specifiers that NodeNext requires
// in TypeScript sources, so it reads the compiled schema. `pnpm generate` builds first.
export default defineConfig({
  dialect: 'postgresql',
  schema: './dist/schema/index.js',
  out: './drizzle',
  casing: 'snake_case',
});
