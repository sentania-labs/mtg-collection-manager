# syntax=docker/dockerfile:1

# One image for every deployment. Compose and the Helm chart both run it as is.

FROM node:26.13.0-alpine AS build
WORKDIR /src
RUN npm install --global pnpm@12.18.0

# Manifests first, so dependencies are re-installed only when they change.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/domain/package.json packages/domain/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
RUN pnpm install --frozen-lockfile

COPY tsconfig.json tsconfig.base.json ./
COPY packages packages
COPY apps apps
RUN pnpm run build \
 && pnpm --filter @arcana/server deploy --prod /out

FROM node:26.13.0-alpine
# IMAGE_CACHE_DIR is where the server keeps card images it has fetched.
ENV NODE_ENV=production \
    IMAGE_CACHE_DIR=/var/cache/arcana/images
WORKDIR /app
COPY --from=build --chown=node:node /out ./
RUN mkdir -p "$IMAGE_CACHE_DIR" && chown node:node "$IMAGE_CACHE_DIR"
# Runs as the image's unprivileged user. The image cache is the only place it
# writes; everything else can be read-only. Mount a volume here to keep the
# cache across container replacements.
USER node
VOLUME ["/var/cache/arcana/images"]
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:8080/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
# The same image runs the background worker: `worker` in place of `serve`. The
# worker answers the same health check on the same port, and nothing else.
ENTRYPOINT ["node", "dist/main.js"]
CMD ["serve"]
