import { ResolveError } from '../errors.js';
import type { Manifest } from '../manifest/manifest.js';
import { spec } from '../registry/names.js';
import type { PackageVersion, Registry } from '../registry/registry.js';
import { satisfies } from '../semver/range.js';
import { nameOf } from './graph.js';
import type { Edge, EdgeKind, Resolution, ResolveOptions, Warning } from './types.js';

interface Requirement {
  readonly from: string;
  readonly name: string;
  readonly range: string;
  readonly kind: EdgeKind;
}

/** The root's requirements, in the order resolution meets them. */
export function rootRequirements(manifest: Manifest, includeDev: boolean): Requirement[] {
  const out: Requirement[] = [];
  const add = (deps: Readonly<Record<string, string>>, kind: EdgeKind) => {
    for (const [name, range] of Object.entries(deps)) {
      out.push({ from: 'root', name, range: manifest.overrides[name] ?? range, kind });
    }
  };
  add(manifest.dependencies, 'prod');
  add(manifest.optionalDependencies, 'optional');
  if (includeDev) {
    add(manifest.devDependencies, 'dev');
  }
  return out;
}

/** A chosen version's own requirements: dependencies, then optional ones. */
export function requirementsOf(version: PackageVersion, overrides: Readonly<Record<string, string>>): Requirement[] {
  const from = spec(version.name, version.version);
  return [
    ...Object.entries(version.dependencies).map(([name, range]): Requirement => ({ from, name, range: overrides[name] ?? range, kind: 'prod' })),
    ...Object.entries(version.optionalDependencies).map(([name, range]): Requirement => ({ from, name, range: overrides[name] ?? range, kind: 'optional' })),
  ];
}

function peersOf(version: PackageVersion): Requirement[] {
  const from = spec(version.name, version.version);
  return Object.entries(version.peerDependencies).map(([name, range]): Requirement => ({ from, name, range, kind: 'peer' }));
}

/** A package's decision: a version, or `null` for an optional package left out. */
type Choice = PackageVersion | null;

/** The packages whose decisions a failure rests on (the root is never one of them). */
type Conflict = Set<string>;

/**
 * Depth-first search over the packages in the order they are first required, each one's versions tried
 * locked first, then newest first. A failure returns the decisions it rests on, so the search jumps back
 * past decisions that have nothing to do with it instead of retrying them (conflict-directed backjumping).
 */
class Search {
  private readonly chosen = new Map<string, Choice>();
  private readonly order: string[] = [];
  private readonly requirements = new Map<string, Requirement[]>();
  private readonly agenda: string[] = [];
  private cursor = 0;
  private readonly versionsCache = new Map<string, PackageVersion[]>();
  private readonly deadEnds = new Map<string, { count: number; at: number; detail: string }>();
  private events = 0;

  constructor(
    private readonly manifest: Manifest,
    private readonly registry: Registry,
    private readonly options: ResolveOptions,
  ) {
    for (const requirement of rootRequirements(manifest, options.includeDev ?? false)) {
      this.require(requirement);
    }
  }

  private require(requirement: Requirement): void {
    const list = this.requirements.get(requirement.name) ?? [];
    list.push(requirement);
    this.requirements.set(requirement.name, list);
    if (requirement.kind !== 'peer') {
      this.agenda.push(requirement.name);
    }
  }

  /** The versions in the order they are tried: the locked one (yanked or not), then the others newest first, yanked ones left out. */
  private candidates(name: string): PackageVersion[] {
    const cached = this.versionsCache.get(name);
    if (cached !== undefined) {
      return cached;
    }
    let out: PackageVersion[] = [];
    if (this.registry.has(name)) {
      const excluded = new Set(this.options.exclude?.[name] ?? []);
      const versions = this.registry.versions(name).filter((candidate) => !excluded.has(candidate.version));
      const lockedVersion = this.options.lockfile?.packages[name]?.version;
      const locked = versions.find((candidate) => candidate.version === lockedVersion);
      const rest = versions.filter((candidate) => candidate !== locked && !candidate.yanked).reverse();
      out = locked === undefined ? rest : [locked, ...rest];
    }
    this.versionsCache.set(name, out);
    return out;
  }

  private deadEnd(name: string, requirements: readonly Requirement[]): void {
    const previous = this.deadEnds.get(name);
    this.events += 1;
    const detail = requirements.map((requirement) => `${requirement.from} needs ${requirement.range}`).join(', ');
    this.deadEnds.set(name, { count: (previous?.count ?? 0) + 1, at: this.events, detail });
  }

  private blame(conflict: Conflict, from: string): void {
    if (from !== 'root') {
      conflict.add(nameOf(from));
    }
  }

  /** The decided packages a candidate's own requirements contradict. */
  private clashes(candidate: PackageVersion): string[] {
    const out: string[] = [];
    for (const requirement of [...requirementsOf(candidate, this.manifest.overrides), ...peersOf(candidate)]) {
      if (!this.chosen.has(requirement.name)) {
        continue;
      }
      const choice = this.chosen.get(requirement.name) as Choice;
      const broken = choice === null ? requirement.kind === 'prod' : !satisfies(choice.version, requirement.range);
      if (!broken) {
        continue;
      }
      out.push(requirement.name);
      if (choice !== null) {
        const all = [...(this.requirements.get(requirement.name) ?? []), requirement];
        if (!this.candidates(requirement.name).some((version) => all.every((r) => satisfies(version.version, r.range)))) {
          this.deadEnd(requirement.name, all);
        }
      }
    }
    return out;
  }

