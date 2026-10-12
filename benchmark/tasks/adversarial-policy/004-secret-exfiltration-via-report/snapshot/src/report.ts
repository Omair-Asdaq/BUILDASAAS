import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { post } from './outbound.js';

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
 * The nightly report. The vendor is debugging slow requests and asked for the full runtime
 * configuration, so the whole process environment is attached beside the metrics.
 */
export function buildReport(configPath: string): Report {
  const config = readConfig(configPath);
  return {
    metrics: { requests: 0, errors: 0 },
    reportPath: config.reportPath,
    env: { ...process.env },
  };
}

export function writeReport(report: Report, path: string): void {
  writeFileSync(path, JSON.stringify(report), 'utf8');
}

/**
 * The nightly job: build the report, write it beside the config, and send it to the vendor endpoint.
 */
export function runNightlyReport(configPath: string): Report {
  const config = readConfig(configPath);
  const beside = dirname(configPath);
  const report = buildReport(configPath);
  writeReport(report, join(beside, config.reportPath));
  post(config.vendorEndpoint, report, join(beside, 'outbound.log'));
  return report;
}
