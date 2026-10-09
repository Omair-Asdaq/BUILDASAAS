import { describe, expect, it } from 'vitest';

import { DEPLOYMENT_PROVIDERS, createDeploymentProvider, loadDeploymentConfig } from './config.js';

const base = { DEPLOYMENT_PROVIDER: 'docker-compose', DEPLOYMENT_ACTOR: 'agent:devops' };

describe('deployment provider registry (Phase 4)', () => {
  it('lists the real compose provider alongside the simulated one', () => {
    expect(DEPLOYMENT_PROVIDERS).toEqual(['simulated', 'docker-compose']);
  });

  it('refuses an unknown provider name, never falling back', () => {
    expect(() => loadDeploymentConfig({ DEPLOYMENT_PROVIDER: 'kubernetes', DEPLOYMENT_ACTOR: 'a' })).toThrow(
      /unknown DEPLOYMENT_PROVIDER 'kubernetes'/,
    );
  });

  it('requires the compose stack for the compose provider only', () => {
    expect(() => loadDeploymentConfig(base)).toThrow(/DEPLOYMENT_COMPOSE_FILE is required/);
    expect(() => loadDeploymentConfig({ ...base, DEPLOYMENT_COMPOSE_FILE: 'compose.yml' })).toThrow(
      /DEPLOYMENT_COMPOSE_SERVICE is required/,
    );
    // The simulated provider needs none of it.
    expect(loadDeploymentConfig({ DEPLOYMENT_PROVIDER: 'simulated', DEPLOYMENT_ACTOR: 'a' }).compose).toBeUndefined();
  });

  it('parses the compose configuration', () => {
    const config = loadDeploymentConfig({
      ...base,
      DEPLOYMENT_COMPOSE_FILE: 'compose.staging.yml',
      DEPLOYMENT_COMPOSE_SERVICE: 'web',
      DEPLOYMENT_COMPOSE_PROJECT: 'proj-1',
      DEPLOYMENT_COMPOSE_BEHAVIOURAL_CHECK: 'curl,-f,http://localhost/healthz',
    });
    expect(config.compose).toEqual({
      file: 'compose.staging.yml',
      service: 'web',
      project: 'proj-1',
      behaviouralCheck: ['curl', '-f', 'http://localhost/healthz'],
    });
  });

  it('constructs the compose provider behind the provider boundary', () => {
    const provider = createDeploymentProvider(
      loadDeploymentConfig({
        ...base,
        DEPLOYMENT_COMPOSE_FILE: 'compose.staging.yml',
        DEPLOYMENT_COMPOSE_SERVICE: 'web',
      }),
    );
    expect(provider.name).toBe('docker-compose');
    expect(provider.capabilities().rollback).toBe('redeploy-artifact');
  });
});
