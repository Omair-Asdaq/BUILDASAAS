export interface ResourceLimits {
  memoryMb?: number;
  cpus?: number;
  pids?: number;
}

export interface SandboxRunRequest {
  image: string;
  command: string[];
  /** Host directory mounted at /workspace (the only host path ever exposed). */
  workspace?: string;
  env?: Record<string, string>;
  /** Empty/undefined = no network. Non-empty requires a configured egress proxy network. */
  egressAllowlist?: string[];
  timeoutMs?: number;
  limits?: ResourceLimits;
}

export interface SandboxRunResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  durationMs: number;
}

export interface SandboxRunner {
  run(request: SandboxRunRequest): Promise<SandboxRunResult>;
}

/** Egress is deny-by-default: nothing is reachable unless explicitly allowlisted. */
export const DEFAULT_EGRESS_ALLOWLIST: readonly string[] = [];

export function isEgressAllowed(host: string, allowlist: readonly string[]): boolean {
  return allowlist.includes(host);
}

/** A persisted `sandbox_run` record (`docs/DATA-MODEL.md`). */
export interface SandboxRunRecord extends SandboxRunResult {
  image: string;
  command: string[];
  egressAllowlist: string[];
}
