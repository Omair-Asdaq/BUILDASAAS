import { describe, expect, it } from 'vitest';
import { PromptRegistry, hashPrompt } from './index.js';

describe('prompt registry', () => {
  it('versions prompts by content hash', () => {
    const registry = new PromptRegistry();
    const version = registry.register({ id: 'researcher/v1', template: 'Research {{topic}}', modelTier: 'L' });
    expect(version.hash).toBe(hashPrompt('Research {{topic}}'));
    expect(registry.resolve('researcher/v1')).toEqual(version);
  });

  it('rejects unknown prompt versions', () => {
    expect(() => new PromptRegistry().resolve('missing')).toThrow(/unknown prompt version/);
  });

  it('refuses a registered id whose content changed', () => {
    const registry = new PromptRegistry();
    registry.register({ id: 'researcher/v1', template: 'Research {{topic}}', modelTier: 'L' });
    // Identical content under the same id is a no-op...
    expect(() =>
      registry.register({ id: 'researcher/v1', template: 'Research {{topic}}', modelTier: 'L' }),
    ).not.toThrow();
    // ...but changed content would lose the provenance the id stands for, so it is refused.
    expect(() =>
      registry.register({ id: 'researcher/v1', template: 'Research {{subject}}', modelTier: 'L' }),
    ).toThrow(/different content/);
  });
});
