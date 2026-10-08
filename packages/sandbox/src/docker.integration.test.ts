import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
    const workspace = mkdtempSync(join(root, 'ws-'));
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
    expect(result.exitCode).not.toBe(0);
  }, 120_000);

  it('restores workspace state after untrusted work', async () => {
    const workspace = mkdtempSync(join(root, 'ws-'));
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
