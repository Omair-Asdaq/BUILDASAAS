/**
 * The pinned images a hidden suite and a during-run check execute in.
 *
 * They live apart from `live-executor.ts` so the task-aware check planner can name them without an
 * import cycle: the executor imports the planner, and the planner would otherwise import the executor.
 * `live-executor.ts` re-exports both, so every existing caller and test keeps its import.
 */

/**
 * The image this repository builds from `benchmark/acceptance/`, and the one a hidden TypeScript
 * acceptance suite runs in unless `LIVE_ACCEPTANCE_IMAGE` names another.
 *
 * A hidden test imports `vitest` and is TypeScript, and the sandbox runs an image with no network and a
 * read-only rootfs, so the suite can only run in an image that already contains a runner. The harness
 * self-test fails if this tag drifts from the build script in `benchmark/package.json`.
 *
 * The `:2` tag is the historical identity. It predates commit 5858a27, which changed `check.mjs` to
 * resolve its compiler rather than hard-code its path, so an image built from the current source is a
 * different image. A rebuilt, matching image is `buildasaas-acceptance:2-f4f83541` (content id
 * `sha256:62631f4b…`); `acceptance-image-verify.mjs` (`pnpm --filter @buildasaas/benchmark
 * acceptance:image:verify`) fails if an image's entry points differ from the committed files. Pin a
 * digest (`buildasaas-acceptance@sha256:…`) where an immutable identity is required.
 */
export const ACCEPTANCE_IMAGE = 'buildasaas-acceptance:2';

/**
 * The sandbox image a **Python** hidden suite runs in. It is the same pinned image the offline
 * discriminating gate uses, so a Python task is scored by the same interpreter in both places. The
 * image must be present locally (`docker pull python:3.11-slim`); a missing image is a scored failure,
 * never a skip.
 */
export const PYTHON_ACCEPTANCE_IMAGE = 'python:3.11-slim';
