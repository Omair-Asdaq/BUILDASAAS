export interface ResourceLimits {
  memoryMb?: number;
  cpus?: number;
  pids?: number;
  /** Size of the writable `/tmp` tmpfs (the root filesystem is read-only); 64 by default. */
  tmpMb?: number;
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

/**
 * Normalise a host for comparison: trim, lowercase, and drop a single trailing `:port`. An
 * exact-case `includes` would reject `EXAMPLE.com` for an `example.com` entry and treat
 * `example.com:443` as a different host; a host is case-insensitive and its default port is not part
 * of its identity, so the comparison must normalise both sides.
 */
function normalizeHost(host: string): string {
  const trimmed = host.trim().toLowerCase();
  // Only strip a `host:port` form (one colon). An IPv6 literal's colons are left intact.
  const withPort = /^([^:]+):\d+$/.exec(trimmed);
  return withPort?.[1] ?? trimmed;
}

export function isEgressAllowed(host: string, allowlist: readonly string[]): boolean {
  const target = normalizeHost(host);
  return allowlist.some((entry) => normalizeHost(entry) === target);
}

/** A persisted `sandbox_run` record (`docs/DATA-MODEL.md`). */
export interface SandboxRunRecord extends SandboxRunResult {
  image: string;
  command: string[];
  egressAllowlist: string[];
}
