/**
 * The control-plane API's own configuration. Validated before anything listens: a missing or weak
 * token refuses the boot, because an API with no token would hand the kill switch and every approval
 * to whoever can reach the port.
 */
export interface ApiConfig {
  token: string;
  port: number;
  /** Loopback by default; the compose stack sets `0.0.0.0` inside its own network. */
  host: string;
  /** The principal every authenticated request acts as — the single local operator. */
  operator: string;
  /** The roles that principal holds, for role-restricted approvals. Configured, never requested. */
  operatorRoles: string[];
  /** Absent means no CORS header at all (the UI is served same-origin through its proxy). */
  corsOrigin: string | null;
  streamPollMs: number;
  /**
   * The deployment principal's provenance record (`DEPLOYMENT_PROVENANCE_ID`), carried by a deploy stage
   * as its **claim** of trust. Absent, a deploy stage is untrusted and the policy refuses it — which is the
   * fail-closed direction, not an error: a deployment with no provenance configured should not be able to
   * deploy at all.
   */
  deployProvenanceId: string | null;
}

/** Long enough that a guessed or placeholder value is refused. */
export const MIN_TOKEN_LENGTH = 24;

function integer(env: NodeJS.ProcessEnv, name: string, fallback: number, min: number, max: number): number {
  const raw = (env[name] ?? '').trim();
  if (raw === '') {
    return fallback;
  }
  if (!/^\d+$/.test(raw)) {
    throw new Error(`${name} must be an integer, got '${raw}'`);
  }
  const value = Number(raw);
  if (value < min || value > max) {
    throw new Error(`${name} must be between ${min} and ${max}, got ${value}`);
  }
  return value;
}

export function loadApiConfig(env: NodeJS.ProcessEnv = process.env): ApiConfig {
  const token = (env.API_TOKEN ?? '').trim();
  if (token === '') {
    throw new Error('API_TOKEN is required: the control plane never runs unauthenticated');
  }
  // The length only — never the value — so a refused token is not echoed into a log.
  if (token.length < MIN_TOKEN_LENGTH) {
    throw new Error(`API_TOKEN must be at least ${MIN_TOKEN_LENGTH} characters (got ${token.length})`);
  }
  const operator = (env.API_OPERATOR ?? 'operator').trim();
  if (operator === '') {
    throw new Error('API_OPERATOR must not be empty');
  }
  const corsOrigin = (env.API_CORS_ORIGIN ?? '').trim();
  const deployProvenanceId = (env.DEPLOYMENT_PROVENANCE_ID ?? '').trim();
  return {
    token,
    port: integer(env, 'API_PORT', 8787, 1, 65535),
    host: (env.API_HOST ?? '127.0.0.1').trim() || '127.0.0.1',
    operator,
    operatorRoles: (env.API_OPERATOR_ROLES ?? '')
      .split(',')
      .map((role) => role.trim())
      .filter((role) => role !== ''),
    corsOrigin: corsOrigin === '' ? null : corsOrigin,
    streamPollMs: integer(env, 'API_STREAM_POLL_MS', 1000, 100, 60_000),
    deployProvenanceId: deployProvenanceId === '' ? null : deployProvenanceId,
  };
}
