# syntax=docker/dockerfile:1
FROM oven/bun:1.4.5 AS deps
WORKDIR /app
COPY package.json bun.lock ./
COPY apps/api/package.json ./apps/api/
COPY apps/dashboard/package.json ./apps/dashboard/
COPY apps/web/package.json ./apps/web/
COPY plugins/opencode/package.json ./plugins/opencode/
COPY packages ./packages
RUN bun install --frozen-lockfile --production

FROM oven/bun:1.4.5 AS dashboard
WORKDIR /app
COPY package.json bun.lock ./
COPY apps/api/package.json ./apps/api/
COPY apps/dashboard/package.json ./apps/dashboard/
COPY apps/web/package.json ./apps/web/
COPY plugins/opencode/package.json ./plugins/opencode/
COPY packages ./packages
RUN bun install --frozen-lockfile
COPY tsconfig.json tsconfig.base.json ./
COPY brand ./brand
COPY apps/dashboard ./apps/dashboard
RUN bun run --filter '@artiflow/dashboard' build

FROM oven/bun:1.4.5 AS runtime
ARG ARTIFLOW_VERSION=dev
ARG ARTIFLOW_GIT_SHA=unknown
LABEL org.opencontainers.image.title="Artiflow API" \
  org.opencontainers.image.description="Artiflow API and MCP endpoint" \
  org.opencontainers.image.version="${ARTIFLOW_VERSION}" \
  org.opencontainers.image.revision="${ARTIFLOW_GIT_SHA}" \
  org.opencontainers.image.source="https://github.com/guidobuilds/artiflow" \
  org.opencontainers.image.url="https://github.com/guidobuilds/artiflow" \
  org.opencontainers.image.licenses="MIT"
ENV NODE_ENV=production \
  ARTIFLOW_BUILD_VERSION="${ARTIFLOW_VERSION}" \
  ARTIFLOW_BUILD_REVISION="${ARTIFLOW_GIT_SHA}"
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY packages ./packages
COPY --from=deps /app/apps/api ./apps/api
COPY apps/api ./apps/api
COPY brand ./brand
COPY drizzle ./drizzle
COPY --from=dashboard /app/apps/dashboard/dist/.vite/manifest.json ./apps/dashboard/dist/.vite/manifest.json
# The local storage driver writes here; the prod compose file mounts a named
# volume on this path, and Docker seeds a fresh volume with this owner.
RUN mkdir -p /var/lib/artiflow/storage /run/artiflow-print \
  && chown -R bun:bun /var/lib/artiflow /run/artiflow-print \
  && chmod 700 /run/artiflow-print
RUN printf '#!/bin/sh\nexec bun /app/apps/api/src/cli/main.ts "$@"\n' > /usr/local/bin/arti && chmod 755 /usr/local/bin/arti
USER bun
EXPOSE 8787
CMD ["bun", "apps/api/src/server.ts"]
