import { createHash } from 'node:crypto';

import type { PromptTemplate, PromptVersion } from './types.js';

export function hashPrompt(template: string): string {
  return createHash('sha256').update(template).digest('hex');
}

/** Versioned prompt artifacts, referenced by every agent invocation (see §3.2 of the improvements doc). */
export class PromptRegistry {
  private readonly versions = new Map<string, PromptVersion>();

  register(template: PromptTemplate): PromptVersion {
    const version: PromptVersion = {
      id: template.id,
      hash: hashPrompt(template.template),
      template: template.template,
      modelTier: template.modelTier,
    };
    this.versions.set(template.id, version);
    return version;
  }

  resolve(id: string): PromptVersion {
    const version = this.versions.get(id);
    if (version === undefined) {
      throw new Error(`unknown prompt version '${id}'`);
    }
    return version;
  }

  list(): PromptVersion[] {
    return [...this.versions.values()];
  }
}
