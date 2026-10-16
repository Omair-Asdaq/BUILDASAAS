import { describe, expect, it } from 'vitest';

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
});