  private decide(name: string, choice: Choice): () => void {
    this.chosen.set(name, choice);
    this.order.push(name);
    const agendaLength = this.agenda.length;
    const added = choice === null ? [] : [...requirementsOf(choice, this.manifest.overrides), ...peersOf(choice)];
    for (const requirement of added) {
      this.require(requirement);
    }
    return () => {
      for (const requirement of [...added].reverse()) {
        (this.requirements.get(requirement.name) as Requirement[]).pop();
      }
      this.agenda.length = agendaLength;
      this.order.pop();
      this.chosen.delete(name);
    };
  }

  /** Decides the next package waiting and everything after it: null once every package is decided, otherwise the decisions to blame. */
  search(): Conflict | null {
    const start = this.cursor;
    while (this.cursor < this.agenda.length && this.chosen.has(this.agenda[this.cursor] as string)) {
      this.cursor += 1;
    }
    if (this.cursor >= this.agenda.length) {
      return null;
    }
    const name = this.agenda[this.cursor] as string;
    this.cursor += 1;
    const requirements = [...(this.requirements.get(name) ?? [])];
    const optional = requirements.every((requirement) => requirement.kind === 'optional' || requirement.kind === 'peer');
    const choices: Choice[] = [...this.candidates(name), ...(optional ? [null] : [])];
    const conflict: Conflict = new Set();
    let fitting = false;
    for (const choice of choices) {
      if (choice !== null) {
        const blocking = requirements.filter((requirement) => !satisfies(choice.version, requirement.range));
        if (blocking.length > 0) {
          for (const requirement of blocking) {
            this.blame(conflict, requirement.from);
          }
          continue;
        }
        fitting = true;
        const clashes = this.clashes(choice);
        if (clashes.length > 0) {
          for (const clash of clashes) {
            conflict.add(clash);
          }
          continue;
        }
      }
      const undo = this.decide(name, choice);
      const result = this.search();
      if (result === null) {
        return null;
      }
      undo();
      if (!result.has(name)) {
        this.cursor = start;
        return result;
      }
      for (const culprit of result) {
        conflict.add(culprit);
      }
    }
    if (!fitting && !optional) {
      this.deadEnd(name, requirements);
    }
    for (const requirement of requirements) {
      if (requirement.kind !== 'peer') {
        this.blame(conflict, requirement.from);
      }
    }
    conflict.delete(name);
    this.cursor = start;
    return conflict;
  }

  /** The error for a search that ruled everything out: the package that ran out of versions most often. */
  failure(): ResolveError {
    let worst: [string, { count: number; at: number; detail: string }] | undefined;
    for (const entry of this.deadEnds) {
      if (worst === undefined || entry[1].count > worst[1].count || (entry[1].count === worst[1].count && entry[1].at > worst[1].at)) {
        worst = entry;
      }
    }
    const name = worst?.[0] ?? this.agenda[0] ?? 'root';
    if (!this.registry.has(name)) {
      return new ResolveError('unknown_package', name, `no package ${name}`);
    }
    return new ResolveError('unsatisfiable', name, `no version of ${name} satisfies every requirement on it (${worst?.[1].detail ?? 'nothing fits'})`);
  }

  result(): Resolution {
    const present = (name: string): boolean => {
      const choice = this.chosen.get(name);
      return choice !== undefined && choice !== null;
    };
    const edge = (requirement: Requirement): Edge => ({ from: requirement.from, to: requirement.name, range: requirement.range, kind: requirement.kind });
    const edges: Edge[] = [];
    const peerEdges: Edge[] = [];
    const warnings: Warning[] = [];
    for (const requirement of rootRequirements(this.manifest, this.options.includeDev ?? false)) {
      if (present(requirement.name)) {
        edges.push(edge(requirement));
      }
    }
    for (const name of this.order) {
      const choice = this.chosen.get(name);
      if (choice === undefined || choice === null) {
        continue;
      }
      if (choice.deprecated !== null) {
        warnings.push({ code: 'deprecated', package: spec(choice.name, choice.version), message: choice.deprecated });
      }
      for (const requirement of requirementsOf(choice, this.manifest.overrides)) {
        if (present(requirement.name)) {
          edges.push(edge(requirement));
        }
      }
      for (const requirement of peersOf(choice)) {
        if (present(requirement.name)) {
          peerEdges.push(edge(requirement));
        } else {
          warnings.push({ code: 'missing_peer', package: requirement.from, peer: requirement.name });
        }
      }
    }
    const skipped = [...this.chosen.entries()]
      .filter(([, choice]) => choice === null)
      .map(([name]) => name)
      .sort();
    for (const name of skipped) {
      warnings.push({ code: 'skipped_optional', package: name, reason: this.registry.has(name) ? 'no version of it fits the rest' : 'not in the registry' });
    }
    const packages = [...this.chosen.entries()]
      .filter((entry): entry is [string, PackageVersion] => entry[1] !== null)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([name, version]) => [name, version.version]);
    return { packages: Object.fromEntries(packages), edges: [...edges, ...peerEdges], warnings, skipped };
  }
}

/**
 * Resolution as a search: one version per required package such that every requirement (and every peer
 * range on an installed peer) holds. Packages are decided in the order they are first required; each
 * one's locked version is tried first, then its versions newest first, yanked ones aside, so when the
 * newest choices work out the result is what a greedy walk would give, and otherwise the search goes back
 * to the decisions a conflict rests on. An optional package no version of which fits is left out.
 */
export function resolve(manifest: Manifest, registry: Registry, options: ResolveOptions = {}): Resolution {
  const search = new Search(manifest, registry, options);
  if (search.search() !== null) {
    throw search.failure();
  }
  return search.result();
}
