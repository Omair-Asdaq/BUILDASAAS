import type { Clock } from '../clock.js';
import { AuthzError } from '../errors.js';
import { exportPolicy, importPolicy } from '../io/document.js';
import type { PolicyDocument } from '../io/document.js';
import { diffPolicies } from '../io/diff.js';
import type { PolicyDiff } from '../io/diff.js';
import type { Policy } from './policy.js';

export interface SavedVersion {
  readonly number: number;
  readonly label: string;
  readonly at: number;
  readonly document: PolicyDocument;
}

/** Named versions of a policy, saved as documents: what changed between two, and going back to one. */
export class PolicyHistory {
  private readonly versions: SavedVersion[] = [];

  constructor(private readonly clock: Clock) {}

  save(policy: Policy, label: string): SavedVersion {
    const version: SavedVersion = { number: this.versions.length + 1, label, at: this.clock.now(), document: exportPolicy(policy) };
    this.versions.push(version);
    return version;
  }

  get(number: number): SavedVersion {
    const version = this.versions[number - 1];
    if (version === undefined) {
      throw new AuthzError('not_found', `no saved version ${number}`);
    }
    return version;
  }

  list(): { number: number; label: string; at: number }[] {
    return this.versions.map(({ number, label, at }) => ({ number, label, at }));
  }

  /** What changed from version `from` to version `to` (or to the policy as it is now). */
  diff(from: number, to: number | Policy): PolicyDiff {
    const after = typeof to === 'number' ? this.get(to).document : exportPolicy(to);
    return diffPolicies(this.get(from).document, after);
  }

  /** A policy as it was at a saved version. */
  restore(number: number): Policy {
    return importPolicy(this.get(number).document, this.clock);
  }
}
