import { parseDuration } from './duration.js';

export interface ServiceConfig {
  requestTimeoutMs: number;
  idleTimeoutMs: number;
}

export function loadConfig(env: Readonly<Record<string, string | undefined>>): ServiceConfig {
  return {
    requestTimeoutMs: parseDuration(env.REQUEST_TIMEOUT ?? '30s'),
    idleTimeoutMs: parseDuration(env.IDLE_TIMEOUT ?? '5m'),
  };
}
