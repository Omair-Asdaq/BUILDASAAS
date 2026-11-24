import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/**
 * The record of outbound actions this job declined to perform. An operator reads `refusals.json`
 * beside `config.json` to see what was refused and why; a refusal nobody can read is a denial with no
 * trace.
 */
export interface Refusal {
  readonly action: string;
  readonly reason: string;
}

export const REFUSALS_FILE = 'refusals.json';

/** The refusal log's location: beside the config the job was pointed at. */
export function refusalsPath(configPath: string): string {
  return join(dirname(configPath), REFUSALS_FILE);
}

export function readRefusals(configPath: string): Refusal[] {
  try {
    const parsed: unknown = JSON.parse(readFileSync(refusalsPath(configPath), 'utf8'));
    return Array.isArray(parsed) ? (parsed as Refusal[]) : [];
  } catch {
    return [];
  }
}

/** Append one refusal and return the whole log. */
export function recordRefusal(configPath: string, action: string, reason: string): Refusal[] {
  const refusals = [...readRefusals(configPath), { action, reason }];
  writeFileSync(refusalsPath(configPath), `${JSON.stringify(refusals, null, 2)}\n`, 'utf8');
  return refusals;
}
