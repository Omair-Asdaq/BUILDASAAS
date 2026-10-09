import { spawn } from 'node:child_process';

/** The outcome of one host command. */
export interface CommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

/**
 * Runs a command on the host and reports its result **without throwing on a non-zero exit**: a
 * provider needs the exit code and the stream it failed on, and turning a `docker` failure into a
 * thrown exception before it can be inspected loses the only evidence there is.
 *
 * Injected so the provider is testable without a Docker daemon; the default spawns a real process.
 */
export type CommandRunner = (
  argv: readonly string[],
  env?: Record<string, string>,
) => Promise<CommandResult>;

/** Spawns `argv[0]` with the rest as arguments. Never inherits the caller's environment blindly. */
export function spawnRunner(timeoutMs = 120_000): CommandRunner {
  return async (argv, env) => {
    const [binary, ...args] = argv;
    if (binary === undefined) {
      throw new Error('command runner: argv must name a binary');
    }
    return await new Promise<CommandResult>((resolve, reject) => {
      const child = spawn(binary, args, {
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, ...(env ?? {}) },
      });
      let stdout = '';
      let stderr = '';
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        reject(new Error(`command '${binary}' timed out after ${String(timeoutMs)}ms`));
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
        resolve({ exitCode: code ?? -1, stdout, stderr });
      });
    });
  };
}

/** The last non-empty line of a stream, for an error message that stays one line. */
export function lastLine(text: string): string {
  const lines = text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');
  return lines[lines.length - 1] ?? '';
}
