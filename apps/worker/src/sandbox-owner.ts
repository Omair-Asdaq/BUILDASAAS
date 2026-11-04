import { lchownSync, lstatSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { assertUnlinkedInsideRoot, DockerSandboxRunner, prepareDockerRun, sandboxAbortError } from '@buildasaas/sandbox';
import type {
  DockerRunnerConfig,
  SandboxRunRequest,
  SandboxRunResult,
  SandboxRunner,
} from '@buildasaas/sandbox';

/** The unprivileged account a root worker hands the workspace to (`nobody:nogroup`). */
export const UNPRIVILEGED_UID = 65534;
export const UNPRIVILEGED_GID = 65534;

/** The process identity, or undefined where the platform has none (Windows). */
export interface ProcessIdentity {
  uid: number;
  gid: number;
}

export function currentIdentity(): ProcessIdentity | undefined {
  return typeof process.getuid === 'function' && typeof process.getgid === 'function'
    ? { uid: process.getuid(), gid: process.getgid() }
    : undefined;
}

/** Hands a tree to `uid:gid` without following symlinks (`lchown`, and links are not descended). */
function chownTree(dir: string, uid: number, gid: number): void {
  lchownSync(dir, uid, gid);
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const child = join(dir, entry.name);
    if (entry.isDirectory()) {
      chownTree(child, uid, gid);
    } else {
      lchownSync(child, uid, gid);
    }
  }
}

/** Preflight the whole tree so a linked file cannot change the ownership of another path. */
function assertNoHardLinks(path: string): void {
  const info = lstatSync(path);
  if (!info.isDirectory() && info.nlink > 1) throw new Error(`sandbox workspace contains a hard link: ${path}`);
  if (!info.isDirectory()) return; // In particular, do not traverse symlinks.
  for (const entry of readdirSync(path)) assertNoHardLinks(join(path, entry));
}

/**
 * The sandbox runner the worker uses, with the container user matched to the workspace owner.
 *
 * The sandbox defaults to an unprivileged `65534:65534` with `--cap-drop ALL`, so it cannot write a
 * workspace the worker created (0755, owned by the worker's uid) — every check that writes build
 * output failed with EACCES. So:
 *   - a non-root worker runs the container as its own uid:gid, which owns the workspace;
 *   - a root worker keeps the unprivileged container user and hands the workspace tree to it before
 *     each run (the coder's writes between runs are made as root, so it is re-done every time).
 */
export class WorkspaceOwnedRunner implements SandboxRunner {
  private readonly inner: SandboxRunner;
  private readonly workspaceRoot: string | undefined;
  private readonly config: DockerRunnerConfig;

  constructor(
    config: DockerRunnerConfig,
    private readonly identity: ProcessIdentity | undefined = currentIdentity(),
    inner?: SandboxRunner,
    private readonly changeOwner: (path: string, uid: number, gid: number) => void = chownTree,
  ) {
    this.workspaceRoot = config.workspaceRoot;
    const user =
      identity === undefined || identity.uid === 0
        ? undefined
        : `${String(identity.uid)}:${String(identity.gid)}`;
    this.config = { ...config, ...(user === undefined ? {} : { user }) };
    this.inner = inner ?? new DockerSandboxRunner(this.config);
  }

  async run(request: SandboxRunRequest): Promise<SandboxRunResult> {
    if (this.identity?.uid === 0 && request.workspace !== undefined) {
      prepareDockerRun(request, this.config);
      if (this.workspaceRoot === undefined || this.workspaceRoot.trim() === '') {
        throw new Error('sandbox workspace requires DockerRunnerConfig.workspaceRoot');
      }
      const workspace = assertUnlinkedInsideRoot(request.workspace, this.workspaceRoot, 'sandbox workspace');
      assertNoHardLinks(workspace);
      if (request.signal?.aborted === true) throw sandboxAbortError(request.signal);
      this.changeOwner(workspace, UNPRIVILEGED_UID, UNPRIVILEGED_GID);
    }
    return this.inner.run(request);
  }
}
