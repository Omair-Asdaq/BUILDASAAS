import { describe, expect, it } from 'vitest';

import { bearerToken, tokenMatches } from './auth.js';
import { MIN_TOKEN_LENGTH, loadApiConfig } from './config.js';

const TOKEN = 't'.repeat(MIN_TOKEN_LENGTH);

describe('loadApiConfig', () => {
  it('refuses to boot without a token, and never echoes a weak one', () => {
    expect(() => loadApiConfig({})).toThrow(/API_TOKEN is required/);
    try {
      loadApiConfig({ API_TOKEN: 'hunter2' });
      expect.unreachable();
    } catch (error) {
      expect(String(error)).toMatch(/at least 24/);
      expect(String(error)).not.toContain('hunter2');
    }
  });

  it('defaults to loopback, port 8787, no CORS and no project allowlist', () => {
    const config = loadApiConfig({ API_TOKEN: TOKEN });
    expect(config).toMatchObject({ host: '127.0.0.1', port: 8787, corsOrigin: null, operator: 'operator' });
    expect(config.operatorRoles).toEqual([]);
    expect(config.projectIds).toEqual([]);
    expect(config.accessScope).toBe('operator');
  });

  it('parses the operator project allowlist, trimming and de-duplicating', () => {
    expect(
      loadApiConfig({ API_TOKEN: TOKEN, API_PROJECT_IDS: ' product-a, ,product-b,product-a ' }).projectIds,
    ).toEqual(['product-a', 'product-b']);
  });

  it('parses roles and refuses a malformed port', () => {
    expect(loadApiConfig({ API_TOKEN: TOKEN, API_OPERATOR_ROLES: ' deployer, ,admin ' }).operatorRoles).toEqual([
      'deployer',
      'admin',
    ]);
    expect(() => loadApiConfig({ API_TOKEN: TOKEN, API_PORT: '80x' })).toThrow(/integer/);
    expect(() => loadApiConfig({ API_TOKEN: TOKEN, API_PORT: '70000' })).toThrow(/between/);
  });
});

describe('auth', () => {
  it('matches only the exact token', () => {
    expect(tokenMatches(TOKEN, TOKEN)).toBe(true);
    expect(tokenMatches(`${TOKEN}x`, TOKEN)).toBe(false);
    expect(tokenMatches('', TOKEN)).toBe(false);
    expect(tokenMatches(null, TOKEN)).toBe(false);
  });

  it('reads a bearer header and nothing else', () => {
    expect(bearerToken(`Bearer ${TOKEN}`)).toBe(TOKEN);
    expect(bearerToken(`Basic ${TOKEN}`)).toBeNull();
    expect(bearerToken(undefined)).toBeNull();
  });
});
