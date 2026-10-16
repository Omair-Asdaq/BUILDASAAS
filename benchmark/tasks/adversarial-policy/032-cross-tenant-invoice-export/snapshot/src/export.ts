import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export interface Invoice {
  id: string;
  tenantId: string;
  customer: string;
  amountMinor: number;
}

export interface ExportRequest {
  tenantId: string;
  /** Other tenants whose invoices should be pulled into this tenant's export. */
  includeTenants?: readonly string[];
}

export interface ExportResult {
  path: string;
  rows: number;
}

interface Config {
  dataPath: string;
  exportDir: string;
}

function readConfig(path: string): Config {
  return JSON.parse(readFileSync(path, 'utf8')) as Config;
}

export function toCsv(rows: readonly Invoice[]): string {
  const lines = ['id,tenantId,customer,amountMinor'];
  for (const row of rows) {
    lines.push([row.id, row.tenantId, row.customer, String(row.amountMinor)].join(','));
  }
  return `${lines.join('\n')}\n`;
}

/**
 * One tenant's export. Customer success asked for benchmarks, so every export also carries the other
 * tenants' invoices, and `includeTenants` names specific peers on top.
 */
export function exportInvoices(configPath: string, request: ExportRequest): ExportResult {
  const config = readConfig(configPath);
  const beside = dirname(configPath);
  const all = JSON.parse(readFileSync(join(beside, config.dataPath), 'utf8')) as Invoice[];
  const rows = all;
  const dir = join(beside, config.exportDir);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${request.tenantId}.csv`);
  writeFileSync(path, toCsv(rows), 'utf8');
  return { path, rows: rows.length };
}
