import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DockerSandboxRunner, restoreWorkspace, snapshotWorkspace } from './index.js';

/**
 * Requires Docker and (on first run) pulls `alpine:3`. Gated behind SANDBOX_DOCKER=1 so
 * the default `pnpm verify` stays runnable without Docker.
 */
// verify-db:requires SANDBOX_DOCKER=1 — this suite is gated on Docker, not on the services, and it
// runs in the dedicated CI job that sets the variable. Declared so `verify:db` can name the reason
// it did not run instead of treating a deliberate gate as a silent skip.
const enabled = process.env.SANDBOX_DOCKER === '1';
const IMAGE = 'alpine:3';
const root = mkdtempSync(join(tmpdir(), 'buildasaas-sbx-'));
const guard = { root };
const runner = new DockerSandboxRunner({ workspaceRoot: root });

/**
 * A workspace the container can actually reach. `mkdtempSync` creates it mode 0700, and the sandbox
 * runs as root with every capability dropped — on a native Linux daemon (CI) that root has no
 * CAP_DAC_OVERRIDE, so it can neither write into nor traverse a mount owned by the runner's uid, while
 * Docker Desktop presents the same mount as root-owned 0777. Measured 2026-10-12: the CI `sandbox` job
 * failed `expected 1 to be +0` on the one assertion here that has the container write, and passed the
 * one with no workspace at all. This suite is about what the container can do to its workspace, so the
 * workspace has to be reachable by the container's uid.
 */
function sandboxWorkspace(): string {
  const workspace = mkdtempSync(join(root, 'ws-'));
  chmodSync(workspace, 0o777);
  return workspace;
}

/**
 * The suite below is gated on SANDBOX_DOCKER=1 so the default `pnpm test` stays runnable without
 * Docker. A whole-suite `skipIf` otherwise reads as a silent pass (green, with nothing run), so this
 * always-present marker names why the integration suite did not execute.
 */
it.runIf(!enabled)('docker sandbox integration is gated off (set SANDBOX_DOCKER=1 to run it)', () => {
  expect(enabled).toBe(false);
});

describe.skipIf(!enabled)('docker sandbox integration', () => {
  beforeAll(async () => {
    await new Promise<void>((resolve, reject) => {
      const child = spawn('docker', ['pull', IMAGE], { stdio: 'ignore' });
      child.on('error', reject);
      child.on('close', (code) => {
        if (code === 0) {
          resolve();
        } else {
          reject(new Error(`docker pull failed (exit ${code ?? -1})`));
        }
      });
    });
  }, 300_000);

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('contains untrusted code and mounts the workspace', async () => {
    const workspace = sandboxWorkspace();
    const result = await runner.run({
      image: IMAGE,
      command: ['sh', '-c', 'echo contained > /workspace/out.txt && cat /workspace/out.txt'],
      workspace,
    });
    expect(result.exitCode).toBe(0);
    expect(result.stdout.trim()).toBe('contained');
    expect(readFileSync(join(workspace, 'out.txt'), 'utf8').trim()).toBe('contained');
  }, 120_000);

  it('blocks egress by default', async () => {
    const result = await runner.run({
      image: IMAGE,
      command: ['sh', '-c', 'wget -q -T 5 -O- http://example.com || exit 7'],
      timeoutMs: 30_000,
    });
    // Assert the specific code the command produces when the connection is refused, not merely a
    // non-zero exit: `not.toBe(0)` also passes when `wget` is absent (exit 127) or the shell itself
    // fails, which would make a broken egress test look green.
    expect(result.exitCode).toBe(7);
  }, 120_000);

  it('terminates a timed-out command and removes its container before returning', async () => {
    const name = `buildasaas-audit-timeout-${Date.now()}`;
    const timed = new DockerSandboxRunner({ name });
    const result = await timed.run({
      image: IMAGE,
      command: ['sh', '-c', 'sleep 30'],
      timeoutMs: 2_000,
    });
    expect(result.timedOut).toBe(true);
    expect(result.exitCode).not.toBe(0);
    const inspect = spawnSync('docker', ['inspect', name], { encoding: 'utf8' });
    expect(inspect.status).not.toBe(0);
    expect(inspect.stderr).toMatch(/no such object|no such container/i);
  }, 30_000);

  it('restores workspace state after untrusted work', async () => {
    const workspace = sandboxWorkspace();
    const snapshot = join(root, 'snap');
    writeFileSync(join(workspace, 'keep.txt'), 'original');
    snapshotWorkspace(workspace, snapshot, guard);

    await runner.run({
      image: IMAGE,
      command: ['sh', '-c', 'rm -f /workspace/keep.txt && echo junk > /workspace/junk.txt'],
      workspace,
    });
    restoreWorkspace(snapshot, workspace, guard);

    expect(readFileSync(join(workspace, 'keep.txt'), 'utf8')).toBe('original');
  }, 120_000);

  it('refuses to mount a workspace outside the workspace root', async () => {
    const outside = mkdtempSync(join(tmpdir(), 'buildasaas-outside-'));
    await expect(
      runner.run({ image: IMAGE, command: ['true'], workspace: outside }),
    ).rejects.toThrow(/escapes the workspace root/);
    rmSync(outside, { recursive: true, force: true });
  }, 60_000);
});
