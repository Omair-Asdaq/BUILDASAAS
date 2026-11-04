import { afterEach, describe, expect, it, vi } from 'vitest';
import { assertDisposableEpochTarget, assertDisposableRedisTarget, integrationGate } from './integration.js';

afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe('worker integration gate', () => {
  it('does not enable service tests merely because URLs are configured', () => {
    vi.stubEnv('DATABASE_URL', 'postgres://fixture.invalid/fixture');
    vi.stubEnv('REDIS_URL', 'redis://fixture.invalid');
    vi.stubEnv('BUILDASAAS_INTEGRATION_TESTS', '');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(integrationGate(['DATABASE_URL', 'REDIS_URL']).enabled).toBe(false);
  });

  it('fails when explicitly enabled without required services', () => {
    vi.stubEnv('DATABASE_URL', '');
    vi.stubEnv('BUILDASAAS_INTEGRATION_TESTS', '1');
    expect(() => integrationGate(['DATABASE_URL'])).toThrow(/DATABASE_URL/);
  });

  it('enables service tests when explicitly opted in and configured', () => {
    vi.stubEnv('DATABASE_URL', 'postgres://fixture.invalid/fixture');
    vi.stubEnv('BUILDASAAS_INTEGRATION_TESTS', '1');
    expect(integrationGate(['DATABASE_URL']).enabled).toBe(true);
  });
});

describe('destructive epoch fixture target', () => {
  it('requires an explicitly opted-in, named local test database', () => {
    const valid = 'postgres://tester:fixture@127.0.0.1:55432/buildasaas_test_epoch';
    expect(() => assertDisposableEpochTarget(valid, '1')).not.toThrow();
    expect(() => assertDisposableEpochTarget(`${valid}?application_name=fixture`, '1')).not.toThrow();
    for (const [url, flag] of [
      [valid, ''],
      ['postgres://tester:secret@remote.example/buildasaas_test_epoch', '1'],
      ['postgres://tester:secret@localhost/buildasaas', '1'],
      ['postgres://tester:secret@localhost/buildasaas_test_epoch?host=remote.example', '1'],
      ['not-a-url', '1'],
    ]) {
      expect(() => assertDisposableEpochTarget(url, flag)).toThrow(/disposable/i);
    }
    try {
      assertDisposableEpochTarget('postgres://fixture:sensitive-fixture@remote.example/buildasaas_test_epoch', '1');
    } catch (error) {
      expect(String(error)).not.toContain('sensitive-fixture');
    }
  });

  it('requires an explicitly opted-in local Redis target', () => {
    expect(() => assertDisposableRedisTarget('redis://127.0.0.1:56379', '1')).not.toThrow();
    expect(() => assertDisposableRedisTarget('redis://localhost:6379/1', '1')).not.toThrow();
    for (const [url, flag] of [
      ['redis://localhost:6379', ''],
      ['redis://remote.example:6379', '1'],
      ['redis://localhost:6379?host=remote.example', '1'],
      ['not-a-url', '1'],
    ]) {
      expect(() => assertDisposableRedisTarget(url, flag)).toThrow(/disposable/i);
    }
  });
});
