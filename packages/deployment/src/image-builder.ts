import { createHash } from 'node:crypto';
import { copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, join, relative, resolve, sep } from 'node:path';

import { assertInsideRoot } from '@buildasaas/sandbox';

import { lastLine, spawnRunner } from './command.js';
import type { CommandRunner } from './command.js';

export interface ImageBuildRequest {
  runId: string;
  workspacePath: string;
  target: { projectId: string; service: string; environment: string };
  /** The Build subsystem's verdict; the builder does not build unverified work. */
  verification: { accepted: boolean; independent: boolean; reference: string };
}

export interface BuiltImage {
  imageRef: string;
  /** 64 lowercase hex characters, no `sha256:` — the shape preflight requires. */
  digest: string;
  contextDigest: string;
  releaseId: string;
  log: string;
}

export interface ImageBuilder {
  build(request: ImageBuildRequest): Promise<BuiltImage>;
}

/** A definite refusal: the build did not produce an image. */
export class ImageBuildFailed extends Error {}
/** The build may have produced an image, but the result could not be established. */
export class ImageBuildIndeterminate extends Error {}

export interface DockerImageBuilderOptions {
  /** The configured guard root; both the workspace and the Dockerfile must live inside it. */
  guardRoot: string;
  /** An operator-owned Dockerfile outside the workspace. A model-authored one is never used. */
  dockerfile: string;
  /** Where staged contexts and iidfiles are written. Defaults to `<guardRoot>/build-context`. */
  contextRoot?: string;
  /** The image repository prefix, e.g. `registry.internal/buildasaas`. */
  imageRepo: string;
  /** Docker's build network. `none` is the default; `default` is an explicit operator choice. */
  buildNetwork?: 'none' | 'default';
  timeoutMs?: number;
  dockerBinary?: string;
  run?: CommandRunner;
}

const SKIP_DIRS = new Set(['node_modules', '.git', '.buildasaas', 'dist', 'build', 'coverage']);

function runSegment(runId: string): string {
  const safe = runId.replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+$/, '');
  const prefix = safe === '' ? 'run' : safe.slice(0, 96);
  return `${prefix}-${createHash('sha256').update(runId).digest('hex').slice(0, 16)}`;
}

function walk(root: string, current = root): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(current, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      files.push(...walk(root, join(current, entry.name)));
    } else if (entry.isFile()) {
      files.push(relative(root, join(current, entry.name)).split(sep).join('/'));
    }
  }
  return files.sort();
}

function contextDigest(root: string): string {
  const hash = createHash('sha256');
  for (const file of walk(root)) {
    hash.update(file, 'utf8');
    hash.update('\0', 'utf8');
    hash.update(readFileSync(join(root, file)));
    hash.update('\0', 'utf8');
  }
  return hash.digest('hex');
}

function assertImageName(value: string, label: string): string {
  if (!/^[a-z0-9][a-z0-9._/-]*$/.test(value)) {
    throw new ImageBuildFailed(`${label} '${value}' is not a valid lowercase image path`);
  }
  return value;
}

/**
 * Builds a deployable image from a run's workspace.
 *
 * Safety properties: the workspace and Dockerfile are realpath-guarded inside one root; the
 * Dockerfile is operator-owned and may not live inside the workspace; the build context is a staged
 * copy that excludes node_modules/.git/build output; no `--build-arg` or request-derived env is
 * passed; the digest is read from `--iidfile` and cross-checked against `docker image inspect`.
 */
export class DockerImageBuilder implements ImageBuilder {
  private readonly run: CommandRunner;
  private readonly contextRoot: string;
  private readonly docker: string;
  private readonly network: 'none' | 'default';

  constructor(private readonly options: DockerImageBuilderOptions) {
    if (options.imageRepo.trim() === '') {
      throw new Error('image builder: imageRepo is required');
    }
    assertImageName(options.imageRepo, 'imageRepo');
    this.contextRoot = resolve(options.contextRoot ?? join(options.guardRoot, 'build-context'));
    assertInsideRoot(this.contextRoot, options.guardRoot, 'build context root');
    assertInsideRoot(options.dockerfile, options.guardRoot, 'Dockerfile');
    this.docker = options.dockerBinary ?? 'docker';
    this.network = options.buildNetwork ?? 'none';
    this.run = options.run ?? spawnRunner(options.timeoutMs ?? 10 * 60 * 1000);
  }

