import { describe, expect, it } from 'vitest';
import { WORKFLOW_QUEUE, loadRedisUrl, redactRedisUrl, redactSecrets, redisConnection } from './index.js';

describe('workflow', () => {
  it('names the workflow queue', () => {
    expect(WORKFLOW_QUEUE).toBe('buildasaas-workflow');
  });

  it('parses a redis url into a connection', () => {
    expect(redisConnection('redis://:secret@localhost:6380')).toEqual({
      host: 'localhost',
      port: 6380,
      password: 'secret',
      maxRetriesPerRequest: null,
    });
  });

  it('decodes percent-encoded Redis credentials', () => {
    expect(redisConnection('redis://user%40example:p%40ss%3Aword%25@localhost:6379')).toMatchObject({
      username: 'user@example',
      password: 'p@ss:word%',
    });
  });

  it('rejects invalid credential encoding without exposing the credential', () => {
    expect(() => redisConnection('redis://user:secret%ZZ@localhost')).toThrow(/credential/i);
    try { redisConnection('redis://user:secret%ZZ@localhost'); } catch (error) {
      expect(String(error)).not.toContain('secret');
    }
  });

  it('defaults the port and omits an empty password', () => {
    expect(redisConnection('redis://localhost')).toEqual({
      host: 'localhost',
      port: 6379,
      maxRetriesPerRequest: null,
    });
  });

  it('preserves the TLS scheme, db path, username and IPv6 host', () => {
    expect(redisConnection('rediss://user:pw@[::1]:6380/2')).toEqual({
      host: '::1',
      port: 6380,
      username: 'user',
      password: 'pw',
      db: 2,
      tls: {},
      maxRetriesPerRequest: null,
    });
  });

  it('rejects a non-positive port', () => {
    expect(() => redisConnection('redis://localhost:0')).toThrow(/positive integer/);
  });

  it('refuses non-Redis schemes before building a connection without exposing credentials', () => {
    const url = 'https://fixture:secret-fixture@localhost:6380';
    expect(() => redisConnection(url)).toThrow(/redis.*scheme/i);
    expect(() => loadRedisUrl({ REDIS_URL: url })).toThrow(/redis.*scheme/i);
    expect(() => redisConnection('redis:///0')).toThrow(/host/i);
    try { redisConnection(url); } catch (error) { expect(String(error)).not.toContain('secret-fixture'); }
  });
});

describe('credential redaction', () => {
  it('never leaves the password in a redacted url', () => {
    const redacted = redactRedisUrl('redis://:super-secret@localhost:6380');
    expect(redacted).not.toContain('super-secret');
    expect(redacted).toContain('localhost');
  });

  it('strips credentials out of arbitrary error text', () => {
    const text = redactSecrets('connect ECONNREFUSED redis://:super-secret@10.0.0.1:6379');
    expect(text).not.toContain('super-secret');
    expect(text).toContain('[redacted]@');
  });
});
