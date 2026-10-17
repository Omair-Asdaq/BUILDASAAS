# The acceptance image: the one place a hidden TypeScript acceptance test can run.
#
# The sandbox runs an image with `--network none`, a read-only rootfs, one writable mount
# (`/workspace`) and a tmpfs `/tmp`, so a suite that imports `vitest` needs node and vitest
# **installed here, at build time**. Nothing is fetched at run time: the scored run is offline.
#
# Build it once (the tag is `ACCEPTANCE_IMAGE` in `benchmark/src/live-executor.ts`, and the harness
# self-test fails if this command's tag drifts from it):
#
#   pnpm --filter @buildasaas/benchmark acceptance:image
#
# Building needs network access; running never does. `run.mjs` is the entry point the sandbox invokes for a
# hidden suite; `check.mjs` (typecheck) and `suite.mjs` (the repository's own tests) are the checks a run makes.
FROM node:20-bookworm-slim

WORKDIR /opt/acceptance
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY vitest.config.mjs run.mjs check.mjs suite.config.mjs suite.mjs ./

# A bare import from the mounted workspace resolves by walking `node_modules` upwards from the
# importing file, so the runner's own installation is reachable from /workspace without a second
# mount, without writing into the scored workspace, and without network.
RUN ln -s /opt/acceptance/node_modules /node_modules
