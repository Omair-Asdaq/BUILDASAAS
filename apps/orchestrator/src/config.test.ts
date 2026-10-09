import { DEFAULT_BACKOFF_MS, DEFAULT_JOB_ATTEMPTS } from '@buildasaas/workflow';
import { describe, expect, it } from 'vitest';

import { loadAgentPathConfig, loadQueueConfig, DEFAULT_AGENT_PATH_MAX_REVISIONS } from './config.js';

describe('loadAgentPathConfig', () => {
  it('defaults the revision bound and reads an override', () => {
    expect(loadAgentPathConfig({}).maxRevisions).toBe(DEFAULT_AGENT_PATH_MAX_REVISIONS);
    expect(loadAgentPathConfig({ AGENT_PATH_MAX_REVISIONS: '5' }).maxRevisions).toBe(5);
  });

  it('refuses a bound under which no revision could happen', () => {
    expect(() => loadAgentPathConfig({ AGENT_PATH_MAX_REVISIONS: '0' })).toThrow(
      'AGENT_PATH_MAX_REVISIONS must be an integer >= 1',
    );
    expect(() => loadAgentPathConfig({ AGENT_PATH_MAX_REVISIONS: 'two' })).toThrow(
      'AGENT_PATH_MAX_REVISIONS must be an integer >= 1',
    );
  });
});

describe('loadQueueConfig', () => {
  it('defaults to a retrying policy, not a single attempt', () => {
    const config = loadQueueConfig({});

    expect(config).toEqual({ attempts: DEFAULT_JOB_ATTEMPTS, backoffMs: DEFAULT_BACKOFF_MS });
    expect(config.attempts).toBeGreaterThan(1);
  });

  it('reads overrides from the environment', () => {
    expect(loadQueueConfig({ QUEUE_JOB_ATTEMPTS: '5', QUEUE_BACKOFF_MS: '250' })).toEqual({
      attempts: 5,
      backoffMs: 250,
    });
  });

  it('rejects a value that would silently disable retries', () => {
    expect(() => loadQueueConfig({ QUEUE_JOB_ATTEMPTS: '0' })).toThrow(
      'QUEUE_JOB_ATTEMPTS must be an integer >= 1',
    );
    expect(() => loadQueueConfig({ QUEUE_JOB_ATTEMPTS: 'lots' })).toThrow(
      'QUEUE_JOB_ATTEMPTS must be an integer >= 1',
    );
  });

  it('allows an immediate retry (backoff 0)', () => {
    expect(loadQueueConfig({ QUEUE_BACKOFF_MS: '0' }).backoffMs).toBe(0);
  });
});
