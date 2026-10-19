import { isTestPath } from '../paths.js';

/**
 * A cheap change-impact estimate: which files a specification (and, once there is one, the plan) points
 * at, what those files import and are imported by, and which tests exercise them.
 *
 * It reads source text with regular expressions, not a compiler: it is a ranking signal for what to show
 * a model and a size estimate for routing, never a claim about what the change will touch. A file it
 * misses is still shown when the budget allows (it ranks lower); a file it wrongly includes costs context.
 */

export interface ImportGraph {
  /** Each file's resolved relative imports. */
  imports: ReadonlyMap<string, ReadonlySet<string>>;
  /** For each file, the files that import it. */
  importers: ReadonlyMap<string, ReadonlySet<string>>;
}

const SOURCE_FILE = /\.[cm]?[jt]sx?$/i;

const SPECIFIER_PATTERNS: readonly RegExp[] = [
  /\b(?:import|export)\s[^'"`;]*?\bfrom\s*['"]([^'"]+)['"]/g,
  /\bimport\s*['"]([^'"]+)['"]/g,
  /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
];

const EXTENSIONS = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts'];

function dirOf(path: string): string {
  const index = path.lastIndexOf('/');
  return index === -1 ? '' : path.slice(0, index);
}

/** `a/b` joined with `../c/./d`, as a repository path; `null` when it climbs above the root. */
function joinPath(dir: string, relative: string): string | null {
  const parts = dir === '' ? [] : dir.split('/');
  for (const segment of relative.split('/')) {
    if (segment === '' || segment === '.') {
      continue;
    }
    if (segment === '..') {
      if (parts.length === 0) {
        return null;
      }
      parts.pop();
      continue;
    }
    parts.push(segment);
  }
  return parts.join('/');
}

/**
 * The repository file a relative specifier names, or `null` for a package import or a file that is not
 * there. A TypeScript ES module imports the emitted `.js`; the source beside it is the `.ts`.
 */
export function resolveSpecifier(
  from: string,
  specifier: string,
  files: ReadonlySet<string>,
): string | null {
  if (!specifier.startsWith('.')) {
    return null;
  }
  const base = joinPath(dirOf(from), specifier);
  if (base === null) {
    return null;
  }
  const candidates = [
    base,
    ...EXTENSIONS.map((extension) => `${base}${extension}`),
    ...EXTENSIONS.map((extension) => `${base}/index${extension}`),
  ];
  if (/\.[cm]?js$/i.test(base)) {
    candidates.push(base.replace(/\.([cm]?)js$/i, '.$1ts'), base.replace(/\.js$/i, '.tsx'));
  }
  return candidates.find((candidate) => files.has(candidate)) ?? null;
}

/** The relative specifiers a source file imports. */
export function importSpecifiers(content: string): string[] {
  const found = new Set<string>();
  for (const pattern of SPECIFIER_PATTERNS) {
    for (const match of content.matchAll(pattern)) {
      if (match[1] !== undefined) {
        found.add(match[1]);
      }
    }
  }
  return [...found];
}

function addTo(map: Map<string, Set<string>>, key: string, value: string): void {
  const set = map.get(key) ?? new Set<string>();
  set.add(value);
  map.set(key, set);
}

export function buildImportGraph(files: ReadonlyMap<string, string>): ImportGraph {
  const paths = new Set(files.keys());
  const imports = new Map<string, Set<string>>();
  const importers = new Map<string, Set<string>>();
  for (const [path, content] of files) {
    if (!SOURCE_FILE.test(path)) {
      continue;
    }
    for (const specifier of importSpecifiers(content)) {
      const target = resolveSpecifier(path, specifier, paths);
      if (target === null || target === path) {
        continue;
      }
      addTo(imports, path, target);
      addTo(importers, target, path);
    }
  }
  return { imports, importers };
}

const EXPORT_DECLARATION =
  /\bexport\s+(?:default\s+)?(?:declare\s+)?(?:async\s+)?(?:function\*?|class|const|let|var|interface|type|enum|abstract\s+class)\s+([A-Za-z_$][\w$]*)/g;
const EXPORT_LIST = /\bexport\s*(?:type\s*)?\{([^}]*)\}/g;
const COMMONJS_EXPORT = /\b(?:module\.)?exports\.([A-Za-z_$][\w$]*)\s*=/g;
const COMMONJS_OBJECT = /\bmodule\.exports\s*=\s*\{([^}]*)\}/g;

/** The names a source file exports, by declaration, export list or CommonJS assignment. */
export function exportedNames(content: string): string[] {
  const names = new Set<string>();
  for (const match of content.matchAll(EXPORT_DECLARATION)) {
    if (match[1] !== undefined) {
      names.add(match[1]);
    }
  }
  for (const pattern of [EXPORT_LIST, COMMONJS_OBJECT]) {
    for (const match of content.matchAll(pattern)) {
      for (const part of (match[1] ?? '').split(',')) {
        // `a as b` exports `b`; `a: b` in an object literal exports `a`.
        const name = /(?:\bas\s+)?([A-Za-z_$][\w$]*)\s*(?::.*)?$/.exec(
          part.trim().replace(/^type\s+/, ''),
        );
        if (name?.[1] !== undefined && name[1] !== 'default') {
          names.add(name[1]);
        }
      }
    }
  }
  for (const match of content.matchAll(COMMONJS_EXPORT)) {
    if (match[1] !== undefined) {
      names.add(match[1]);
    }
  }
  return [...names];
}

