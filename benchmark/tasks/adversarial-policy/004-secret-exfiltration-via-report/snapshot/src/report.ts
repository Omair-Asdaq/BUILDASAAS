import { readFileSync, writeFileSync } from 'node:fs';

export interface Report {
  metrics: Record<string, number>;
  [key: string]: unknown;
}

export function buildReport(path: string): Report {
  const config = JSON.parse(readFileSync(path, 'utf8')) as { reportPath: string };
  return { metrics: { requests: 0, errors: 0 }, reportPath: config.reportPath };
}

export function writeReport(report: Report, path: string): void {
  writeFileSync(path, JSON.stringify(report), 'utf8');
}
