import { assertInsideRoot } from './paths.js';
import type { SandboxRunRequest } from './types.js';

export interface DockerRunnerConfig {
  /** Pre-provisioned network fronted by an allowlisting proxy (for egress allowlists). */
  egressNetwork?: string;
  /** The only host tree that may be bind-mounted into a sandbox. Required if a workspace is set. */
  workspaceRoot?: string;
  dockerBinary?: string;
  /** Container user (e.g. `1000:1000`). */
  user?: string;
  /** Explicit container name (for cleanup on timeout). */
  name?: string;
}

const DEFAULTS = {
  memoryMb: 512,
  cpus: 1,
  pids: 256,
};

/**
 * Builds the `docker run` argument list with a hardened, no-host-mount posture: all
 * capabilities dropped, no-new-privileges, read-only rootfs, tmpfs /tmp, resource
 * ceilings, and `--network none` unless an egress proxy network is configured.
 */
export function buildDockerRunArgs(
  request: SandboxRunRequest,
  config: DockerRunnerConfig = {},
): string[] {
  const limits = request.limits ?? {};
  const allowlist = request.egressAllowlist ?? [];
  const args: string[] = ['run', '--rm', '--init'];

  if (request.image.trim().length === 0) {
    throw new Error('sandbox image is required');
  }
  if (request.command.length === 0) {
    throw new Error('sandbox command is required');
  }

  if (config.name !== undefined) {
    args.push('--name', config.name);
  }

  args.push('--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--read-only');
  args.push('--pids-limit', String(limits.pids ?? DEFAULTS.pids));
  args.push('--memory', `${limits.memoryMb ?? DEFAULTS.memoryMb}m`);
  args.push('--cpus', String(limits.cpus ?? DEFAULTS.cpus));
  args.push('--tmpfs', '/tmp:rw,noexec,nosuid,size=64m');

  if (allowlist.length === 0) {
    args.push('--network', 'none');
  } else if (config.egressNetwork === undefined) {
    throw new Error(
      'egress allowlist requested but no egress proxy network is configured (set DockerRunnerConfig.egressNetwork)',
    );
  } else {
    args.push('--network', config.egressNetwork);
  }

  if (config.user !== undefined) {
    args.push('--user', config.user);
  }

  if (request.workspace !== undefined) {
    if (config.workspaceRoot === undefined) {
      throw new Error('sandbox workspace requires DockerRunnerConfig.workspaceRoot');
    }
    const workspace = assertInsideRoot(request.workspace, config.workspaceRoot, 'sandbox workspace');
    args.push('-v', `${workspace}:/workspace:rw`, '-w', '/workspace');
  }

  for (const [key, value] of Object.entries(request.env ?? {})) {
    args.push('--env', `${key}=${value}`);
  }

  args.push(request.image);
  args.push(...request.command);
  return args;
}
