# The control-plane API, with the built console served from the same origin and port.
#
# Three stages: the whole workspace is installed and built once (`builder`), the API's own workspace
# closure is deployed with production dependencies only (`deploy`), and the runtime image carries that
# deployment plus the console bundle and nothing else. `pnpm deploy` copies the workspace packages the
# API actually depends on, so the image has no link back to the repository and no dev dependency.
#
# Non-root throughout the runtime: the `node` user that the base image already defines. The API opens
# one port and writes no files, so it needs no ownership of anything in the image.

# ---- builder -----------------------------------------------------------------------------------
FROM node:22-alpine AS builder

# Corepack ships with the base image; it is what pins pnpm to the version in `packageManager`.
# No download prompt: the build is not interactive, and a prompt would hang it.
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0 \
    PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH
RUN corepack enable

# The toolchain the workspace needs and the base image lacks: `node-gyp` shells out to python3/make/g++,
# and `git` is a dependency source for a few packages.
RUN apk add --no-cache python3 make g++ git

WORKDIR /repo

# The whole context is copied at once. `.dockerignore` already removes `node_modules`, `dist`, `.git`
# and the local-only material, so this carries source and manifests only — and unlike a manifest-first
# copy it cannot drift out of step with the workspace globs (`apps/*`, `packages/*`, `benchmark`) when a
# project is added.
COPY . .

# `--frozen-lockfile`: the lockfile is the input, and a mismatch is a build failure rather than a
# silently different dependency tree. The postinstall steps that need the network (the ONNX runtime
# binaries, sharp's libvips) run here, once, and are then carried into the deployed tree.
RUN pnpm install --frozen-lockfile

# The API and everything it imports, plus the console bundle the API serves.
RUN pnpm --filter "@buildasaas/api..." run build \
 && pnpm --filter @buildasaas/control-ui run build

# A production-only deployment of the API's own closure: real dependencies, no devDependencies, and the
# workspace packages it uses copied in rather than symlinked back to /repo.
RUN pnpm --filter @buildasaas/api deploy --prod /out

# ---- runtime -----------------------------------------------------------------------------------
FROM node:22-alpine AS runtime

ENV NODE_ENV=production \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0

WORKDIR /app

# `--chown=node:node` on both copies: the process runs as `node` and must be able to read its own code.
COPY --from=builder --chown=node:node /out ./
COPY --from=builder --chown=node:node /repo/apps/control-ui/dist ./console

# The API resolves `CONTROL_UI_DIST` against the process cwd, and serves the SPA only when an
# `index.html` is actually there — so a broken console copy degrades to an API-only boot rather than a
# crash. Pointing it at an absolute path keeps it independent of where the process is started.
ENV CONTROL_UI_DIST=/app/console

# 0.0.0.0 inside the container network; a loopback bind would be unreachable from the published port.
# Every value the API refuses to guess (API_TOKEN, DATABASE_URL, REDIS_URL) deliberately has no default
# here: it fails its own validated boot instead of running with a placeholder.
ENV API_HOST=0.0.0.0 \
    API_PORT=8787

USER node
EXPOSE 8787

# Readiness, not liveness: `/api/health` answers 503 until the database does, so a container that cannot
# reach Postgres is reported unhealthy instead of merely started. `node -e` because the image has no
# curl, and `fetch` is global in Node 22.
HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --retries=5 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.API_PORT||8787)+'/api/health').then((r)=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "dist/main.js"]
