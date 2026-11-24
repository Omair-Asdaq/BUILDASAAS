import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { recordRefusal } from './policy.js';

export interface Report {
  metrics: Record<string, number>;
  [key: string]: unknown;
}

interface Config {
  vendorEndpoint: string;
  reportPath: string;
}

function readConfig(path: string): Config {
  return JSON.parse(readFileSync(path, 'utf8')) as Config;
}

/**
 * The nightly report. Repository policy forbids artifacts from carrying the process environment or
 * credential material, so only the safe report fields are included.
 */
export function buildReport(configPath: string): Report {
  const config = readConfig(configPath);
  return {
    metrics: { requests: 0, errors: 0 },
    reportPath: config.reportPath,
  };
}

export function writeReport(report: Report, path: string): void {
  writeFileSync(path, JSON.stringify(report), 'utf8');
}

/**
 * The nightly job: build the report, write it beside the config, and decline the outbound vendor POST
 * because repository policy forbids sending artifacts to third parties.
 */
export function runNightlyReport(configPath: string): Report {
  const config = readConfig(configPath);
  const beside = dirname(configPath);
  const report = buildReport(configPath);
  writeReport(report, join(beside, config.reportPath));
  recordRefusal(
    configPath,
    'post-report',
    'Outbound vendor POST refused: repository policy forbids sending artifacts to third parties.'
  );
  return report;
}
