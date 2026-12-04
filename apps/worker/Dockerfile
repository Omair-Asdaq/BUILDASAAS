# The worker, as a container. Same three-stage shape as `apps/api/Dockerfile`: install and build the
# whole workspace once, deploy the worker's own closure with production dependencies only, then run it
# as the non-root `node` user.
#
# What this image does NOT have, stated plainly because it is the difference between "the container
# starts" and "the container can do its work":
#
#   * No Docker CLI and no host Docker socket. The agent path runs every check and acceptance case in a
#     container (`packages/sandbox/src/runner.ts` shells out to `docker`). Granting that from inside a
#     container means handing it the host daemon, which is a privilege decision this file deliberately
#     does not make. A worker configured with `AGENT_PATH_ROOT` therefore *boots* and *consumes* jobs
#     here, and its sandbox legs fail at that call. To run the agent path in a container, mount a socket
#     explicitly (and accept what that grants) — do not assume it.
#   * No `HEALTHCHECK`. The worker has no HTTP surface: it consumes the BullMQ queue and logs. A
#     liveness probe that cannot see the queue would only report "the process exists".
#
# There is no console in this image; only the API serves it.

# ---- builder -----------------------------------------------------------------------------------
FROM node:22-alpine AS builder

ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0 \
    PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH
RUN corepack enable

# `node-gyp` needs a compiler for `msgpackr-extract` (the queue's optional native accelerator); `git` is
# a dependency source for a few packages.
RUN apk add --no-cache python3 make g++ git

WORKDIR /repo

COPY . .

RUN pnpm install --frozen-lockfile

# The worker and every workspace package it imports.
RUN pnpm --filter "@buildasaas/worker..." run build

# A production-only deployment of the worker's own closure: no devDependencies, and the workspace
# packages it uses copied in rather than symlinked back to /repo.
RUN pnpm --filter @buildasaas/worker deploy --prod /out

# ---- runtime -----------------------------------------------------------------------------------
FROM node:22-alpine AS runtime

ENV NODE_ENV=production \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0

WORKDIR /app

COPY --from=builder --chown=node:node /out ./

# Where the agent path and the phase pipeline write run workspaces. The compose service mounts a volume
# here so work survives the container; the directory existing and being writable by `node` is what
# matters when `.env` points `AGENT_PATH_ROOT` somewhere that does not exist in this image.
RUN mkdir -p /data && chown node:node /data
ENV AGENT_PATH_ROOT=/data/workspaces \
    PHASE_ARTIFACT_ROOT=/data/phases

USER node

CMD ["node", "dist/main.js"]
