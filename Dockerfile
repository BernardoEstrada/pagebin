# syntax=docker/dockerfile:1
# Pagebin: one container, one process. NestJS serves the API (/api), MCP (/mcp),
# the React app and uploaded pages.
#
# Build:  docker build --secret id=npm_token,env=NODE_AUTH_TOKEN -t pagebin .
#         (NODE_AUTH_TOKEN = a GitHub token with read:packages, for @bernardoestrada/design-system)

ARG NODE_VERSION=24

# ---------- Stage 1: React frontend ----------
FROM node:${NODE_VERSION}-bookworm-slim AS web-build
WORKDIR /app
RUN corepack enable
COPY package.json yarn.lock .yarnrc.yml ./
COPY packages/shared/package.json packages/shared/
COPY apps/web/package.json apps/web/
COPY apps/server/package.json apps/server/
COPY e2e/package.json e2e/
# The token is mounted only for this command and never stored in a layer.
RUN --mount=type=secret,id=npm_token,env=NODE_AUTH_TOKEN \
    --mount=type=cache,target=/root/.yarn/berry/cache \
    yarn workspaces focus @pagebin/web
COPY tsconfig.base.json ./
COPY packages/shared packages/shared
COPY apps/web apps/web
RUN yarn workspace @pagebin/shared build && yarn workspace @pagebin/web build

# ---------- Stage 2: NestJS backend ----------
FROM node:${NODE_VERSION}-bookworm-slim AS server-build
WORKDIR /app
RUN corepack enable
COPY package.json yarn.lock .yarnrc.yml ./
COPY packages/shared/package.json packages/shared/
COPY apps/web/package.json apps/web/
COPY apps/server/package.json apps/server/
COPY e2e/package.json e2e/
RUN --mount=type=cache,target=/root/.yarn/berry/cache \
    yarn workspaces focus @pagebin/server
COPY tsconfig.base.json ./
COPY packages/shared packages/shared
COPY apps/server apps/server
RUN yarn workspace @pagebin/shared build && yarn workspace @pagebin/server build \
 # Reinstall with production dependencies only for the runtime image.
 && rm -rf node_modules apps/server/node_modules packages/shared/node_modules \
 && yarn workspaces focus --production @pagebin/server

# ---------- Stage 3: runtime ----------
FROM node:${NODE_VERSION}-bookworm-slim AS runtime
ARG APP_VERSION=dev
ENV NODE_ENV=production \
    APP_VERSION=${APP_VERSION} \
    DATA_DIR=/data \
    PORT=3000
WORKDIR /app
COPY --from=server-build /app/package.json ./
COPY --from=server-build /app/node_modules ./node_modules
COPY --from=server-build /app/packages/shared/package.json ./packages/shared/
COPY --from=server-build /app/packages/shared/dist ./packages/shared/dist
COPY --from=server-build /app/apps/server/package.json ./apps/server/
COPY --from=server-build /app/apps/server/dist ./apps/server/dist
COPY --from=server-build /app/apps/server/drizzle ./apps/server/drizzle
# Built React app (+ page theme files) → served by @nestjs/serve-static from apps/server/client.
COPY --from=web-build /app/apps/web/dist ./apps/server/client
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME ["/data"]
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
WORKDIR /app/apps/server
CMD ["node", "dist/main.js"]