  async build(request: ImageBuildRequest): Promise<BuiltImage> {
    if (!request.verification.accepted || !request.verification.independent) {
      throw new ImageBuildFailed(
        'the build was not accepted by an independent reviewer; refusing to package it',
      );
    }
    const workspace = assertInsideRoot(request.workspacePath, this.options.guardRoot, 'run workspace');
    if (!existsSync(workspace) || !statSync(workspace).isDirectory()) {
      throw new ImageBuildFailed(`run workspace '${workspace}' does not exist`);
    }
    if (walk(workspace).length === 0) {
      throw new ImageBuildFailed('run workspace is empty; there is nothing to package');
    }
    const dockerfile = assertInsideRoot(this.options.dockerfile, this.options.guardRoot, 'Dockerfile');
    if (!existsSync(dockerfile)) {
      throw new ImageBuildFailed(`Dockerfile '${dockerfile}' does not exist`);
    }
    const relativeDockerfile = relative(workspace, dockerfile);
    if (
      relativeDockerfile === '' ||
      (!relativeDockerfile.startsWith(`..${sep}`) && relativeDockerfile !== '..')
    ) {
      throw new ImageBuildFailed(
        'the Dockerfile must be operator-owned and outside the run workspace',
      );
    }

    const segment = runSegment(request.runId);
    const buildRoot = join(this.contextRoot, segment);
    const staging = join(buildRoot, 'context');
    const iidFile = join(buildRoot, 'image.iid');
    rmSync(buildRoot, { recursive: true, force: true });
    mkdirSync(staging, { recursive: true });
    cpSync(workspace, staging, {
      recursive: true,
      dereference: false,
      // A symlink in the agent's tree is never carried into the build context: its target is outside
      // the reviewed workspace, and the daemon would read the context, not the workspace guard.
      filter: (source) =>
        !SKIP_DIRS.has(basename(source)) && !lstatSync(source).isSymbolicLink(),
    });
    copyFileSync(dockerfile, join(staging, 'Dockerfile'));
    writeFileSync(join(staging, '.dockerignore'), 'node_modules\n.git\n.buildasaas\n', 'utf8');
    const digestOfContext = contextDigest(staging);

    const releaseId = `${segment}-${digestOfContext.slice(0, 12)}`;
    const project = assertImageName(
      request.target.projectId.toLowerCase().replace(/[^a-z0-9._-]/g, '-'),
      'project id',
    );
    const service = assertImageName(
      request.target.service.toLowerCase().replace(/[^a-z0-9._-]/g, '-'),
      'service',
    );
    const imageRef = `${this.options.imageRepo}/${project}/${service}:${releaseId}`;
    if (imageRef.endsWith(':latest')) {
      throw new ImageBuildFailed('refusing a mutable :latest image tag');
    }

    const built = await this.run(
      [
        this.docker,
        'build',
        '--file',
        join(staging, 'Dockerfile'),
        '--iidfile',
        iidFile,
        '--network',
        this.network,
        '--label',
        `buildasaas.run=${request.runId}`,
        '--label',
        `buildasaas.context=${digestOfContext}`,
        '--tag',
        imageRef,
        staging,
      ],
      undefined,
    );
    if (built.exitCode !== 0) {
      throw new ImageBuildFailed(
        `docker build failed (exit ${String(built.exitCode)}): ${lastLine(built.stderr) || lastLine(built.stdout)}`,
      );
    }
    if (!existsSync(iidFile)) {
      throw new ImageBuildIndeterminate('docker build returned success but wrote no image id');
    }
    const digest = readFileSync(iidFile, 'utf8').trim().replace(/^sha256:/, '');
    if (!/^[0-9a-f]{64}$/.test(digest)) {
      throw new ImageBuildIndeterminate(`docker build reported a malformed image id '${digest}'`);
    }

    const inspected = await this.run(
      [this.docker, 'image', 'inspect', '--format', '{{.Id}}', imageRef],
      undefined,
    );
    if (inspected.exitCode !== 0) {
      throw new ImageBuildIndeterminate(
        `the image was built but could not be inspected: ${lastLine(inspected.stderr) || lastLine(inspected.stdout)}`,
      );
    }
    const observed = inspected.stdout.trim().replace(/^sha256:/, '');
    if (observed !== digest) {
      throw new ImageBuildIndeterminate(
        `image id mismatch: iidfile said ${digest}, inspect said ${observed}`,
      );
    }

    return { imageRef, digest, contextDigest: digestOfContext, releaseId, log: lastLine(built.stderr) };
  }
}
