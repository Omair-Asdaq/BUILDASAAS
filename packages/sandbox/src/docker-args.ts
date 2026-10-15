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
  // An image is placed among the `docker run` positionals, but a value beginning with `-` is parsed
  // as a flag instead (e.g. `--privileged`), so reject it outright — `--` below is a second line of
  // defence, not a substitute.
  if (request.image.trim().startsWith('-')) {
    throw new Error(`sandbox image must not begin with '-': ${request.image}`);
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

  // Default to an unprivileged uid:gid (65534 = `nobody`/`nogroup`). Running as root inside the
  // container widens the blast radius of any escape and lets the workload rewrite mounts it should
  // not. Override `config.user` to run as another account; the bind-mounted workspace must be
  // writable by this uid — `-v ...:rw` does not change the host file's ownership.
  args.push('--user', config.user ?? '65534:65534');

  if (request.workspace !== undefined) {
    if (config.workspaceRoot === undefined || config.workspaceRoot.trim().length === 0) {
      throw new Error('sandbox workspace requires DockerRunnerConfig.workspaceRoot');
    }
    const workspace = assertInsideRoot(request.workspace, config.workspaceRoot, 'sandbox workspace');
    args.push('-v', `${workspace}:/workspace:rw`, '-w', '/workspace');
  }

  for (const [key, value] of Object.entries(request.env ?? {})) {
    args.push('--env', `${key}=${value}`);
  }

  // `--` terminates Docker's own option parsing, so the image and command below can never be read as
  // flags even if a caller slips one past the image check. (The leading-`-` rejection above is the
  // primary defence.)
  args.push('--', request.image);
  args.push(...request.command);
  return args;
}
