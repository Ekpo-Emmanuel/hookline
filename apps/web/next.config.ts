import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // Otherwise `next dev` writes AGENTS.md and CLAUDE.md files into this directory.
  agentRules: false,
  poweredByHeader: false,
};

export default nextConfig;
