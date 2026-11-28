import { fileURLToPath } from 'node:url';
import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // For the container image: a server with only the files that it needs, traced from the
  // repository's root because the workspace packages live outside this app.
  ...(process.env['NEXT_STANDALONE'] === '1'
    ? {
        output: 'standalone' as const,
        outputFileTracingRoot: fileURLToPath(new URL('../..', import.meta.url)),
      }
    : {}),
  // Otherwise `next dev` writes AGENTS.md and CLAUDE.md files into this directory.
  agentRules: false,
  poweredByHeader: false,
  // `next dev` would otherwise print every Server Action call with its arguments,
  // which include signing secrets.
  logging: { serverFunctions: false },
};

export default nextConfig;
