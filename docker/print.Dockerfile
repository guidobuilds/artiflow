# syntax=docker/dockerfile:1
FROM oven/bun:1.4.5 AS build
WORKDIR /app
COPY apps/api/package.json ./source-package.json
COPY apps/api/src/adapters/print ./apps/api/src/adapters/print
RUN bun -e 'const pkg = await Bun.file("/app/source-package.json").json(); const version = pkg.dependencies?.["playwright-core"]; if (!version) throw new Error("missing playwright-core dependency"); await Bun.write("/app/package.json", JSON.stringify({ name: "artiflow-print", private: true, type: "module", dependencies: { "playwright-core": version } }, null, 2) + "\n");' \
  && bun install --production \
  && bun build apps/api/src/adapters/print/service.ts --target=node --format=esm --outfile=/app/service.mjs --external playwright-core

FROM node:22-bookworm-slim AS runtime
ARG ARTIFLOW_VERSION=dev
ARG ARTIFLOW_GIT_SHA=unknown
LABEL org.opencontainers.image.title="Artiflow print" \
  org.opencontainers.image.description="Sandboxed Chromium HTML to PDF print service" \
  org.opencontainers.image.version="${ARTIFLOW_VERSION}" \
  org.opencontainers.image.revision="${ARTIFLOW_GIT_SHA}" \
  org.opencontainers.image.source="https://github.com/guidobuilds/artiflow" \
  org.opencontainers.image.url="https://github.com/guidobuilds/artiflow" \
  org.opencontainers.image.licenses="MIT"
ENV NODE_ENV=production \
  ARTIFLOW_BUILD_VERSION="${ARTIFLOW_VERSION}" \
  ARTIFLOW_BUILD_REVISION="${ARTIFLOW_GIT_SHA}" \
  PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
  ARTIFLOW_PRINT_SOCKET=/run/artiflow-print/print.sock
WORKDIR /app
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/node_modules/playwright-core ./node_modules/playwright-core
COPY --from=build /app/service.mjs ./service.mjs
RUN export DEBIAN_FRONTEND=noninteractive \
  && apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates tini \
  && node node_modules/playwright-core/cli.js install --with-deps chromium \
  && apt-get install -y --no-install-recommends fontconfig fonts-noto-core fonts-noto-cjk fonts-dejavu-core fonts-liberation fonts-noto-color-emoji fonts-unifont \
  && rm -rf /var/lib/apt/lists/* \
  && chmod -R a+rX /ms-playwright
RUN mkdir -p /run/artiflow-print \
  && chown -R node:node /run/artiflow-print \
  && chmod 700 /run/artiflow-print
USER node
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "service.mjs"]
