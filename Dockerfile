# One file, one image per service: build with --target api | worker | web | tools | sink.
# Build on a machine of the architecture that will run the image, so that native
# packages are installed and traced for it. CI builds and checks amd64 only.

ARG NODE_VERSION=24.19.0

FROM node:${NODE_VERSION}-bookworm-slim AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH COREPACK_ENABLE_DOWNLOAD_PROMPT=0 \
    NEXT_TELEMETRY_DISABLED=1
RUN corepack enable

FROM base AS build
WORKDIR /repo
# Manifests first, so that the install is cached until a dependency changes.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY apps/worker/package.json apps/worker/
COPY packages/db/package.json packages/db/
COPY packages/limits/package.json packages/limits/
COPY packages/queue/package.json packages/queue/
COPY packages/shared/package.json packages/shared/
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm exec tsc -b

FROM build AS web-build
# The self-contained server output is for the image only.
RUN NEXT_STANDALONE=1 pnpm build:web

# Each service with its production dependencies only. --legacy copies the workspace
# packages in without changing how the repository links them.
FROM build AS api-deploy
RUN pnpm --filter @hookline/api deploy --prod --legacy /out

FROM build AS worker-deploy
RUN pnpm --filter @hookline/worker deploy --prod --legacy /out

FROM build AS tools-deploy
RUN pnpm --filter @hookline/db deploy --prod --legacy /out

# What every service runs on: no package manager, no source, no root.
FROM node:${NODE_VERSION}-bookworm-slim AS runtime
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1
RUN rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx \
    /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn-*
WORKDIR /app

FROM runtime AS api
COPY --from=api-deploy /out/ ./
USER node
CMD ["node", "dist/main.js"]

FROM runtime AS worker
COPY --from=worker-deploy /out/ ./
USER node
CMD ["node", "dist/main.js"]

# Migrations and the other one-off database commands.
FROM runtime AS tools
COPY --from=tools-deploy /out/ ./
USER node
CMD ["node", "dist/migrate.js"]

# A local receiver for trying Hookline out, which can be made to fail. Not a service of
# Hookline: only compose.override.yaml uses it.
FROM runtime AS sink
COPY --chown=node:node scripts/sink.mjs ./sink.mjs
USER node
CMD ["node", "sink.mjs"]

FROM runtime AS web
COPY --from=web-build /repo/apps/web/.next/standalone/ ./
COPY --from=web-build /repo/apps/web/.next/static/ ./apps/web/.next/static/
ENV HOSTNAME=0.0.0.0 PORT=3001
USER node
CMD ["node", "apps/web/server.js"]
