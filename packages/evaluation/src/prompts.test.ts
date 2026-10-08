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
});
