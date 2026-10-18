import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { lastLine, spawnRunner } from './command.js';
import type { CommandRunner } from './command.js';

/**
 * From a built workspace to a deployable artifact: an image, named by a tag and identified by its content
 * digest — the two things a release carries (`ReleaseIdentity.source` and `.digest`), and the two things the
 * Compose provider checks a running container against.
 *
 * The build runs with **no network** (`docker build --network none`). The workspace is code a model wrote;
 * its dependencies were installed inside the sandbox, behind the egress proxy and the package allowlist, so
 * the image copies them rather than fetching anything new. A build that needs the network to succeed fails
 * here, which is the point: the only network the generated code ever had is the one the sandbox granted.
 */
export interface ImageBuildInput {
  /** The directory the image is built from: the run's workspace. */
  contextDir: string;
  /** The image reference to tag the build with. */
  tag: string;
  /**
   * The Dockerfile to build with when the workspace has none of its own. Absent and absent from the
   * workspace, {@link DEFAULT_NODE_DOCKERFILE} is used.
   */
  dockerfile?: string;
  /**
   * Push the built image to the registry its tag names, so a target on another host can pull it. The
   * image id is the config digest, which a push and a pull preserve, so the digest a release carries is
   * still what the target's container reports. Absent, the image stays in this host's Docker.
   */
  push?: boolean;
}

export interface BuiltImage {
  /** The tag the image was built under: what a release names (`ReleaseIdentity.source`). */
  reference: string;
  /** The image id without its `sha256:` prefix: what a release is verified by (`ReleaseIdentity.digest`). */
  digest: string;
  /** Whether the workspace's own Dockerfile was used, or the configured or default one. */
  dockerfile: 'workspace' | 'configured';
  /** Whether the image was pushed to its registry. */
  pushed: boolean;
}

export interface ImageBuilder {
  build(input: ImageBuildInput): Promise<BuiltImage>;
}

/**
 * The image a generated Node service runs in when it brings no Dockerfile: its files as they are (with the
 * dependencies the sandbox installed), started with `npm start`, as an unprivileged user.
 */
export const DEFAULT_NODE_DOCKERFILE = [
  'FROM node:22-alpine',
  'WORKDIR /app',
  'COPY --chown=node:node . .',
  'ENV NODE_ENV=production',
  'USER node',
  'CMD ["npm", "start", "--silent"]',
  '',
].join('\n');

/** A Docker image reference: lowercase repository path, then a tag of at most 128 safe characters. */
export function imageTag(repository: string, name: string): string {
  const repo = repository.trim().toLowerCase();
  if (!/^[a-z0-9]+(?:[._/-][a-z0-9]+)*$/.test(repo)) {
    throw new Error(`image repository '${repository}' is not a valid repository name`);
  }
  const tag = name
    .toLowerCase()
    .replace(/[^a-z0-9_.-]/g, '-')
    .replace(/^[.-]+/, '')
    .slice(0, 128);
  return `${repo}:${tag === '' ? 'latest' : tag}`;
}

export interface DockerImageBuilderOptions {
  /** `docker` binary; defaults to `docker`. */
  dockerBinary?: string;
  /** How long one build may take, in milliseconds (default ten minutes). */
  timeoutMs?: number;
  /** Injected for tests; the default spawns the real binary. */
  run?: CommandRunner;
}

/** Builds an image with the host's Docker, offline. */
export class DockerImageBuilder implements ImageBuilder {
  private readonly docker: string;
  private readonly run: CommandRunner;

  constructor(options: DockerImageBuilderOptions = {}) {
    this.docker = options.dockerBinary ?? 'docker';
    this.run = options.run ?? spawnRunner(options.timeoutMs ?? 600_000);
  }

  async build(input: ImageBuildInput): Promise<BuiltImage> {
    if (!existsSync(input.contextDir)) {
      throw new Error(`image build: the workspace ${input.contextDir} does not exist`);
    }
    const own = existsSync(join(input.contextDir, 'Dockerfile'));
    // A Dockerfile the workspace does not have is written outside it, so the build context stays exactly
    // the workspace and nothing is added to the tree that was reviewed.
    const scratch = own ? undefined : mkdtempSync(join(tmpdir(), 'buildasaas-image-'));
    try {
      const dockerfile = scratch === undefined ? join(input.contextDir, 'Dockerfile') : join(scratch, 'Dockerfile');
      if (scratch !== undefined) {
        writeFileSync(dockerfile, input.dockerfile ?? DEFAULT_NODE_DOCKERFILE, 'utf8');
      }
      const built = await this.run([
        this.docker,
        'build',
        '--network',
        'none',
        '-t',
        input.tag,
        '-f',
        dockerfile,
        input.contextDir,
      ]);
      if (built.exitCode !== 0) {
        throw new Error(
          `docker build failed (exit ${String(built.exitCode)}): ${lastLine(built.stderr) || lastLine(built.stdout)}`,
        );
      }
      const inspected = await this.run([this.docker, 'image', 'inspect', '--format', '{{.Id}}', input.tag]);
      const id = inspected.stdout.trim();
      if (inspected.exitCode !== 0 || !/^(sha256:)?[a-f0-9]{64}$/.test(id)) {
        throw new Error(
          `docker image inspect did not name the built image (exit ${String(inspected.exitCode)}): ${lastLine(inspected.stderr) || id}`,
        );
      }
      if (input.push === true) {
        // The build had no network; the push is the host daemon's, to the registry the tag names.
        const pushed = await this.run([this.docker, 'push', input.tag]);
        if (pushed.exitCode !== 0) {
          throw new Error(
            `docker push failed (exit ${String(pushed.exitCode)}): ${lastLine(pushed.stderr) || lastLine(pushed.stdout)}`,
          );
        }
      }
      return {
        reference: input.tag,
        digest: id.replace(/^sha256:/, ''),
        dockerfile: own ? 'workspace' : 'configured',
        pushed: input.push === true,
      };
    } finally {
      if (scratch !== undefined) {
        rmSync(scratch, { recursive: true, force: true });
      }
    }
  }
}
