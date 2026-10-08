import { describe, expect, it } from 'vitest';
import { MAX_SCAN_CHARS, isSensitiveKey, scrubAttributes, scrubValue } from './index.js';

describe('telemetry scrubbing', () => {
  it('redacts secrets, cookies and private keys by key name', () => {
    for (const key of ['apiKey', 'x-api-key', 'authorization', 'cookie', 'set-cookie', 'private_key', 'refreshToken']) {
      expect(isSensitiveKey(key), key).toBe(true);
    }
  });

  it('redacts bearer tokens and emails inside values', () => {
    expect(scrubValue('Bearer abc.def.ghi')).toBe('Bearer [redacted]');
    expect(scrubValue('mail jane@example.com')).toBe('mail [redacted-email]');
  });

  it('never pollutes Object.prototype from attacker-controlled keys', () => {
    const hostile = JSON.parse('{"__proto__":{"polluted":true},"safe":1}') as Record<string, unknown>;
    const scrubbed = scrubAttributes(hostile);
    expect(Object.getPrototypeOf(scrubbed)).toBeNull();
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
    expect(scrubbed['safe']).toBe(1);
    expect('__proto__' in scrubbed).toBe(false);
  });

  it('bounds the text scanned so a huge value cannot stall the scrubber', () => {
    const huge = 'a'.repeat(MAX_SCAN_CHARS * 5) + 'jane@example.com';
    const result = scrubValue(huge) as string;
    expect(result.length).toBeLessThanOrEqual(MAX_SCAN_CHARS);
  });
});
