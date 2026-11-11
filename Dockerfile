# syntax=docker/dockerfile:1

# One image for every deployment. Compose and the Helm chart both run it as is.

FROM node:26.13.0-alpine AS build
WORKDIR /src
RUN npm install --global pnpm@12.18.0

# Manifests first, so dependencies are re-installed only when they change.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/domain/package.json packages/domain/
COPY apps/server/package.json apps/server/
RUN pnpm install --frozen-lockfile

COPY tsconfig.json tsconfig.base.json ./
COPY packages packages
COPY apps apps
RUN pnpm run build \
 && pnpm --filter @arcana/server deploy --prod /out

FROM node:26.13.0-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=node:node /out ./
# Runs as the image's unprivileged user and needs no writable filesystem.
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:8080/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
ENTRYPOINT ["node", "dist/main.js"]
CMD ["serve"]
