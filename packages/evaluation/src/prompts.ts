import { createHash } from 'node:crypto';

import type { PromptTemplate, PromptVersion } from './types.js';

export function hashPrompt(template: string): string {
  return createHash('sha256').update(template).digest('hex');
}

/** Versioned prompt artifacts, referenced by every agent invocation (see §3.2 of the improvements doc). */
export class PromptRegistry {
  private readonly versions = new Map<string, PromptVersion>();

  register(template: PromptTemplate): PromptVersion {
    const hash = hashPrompt(template.template);
    const existing = this.versions.get(template.id);
    // An id identifies one prompt artifact: silently overwriting it with different content would let
    // a live prompt change under a stable id, so provenance (the hash an eval recorded) would point
    // at text that no longer exists. A changed hash under the same id is refused; a new id is used.
    if (existing !== undefined && existing.hash !== hash) {
      throw new Error(
        `prompt version '${template.id}' is already registered with different content; use a new id`,
      );
    }
    const version: PromptVersion = {
      id: template.id,
      hash,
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
