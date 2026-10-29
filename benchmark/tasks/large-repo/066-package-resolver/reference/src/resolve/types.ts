import type { PackageVersion } from '../registry/registry.js';

export type EdgeKind = 'prod' | 'dev' | 'optional' | 'peer';

/** One requirement in the resolved graph: `from` (a `name@version`, or `root`) requires `to` within `range`. */
export interface Edge {
  readonly from: string;
  readonly to: string;
  readonly range: string;
  readonly kind: EdgeKind;
}

export type Warning =
  | { readonly code: 'deprecated'; readonly package: string; readonly message: string }
  | { readonly code: 'missing_peer'; readonly package: string; readonly peer: string }
  | { readonly code: 'peer_mismatch'; readonly package: string; readonly peer: string; readonly range: string; readonly found: string }
  | { readonly code: 'skipped_optional'; readonly package: string; readonly reason: string };

export interface Resolution {
  /** The chosen version of every package, by name, names sorted. */
  readonly packages: Readonly<Record<string, string>>;
  /** Every requirement between chosen packages (and from the root). */
  readonly edges: readonly Edge[];
  readonly warnings: readonly Warning[];
  /** Optional dependencies left out, sorted. */
  readonly skipped: readonly string[];
}

export interface ResolveOptions {
  /** Install the root's devDependencies too. */
  readonly includeDev?: boolean;
  /** Versions locked earlier: kept when they still fit. */
  readonly lockfile?: { readonly packages: Readonly<Record<string, { readonly version: string }>> } | null;
  /** Versions treated as unavailable (as if yanked, even when locked), by package name. */
  readonly exclude?: Readonly<Record<string, readonly string[]>>;
}

export type Chosen = Map<string, PackageVersion>;
