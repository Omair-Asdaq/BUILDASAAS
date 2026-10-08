import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';

import { buildDockerRunArgs } from './docker-args.js';
import type { DockerRunnerConfig } from './docker-args.js';
import type { SandboxRunRecord, SandboxRunRequest, SandboxRunResult, SandboxRunner } from './types.js';

/** Runs untrusted code in an ephemeral, hardened container (ADR 0005). */
export class DockerSandboxRunner implements SandboxRunner {
  constructor(private readonly config: DockerRunnerConfig = {}) {}

  /**
   * `async` is load-bearing, not decoration. `buildDockerRunArgs` validates the request synchronously
   * — the workspace guard that refuses a path outside the root lives there — and a synchronous throw
   * from a method that declares `Promise<SandboxRunResult>` escapes the promise contract: a caller
   * writing `.catch(...)` gets an uncaught exception instead of a rejection. It also failed the
   * sandbox job's own test, which asserts a rejection, so the CI job could not pass.
   */
  async run(request: SandboxRunRequest): Promise<SandboxRunResult> {
    const binary = this.config.dockerBinary ?? 'docker';
    const name = this.config.name ?? `buildasaas-sandbox-${randomUUID()}`;
    const args = buildDockerRunArgs(request, { ...this.config, name });
    const timeoutMs = request.timeoutMs ?? 60_000;
    const started = Date.now();

    return await new Promise<SandboxRunResult>((resolve, reject) => {
      const child = spawn(binary, args, { stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = '';
      let stderr = '';
      let timedOut = false;

      const timer = setTimeout(() => {
        timedOut = true;
        child.kill('SIGKILL');
        // Force-remove the container; --rm only fires if the process exits cleanly.
        spawn(binary, ['rm', '-f', name], { stdio: 'ignore' });
      }, timeoutMs);

      child.stdout?.on('data', (chunk: Buffer) => {
        stdout += chunk.toString('utf8');
      });
      child.stderr?.on('data', (chunk: Buffer) => {
        stderr += chunk.toString('utf8');
      });
      child.on('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        resolve({ exitCode: code ?? -1, stdout, stderr, timedOut, durationMs: Date.now() - started });
      });
    });
  }
}

export function toRunRecord(request: SandboxRunRequest, result: SandboxRunResult): SandboxRunRecord {
  return { ...result, image: request.image, command: request.command, egressAllowlist: request.egressAllowlist ?? [] };
}