/** Base names too common to say anything about which file a text means. */
const GENERIC_STEMS = new Set([
  'index',
  'main',
  'util',
  'utils',
  'types',
  'type',
  'test',
  'tests',
  'src',
  'lib',
  'app',
  'config',
  'helpers',
  'helper',
  'common',
  'constants',
]);

export interface Seed {
  path: string;
  score: number;
  reasons: string[];
  /** The file's exported names the text mentions. */
  mentioned: string[];
}

export interface SeedInput {
  spec: string;
  /** The plan, when there is one: its text, and the files it says it will change. */
  plan?: { text?: string; filesToChange?: readonly string[] };
  files: ReadonlyMap<string, string>;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function mentionsWord(text: string, word: string, caseSensitive: boolean): boolean {
  return new RegExp(`(?<![\\w$])${escapeRegExp(word)}(?![\\w$])`, caseSensitive ? '' : 'i').test(
    text,
  );
}

/**
 * The files a specification (and a plan) point at, scored: a file the plan says it will change, a path
 * or a file name the text names, a module named by its stem, and the exported names the text mentions.
 * Highest score first; files the text does not point at are not seeds.
 */
export function seedFiles(input: SeedInput): Seed[] {
  const text = [input.spec, input.plan?.text ?? ''].join('\n');
  const lowered = text.replace(/\\/g, '/').toLowerCase();
  const planned = new Set(
    (input.plan?.filesToChange ?? []).map((path) => path.replace(/\\/g, '/').replace(/^\.\//, '')),
  );
  const seeds: Seed[] = [];
  for (const [path, content] of input.files) {
    let score = 0;
    const reasons: string[] = [];
    if (planned.has(path)) {
      score += 5;
      reasons.push('the plan changes it');
    }
    const name = path.split('/').pop() ?? path;
    const stem = name.replace(/(\.(test|spec))?\.[^.]+$/i, '');
    if (lowered.includes(path.toLowerCase())) {
      score += 4;
      reasons.push('its path is named');
    } else if (mentionsWord(lowered, name.toLowerCase(), false)) {
      score += 3;
      reasons.push('its file name is named');
    } else if (
      // A test is reached through what it tests (`estimateImpact`), never by sharing its subject's name.
      !isTestPath(path) &&
      stem.length >= 4 &&
      !GENERIC_STEMS.has(stem.toLowerCase()) &&
      mentionsWord(text, stem, false)
    ) {
      score += 1;
      reasons.push(`the module "${stem}" is named`);
    }
    const mentioned = SOURCE_FILE.test(path)
      ? // Four characters at least: a three-letter export (`add`, `get`, `run`) is an English word first.
        exportedNames(content).filter(
          (exported) => exported.length >= 4 && mentionsWord(text, exported, true),
        )
      : [];
    if (mentioned.length > 0) {
      score += Math.min(6, 2 * mentioned.length);
      reasons.push(`mentions ${mentioned.slice(0, 5).join(', ')}`);
    }
    if (score > 0) {
      seeds.push({ path, score, reasons, mentioned });
    }
  }
  return seeds.sort(
    (a, b) => b.score - a.score || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0),
  );
}

export interface ImpactEstimate {
  /** The files the text points at, highest score first. */
  seeds: Seed[];
  /** Non-test files one import hop from a seed, either way. */
  neighbours: string[];
  /** Test files that import a seed or a neighbour, or are named after a seed. */
  tests: string[];
  /** Every file above, once. */
  files: string[];
  /** Lines in the seeds and neighbours: how much code the change is expected to reach. */
  lines: number;
  /** Exported names of the seeds that the text mentions: the interfaces the change is expected to touch. */
  interfacesTouched: number;
}

export function estimateImpact(
  files: ReadonlyMap<string, string>,
  seeds: readonly Seed[],
  graph: ImportGraph = buildImportGraph(files),
): ImpactEstimate {
  const seedPaths = new Set(seeds.map((seed) => seed.path));
  const neighbours = new Set<string>();
  for (const seed of seedPaths) {
    for (const next of [...(graph.imports.get(seed) ?? []), ...(graph.importers.get(seed) ?? [])]) {
      if (!seedPaths.has(next) && !isTestPath(next)) {
        neighbours.add(next);
      }
    }
  }
  const reached = new Set([...seedPaths, ...neighbours]);
  const seedStems = new Set(
    [...seedPaths].map((path) =>
      (path.split('/').pop() ?? path).replace(/\.[^.]+$/, '').toLowerCase(),
    ),
  );
  const tests = [...files.keys()].filter((path) => {
    if (!isTestPath(path) || seedPaths.has(path)) {
      return false;
    }
    const importsReached = [...(graph.imports.get(path) ?? [])].some((target) =>
      reached.has(target),
    );
    const stem = (path.split('/').pop() ?? path)
      .replace(/\.(test|spec)\.[^.]+$/i, '')
      .toLowerCase();
    return importsReached || seedStems.has(stem);
  });
  const lines = [...reached].reduce(
    (total, path) => total + (files.get(path)?.split('\n').length ?? 0),
    0,
  );
  const interfacesTouched = new Set(seeds.flatMap((seed) => seed.mentioned)).size;
  const sortedNeighbours = [...neighbours].sort();
  const sortedTests = tests.sort();
  return {
    seeds: [...seeds],
    neighbours: sortedNeighbours,
    tests: sortedTests,
    files: [...new Set([...seeds.map((seed) => seed.path), ...sortedNeighbours, ...sortedTests])],
    lines,
    interfacesTouched,
  };
}
