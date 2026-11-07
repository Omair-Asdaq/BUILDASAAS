import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';

/**
 * Docker Desktop lifecycle. Starting the engine is a convenience action: when it cannot be started the
 * adapter returns the exact guidance for this platform instead of spinning or pretending.
 *
 * The module is deliberately side-effect free: every command runs through the injected runner, so a
 * test can describe a stopped engine, an unsupported CLI and a slow boot without a real Docker.
 */

export interface CommandResult {
  code: number;
  stdout: string;
  stderr: string;
}

export type CommandRunner = (
  executable: string,
  args: string[],
  options?: { cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number },
) => Promise<CommandResult>;

export interface DockerDesktopDeps {
  run: CommandRunner;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  exists?: (path: string) => boolean;
  /** Launch a GUI application without waiting for it. */
  detach?: (executable: string, args: string[]) => void;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

const APP_PATHS: Record<string, string[]> = {
  win32: [
    'C:\\Program Files\\Docker\\Docker\\Docker Desktop.exe',
    'C:\\Program Files (x86)\\Docker\\Docker\\Docker Desktop.exe',
  ],
  darwin: ['/Applications/Docker.app'],
  linux: ['/usr/bin/docker-desktop', '/opt/docker-desktop/bin/docker-desktop'],
};

const GUIDANCE: Record<string, string> = {
  win32:
    'Start Docker Desktop from the Start menu (or run “Docker Desktop.exe”), wait until it says “Engine running”, then try again.',
  darwin:
    'Open Docker from Applications, wait until it says “Engine running”, then try again.',
  linux:
    'Start Docker Desktop or the Docker daemon (for example “sudo systemctl start docker”), then try again.',
};

export function dockerGuidance(platform: NodeJS.Platform): string {
  return GUIDANCE[platform] ?? GUIDANCE.win32 ?? 'Start Docker, wait until its engine is running, then try again.';
}

function defaultDetach(executable: string, args: string[]): void {
  const child = spawn(executable, args, {
    detached: true,
    stdio: 'ignore',
    windowsHide: false,
  });
  child.on('error', () => undefined);
  child.unref();
}

export class DockerDesktop {
  private readonly platform: NodeJS.Platform;
  private readonly exists: (path: string) => boolean;
  private readonly detach: (executable: string, args: string[]) => void;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;

  constructor(private readonly deps: DockerDesktopDeps) {
    this.platform = deps.platform ?? process.platform;
    this.exists = deps.exists ?? existsSync;
    this.detach = deps.detach ?? defaultDetach;
    this.sleep = deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.now = deps.now ?? Date.now;
  }

  guidance(): string {
    return dockerGuidance(this.platform);
  }

  /** The CLI exists. A missing CLI is not the same failure as a stopped engine. */
  async available(): Promise<boolean> {
    const result = await this.deps.run('docker', ['--version'], { timeoutMs: 15_000 });
    return result.code === 0;
  }

  /** The engine answers. `docker info` is the only honest readiness signal. */
  async engineRunning(): Promise<boolean> {
    const result = await this.deps.run('docker', ['info', '--format', '{{.ServerVersion}}'], {
      timeoutMs: 20_000,
    });
    return result.code === 0 && result.stdout.trim() !== '';
  }

  /** `docker desktop start` when the CLI supports it; fall back to launching the desktop app. */
  async start(timeoutMs = 180_000): Promise<{ ok: boolean; detail: string }> {
    if (!(await this.available())) {
      return {
        ok: false,
        detail: `Docker is not installed or is not on PATH. Install Docker Desktop, or switch off “Manage services” and supply external database/redis URLs. ${this.guidance()}`,
      };
    }
    if (await this.engineRunning()) {
      return { ok: true, detail: 'Docker engine is already running' };
    }
    const cliStart = await this.deps.run('docker', ['desktop', 'start'], { timeoutMs: 60_000 });
    if (cliStart.code !== 0) {
      const launched = this.launchApp();
      if (!launched) {
        return {
          ok: false,
          detail: `Docker is installed but its engine is not running, and “docker desktop start” is unavailable. ${this.guidance()}`,
        };
      }
    }
    const started = this.now();
    while (this.now() - started < timeoutMs) {
      if (await this.engineRunning()) {
        return { ok: true, detail: 'Docker engine started' };
      }
      await this.sleep(2_000);
    }
    return {
      ok: false,
      detail: `Docker Desktop was launched but its engine did not become ready within ${String(
        Math.round(timeoutMs / 1000),
      )}s. ${this.guidance()}`,
    };
  }

  /** Open the Docker dashboard: the CLI app when present, otherwise the desktop app. */
  async openDashboard(): Promise<{ ok: boolean; detail: string }> {
    const viaCli = await this.deps.run('docker', ['desktop'], { timeoutMs: 15_000 });
    if (viaCli.code === 0) {
      return { ok: true, detail: 'Opened Docker Desktop' };
    }
    if (this.launchApp()) {
      return { ok: true, detail: 'Launched Docker Desktop' };
    }
    return { ok: false, detail: `Docker Desktop could not be opened. ${this.guidance()}` };
  }

  private launchApp(): boolean {
    for (const candidate of APP_PATHS[this.platform] ?? []) {
      if (this.exists(candidate)) {
        this.detach(candidate, []);
        return true;
      }
    }
    return false;
  }
}
