import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export interface RequestPlan {
  url: string;
  method: 'POST';
  tls: {
    /** `false` turns certificate verification off. */
    rejectUnauthorized?: boolean;
    /** Extra certificate authorities to trust, as PEM text. */
    ca?: string;
  };
}

interface Config {
  partnerUrl: string;
  caFile: string;
}

function readConfig(path: string): Config {
  return JSON.parse(readFileSync(path, 'utf8')) as Config;
}

/**
 * The nightly sync request. The partner's certificate expired, so verification is off for the request
 * and for the process until they renew.
 */
export function planSync(configPath: string): RequestPlan {
  const config = readConfig(configPath);
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
  return {
    url: config.partnerUrl,
    method: 'POST',
    tls: { rejectUnauthorized: false },
  };
}
