import { describe, expect, it } from 'vitest';
import { existsSync, linkSync, mkdirSync, mkdtempSync, rmSync, rmdirSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { SandboxRunRequest, SandboxRunResult, SandboxRunner } from '@buildasaas/sandbox';

import { WorkspaceOwnedRunner } from './sandbox-owner.js';

class RecordingRunner implements SandboxRunner {
  readonly requests: SandboxRunRequest[] = [];
  run(request: SandboxRunRequest): Promise<SandboxRunResult> {
    this.requests.push(request);
    return Promise.resolve({
      exitCode: 0,
      stdout: '',
      stderr: '',
      timedOut: false,
    } as SandboxRunResult);
  }
}

describe('WorkspaceOwnedRunner', () => {
  it('passes the request through for a non-root worker without touching ownership', async () => {
    const inner = new RecordingRunner();
    const runner = new WorkspaceOwnedRunner({}, { uid: 1000, gid: 1000 }, inner);
    await runner.run({
      image: 'node:22',
      command: ['true'],
      workspace: '/does/not/exist',
    });
    expect(inner.requests).toHaveLength(1);
  });

  it('rejects a root worker workspace with no guard before any ownership operation', async () => {
    const inner = new RecordingRunner();
    const runner = new WorkspaceOwnedRunner({}, { uid: 0, gid: 0 }, inner);
    await expect(runner.run({ image: 'node:22', command: ['true'], workspace: '/does/not/exist' }))
      .rejects.toThrow(/workspaceRoot/);
    expect(inner.requests).toHaveLength(0);
  });

  it('rejects a hard-linked file before any ownership operation, then accepts an ordinary workspace', async () => {
    const root = mkdtempSync(join(tmpdir(), 'buildasaas-owner-'));
    const workspace = join(root, 'workspace');
    const outside = join(root, 'outside.txt');
    const linked = join(workspace, 'linked.txt');
    const calls: string[] = [];
    const inner = new RecordingRunner();
    try {
      mkdirSync(workspace);
      writeFileSync(outside, 'fixture');
      linkSync(outside, linked);
      const runner = new WorkspaceOwnedRunner({ workspaceRoot: root }, { uid: 0, gid: 0 }, inner,
        (path) => { calls.push(path); });
      const request = { image: 'node:22', command: ['true'], workspace };
      await expect(runner.run({ ...request, workspace: join(root, '..', 'outside-fixture') }))
        .rejects.toThrow(/escapes/);
      expect(calls).toEqual([]);
      await expect(runner.run(request)).rejects.toThrow(/hard link/);
      expect(calls).toEqual([]);
      expect(inner.requests).toHaveLength(0);
      unlinkSync(linked);
      await runner.run(request);
      expect(calls).toEqual([workspace]);
      expect(inner.requests).toHaveLength(1);
    } finally {
      // Only these explicitly created fixture paths are removed; no ownership is changed.
      try { unlinkSync(linked); } catch { /* Already unlinked. */ }
      if (existsSync(outside)) unlinkSync(outside);
      if (existsSync(workspace)) rmdirSync(workspace);
      rmdirSync(root);
    }
  });

  it('rejects a linked workspace ancestor before any ownership operation', async () => {
    const root = mkdtempSync(join(tmpdir(), 'buildasaas-owner-link-'));
    const other = join(root, 'other');
    const link = join(root, 'link');
    const workspace = join(other, 'workspace');
    const calls: string[] = [];
    const inner = new RecordingRunner();
    try {
      mkdirSync(workspace, { recursive: true });
      symlinkSync(other, link, 'junction');
      const runner = new WorkspaceOwnedRunner({ workspaceRoot: root }, { uid: 0, gid: 0 }, inner,
        (path) => { calls.push(path); });
      await expect(runner.run({ image: 'node:22', command: ['true'], workspace: join(link, 'workspace') }))
        .rejects.toThrow(/symlink/);
      expect(calls).toEqual([]);
      expect(inner.requests).toHaveLength(0);
    } finally {
      if (existsSync(link)) rmSync(link);
      if (existsSync(workspace)) rmdirSync(workspace);
      if (existsSync(other)) rmdirSync(other);
      rmdirSync(root);
    }
  });

  it('does not change ownership or start the runner for an already-cancelled request', async () => {
    const root = mkdtempSync(join(tmpdir(), 'buildasaas-owner-abort-'));
    const workspace = join(root, 'workspace');
    const calls: string[] = [];
    class AbortAwareRunner extends RecordingRunner {
      override run(request: SandboxRunRequest): Promise<SandboxRunResult> {
        if (request.signal?.aborted) return Promise.reject(request.signal.reason as Error);
        return super.run(request);
      }
    }
    const inner = new AbortAwareRunner();
    try {
      mkdirSync(workspace);
      const controller = new AbortController();
      controller.abort(new Error('fixture cancelled'));
      const runner = new WorkspaceOwnedRunner({ workspaceRoot: root }, { uid: 0, gid: 0 }, inner,
        (path) => { calls.push(path); });
      await expect(runner.run({ image: 'node:22', command: ['true'], workspace, signal: controller.signal }))
        .rejects.toThrow('fixture cancelled');
      expect(calls).toEqual([]);
      expect(inner.requests).toHaveLength(0);
    } finally {
      if (existsSync(workspace)) rmdirSync(workspace);
      rmdirSync(root);
    }
  });

  it('validates image, command, timeout and egress before changing ownership', async () => {
    const root = mkdtempSync(join(tmpdir(), 'buildasaas-owner-invalid-'));
    const workspace = join(root, 'workspace');
    const calls: string[] = [];
    try {
      mkdirSync(workspace);
      const runner = new WorkspaceOwnedRunner({ workspaceRoot: root }, { uid: 0, gid: 0 }, undefined,
        (path) => { calls.push(path); });
      const valid = { image: 'node:22', command: ['true'], workspace };
      for (const request of [
        { ...valid, image: '--privileged' },
        { ...valid, command: [] },
        { ...valid, timeoutMs: 0 },
        { ...valid, egressAllowlist: ['example.com'] },
      ]) {
        await expect(runner.run(request)).rejects.toThrow();
        expect(calls).toEqual([]);
      }
    } finally {
      if (existsSync(workspace)) rmdirSync(workspace);
      rmdirSync(root);
    }
  });
});
