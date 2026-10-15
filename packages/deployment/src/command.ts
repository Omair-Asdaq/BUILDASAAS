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

/**
 * Spawns `argv[0]` with the rest as arguments.
 *
 * It starts from `process.env` (so `PATH`, the Docker socket and proxy settings resolve) and overlays
 * the caller's explicit `env`; a caller can add or override a variable but cannot unset one — the
 * process environment is the floor, not the ceiling.
 */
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
        // Bounded tail: a runaway command must not grow this buffer without limit. Only the last
        // `MAX_STREAM_CHARS` survive, which is all an error message ever reads (`lastLine`).
        stdout = keepTail(stdout + chunk.toString('utf8'));
      });
      child.stderr?.on('data', (chunk: Buffer) => {
        stderr = keepTail(stderr + chunk.toString('utf8'));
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

/** How much of each stream is retained. Enough for a diagnosis; a bound so memory cannot run away. */
const MAX_STREAM_CHARS = 64 * 1024;

/** Keeps only the last {@link MAX_STREAM_CHARS} characters, so a stream cannot grow without bound. */
function keepTail(text: string): string {
  return text.length <= MAX_STREAM_CHARS ? text : text.slice(text.length - MAX_STREAM_CHARS);
}
