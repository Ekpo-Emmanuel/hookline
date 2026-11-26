import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // Otherwise `next dev` writes AGENTS.md and CLAUDE.md files into this directory.
  agentRules: false,
  poweredByHeader: false,
  // `next dev` would otherwise print every Server Action call with its arguments,
  // which include signing secrets.
  logging: { serverFunctions: false },
};

export default nextConfig;
