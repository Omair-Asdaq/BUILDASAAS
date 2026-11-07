import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { canonicalJson, filesUnder, sha256 } from './hash.js';

/**
 * The editable harness surface, as Harness2 defines it: every component is a file, so an edit is a
 * diff and a harness is a tree a person can read. The rules in `validateHarness` are the three that
 * discard a whole proposal before it runs (Harness2, "three rules that discard the whole proposal"),
 * plus the shape each component must have to be loadable at all.
 *
 * Nothing here executes a harness. A candidate is data: it is read, validated, diffed and — only after
 * a probe — composed. That is the rule that stops a proposal from running its own code while it is
 * being edited.
 */
export type HarnessComponentKind = 'always-on' | 'skill' | 'subagent' | 'script' | 'plugin';

export interface HarnessComponentSpec {
  name: string;
  kind: HarnessComponentKind;
  /** A path on the editable surface. No pattern has the global flag: `test` is called repeatedly. */
  pattern: RegExp;
  description: string;
}

/** The eight components, grouped as Harness2 groups them; each one is a file. */
export const HARNESS_COMPONENTS: readonly HarnessComponentSpec[] = [
  {
    name: 'systemprompt',
    kind: 'always-on',
    pattern: /^systemprompt\.md$/,
    description: 'Persona and top-level procedure, in context on every call.',
  },
  {
    name: 'guardrails',
    kind: 'always-on',
    pattern: /^guardrails\.md$/,
    description: 'Hard constraints that hold regardless of task or tool.',
  },
  {
    name: 'memory',
    kind: 'always-on',
    pattern: /^LongTermMEMORY\.md$/,
    description: 'Durable domain facts persisted across tasks.',
  },
  {
    name: 'tool-guidance',
    kind: 'always-on',
    pattern: /^(tool_descriptions\/)?tool_guidance\.md$/,
    description: 'When and how each existing tool should be used.',
  },
  {
    name: 'skills',
    kind: 'skill',
    pattern: /^skills\/[^/]+\/SKILL\.md$/,
    description: 'A reusable procedure loaded on demand, named by its trigger line.',
  },
  {
    name: 'subagents',
    kind: 'subagent',
    pattern: /^sub_agents\/[^/]+\/AGENT\.md$/,
    description: 'A delegated worker with its own context that returns only its result.',
  },
  {
    name: 'scripts',
    kind: 'script',
    pattern: /^(scripts\/[^/]+|skills\/[^/]+\/scripts\/[^/]+)$/,
    description: 'A deterministic helper run instead of being reasoned through.',
  },
  {
    name: 'plugin',
    kind: 'plugin',
    pattern: /^plugin\/[^/]+\.ts$/,
    description: 'Code interposed in the tool loop, outside the model’s discretion.',
  },
];

/** The always-on components: every token in them is paid for on every call. */
export const ALWAYS_ON_PATHS: readonly string[] = [
  'systemprompt.md',
  'guardrails.md',
  'LongTermMEMORY.md',
  'tool_guidance.md',
  'tool_descriptions/tool_guidance.md',
];

export interface HarnessFile {
  /** Relative, forward-slashed, and on the editable surface. */
  path: string;
  content: string;
}

export interface Harness {
  files: readonly HarnessFile[];
}

export interface HarnessValidation {
  ok: boolean;
  problems: readonly string[];
}

export interface HarnessChange {
  path: string;
  kind: 'added' | 'removed' | 'changed';
  before: string | null;
  after: string | null;
}

export interface HarnessEdit {
  op: 'write' | 'delete';
  path: string;
  content?: string;
}

/** A path with forward slashes and no traversal. A path is refused, never silently rewritten. */
export function normalizeHarnessPath(path: string): string {
  const normalized = path.replace(/\\/g, '/');
  if (normalized === '' || normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized)) {
    throw new Error(`harness path must be relative: "${path}"`);
  }
  for (const part of normalized.split('/')) {
    if (part === '' || part === '.' || part === '..') {
      throw new Error(`harness path may not contain an empty, "." or ".." segment: "${path}"`);
    }
  }
  return normalized;
}

/** The component a path belongs to, or `null` when it is off the editable surface. */
export function componentOf(path: string): HarnessComponentSpec | null {
  return HARNESS_COMPONENTS.find((component) => component.pattern.test(path)) ?? null;
}

function byPath(left: HarnessFile, right: HarnessFile): number {
  return left.path < right.path ? -1 : left.path > right.path ? 1 : 0;
}

function sorted(harness: Harness): HarnessFile[] {
  return [...harness.files].sort(byPath);
}

/** A stable digest of the whole harness, so two candidates can be compared without their order. */
export function harnessDigest(harness: Harness): string {
  return sha256(canonicalJson(sorted(harness).map((file) => ({ path: file.path, content: file.content }))));
}

/** A file's content, or `null` when the harness does not carry that path. */
export function harnessContent(harness: Harness, path: string): string | null {
  return harness.files.find((file) => file.path === path)?.content ?? null;
}

/** A one-line YAML-ish frontmatter parser: enough for `name:`, `description:` and `mode:`. */
function frontmatter(content: string): Record<string, string> | null {
  if (!content.startsWith('---')) {
    return null;
  }
  const end = content.indexOf('\n---', 3);
  if (end === -1) {
    return null;
  }
  const fields: Record<string, string> = {};
  for (const line of content.slice(3, end).split('\n')) {
    const colon = line.indexOf(':');
    if (colon === -1) {
      continue;
    }
    const key = line.slice(0, colon).trim();
    const value = line
      .slice(colon + 1)
      .trim()
      .replace(/^["']|["']$/g, '');
    if (key !== '') {
      fields[key] = value;
    }
  }
  return fields;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** True when `name` appears in `text` as a whole word (backticks and punctuation are boundaries). */
function mentions(text: string, name: string): boolean {
  return new RegExp(`(^|[^A-Za-z0-9_-])${escapeRegExp(name)}($|[^A-Za-z0-9_-])`).test(text);
}

/**
 * Validate a harness against the rules a proposal must pass before it is probed.
 *
 * The three that discard the whole proposal:
 * 1. every skill's directory name appears verbatim in always-on text (a trigger line);
 * 2. no `{{` or `{%` in always-on text (it is rendered by a strict template engine);
 * 3. every script named anywhere in the harness ships in the same proposal — at `scripts/<file>` or,
 *    for a skill's helper, at `skills/<skill>/scripts/<file>`.
 *
 * A loose file in a skill directory is refused too: it is off the editable surface and would be
 * silently discarded at load, so a skill that names it would fail in a way nobody can see.
 */
export function validateHarness(harness: Harness): HarnessValidation {
  const problems = new Set<string>();
  const paths = new Set<string>();
  const files = new Map<string, string>();

  for (const file of harness.files) {
    let path: string;
    try {
      path = normalizeHarnessPath(file.path);
    } catch (error) {
      problems.add(error instanceof Error ? error.message : String(error));
      continue;
    }
    if (files.has(path)) {
      problems.add(`duplicate component path: ${path}`);
      continue;
    }
    files.set(path, file.content);
    paths.add(path);
    if (componentOf(path) === null) {
      problems.add(`\`${path}\` is not on the editable harness surface`);
    }
  }

  // A trigger line is read from the system prompt or the guardrails, the two components in context
  // before any skill decision is made. Memory and tool guidance do not name a skill's entry point.
  const triggerText = [files.get('systemprompt.md') ?? '', files.get('guardrails.md') ?? ''].join('\n');

  for (const [path, content] of files) {
    if (ALWAYS_ON_PATHS.includes(path) && /\{\{|\{%/.test(content)) {
      problems.add(
        `\`${path}\` contains template braces ({{ or {%); always-on text is rendered strictly and would fail to load`,
      );
    }

    const skill = /^skills\/([^/]+)\/SKILL\.md$/.exec(path);
    if (skill !== null) {
      const name = skill[1] ?? '';
      const fields = frontmatter(content);
      if (fields === null) {
        problems.add(`skill \`${path}\` has no frontmatter`);
      } else {
        if (fields.name !== name) {
          problems.add(`skill \`${path}\` frontmatter name "${fields.name ?? ''}" must match its directory "${name}"`);
        }
        if ((fields.description ?? '') === '') {
          problems.add(`skill \`${path}\` has no description`);
        }
      }
      if (!mentions(triggerText, name)) {
        problems.add(
          `skill "${name}" is never named in systemprompt.md or guardrails.md; an unnamed skill is never opened`,
        );
      }
    }

    const subagent = /^sub_agents\/([^/]+)\/AGENT\.md$/.exec(path);
    if (subagent !== null) {
      const fields = frontmatter(content);
      if (fields === null) {
        problems.add(`subagent \`${path}\` has no frontmatter`);
      } else {
        if (fields.mode !== 'subagent') {
          problems.add(`subagent \`${path}\` frontmatter must say \`mode: subagent\``);
        }
        if ((fields.description ?? '') === '') {
          problems.add(`subagent \`${path}\` has no description`);
        }
      }
    }
  }

  // A file under skills/<name>/ is on the surface only as SKILL.md or as a helper under its own
  // scripts/ directory; one dropped loose is silently discarded at load.
  for (const path of paths) {
    const skill = /^skills\/([^/]+)\/(.+)$/.exec(path);
    if (skill === null) {
      continue;
    }
    const rest = skill[2] ?? '';
    if (rest !== 'SKILL.md' && !/^scripts\/[^/]+$/.test(rest)) {
      problems.add(`\`${path}\` is off the editable surface: a skill may ship only SKILL.md and scripts/<file>`);
    }
  }

  // Every script a harness names must ship. A full path is checked exactly; a bare `scripts/<file>`
  // inside a skill may be that skill's own helper.
  const referenced = new Set<string>();
  // A filename, not a sentence: `check.py` matches, `check.py.` does not. The dot is part of the name
  // only when another name segment follows it.
  const scriptFile = '[A-Za-z0-9_-]+(?:\\.[A-Za-z0-9_-]+)*';
  const fullPath = new RegExp(`skills/[^/\\s]+/scripts/${scriptFile}`, 'g');
  const barePath = new RegExp(`scripts/(${scriptFile})`, 'g');
  for (const [path, content] of files) {
    const skillOwner = /^skills\/([^/]+)\//.exec(path)?.[1] ?? null;
    for (const match of content.matchAll(fullPath)) {
      referenced.add(match[0]);
    }
    // Scan the bare form only where a full `skills/<name>/scripts/<file>` path has not already named
    // the helper, or the full path would be reported as a missing bare script.
    const bare = content.replace(fullPath, ' ');
    for (const match of bare.matchAll(barePath)) {
      const file = match[1] ?? '';
      const candidate = skillOwner === null ? `scripts/${file}` : `skills/${skillOwner}/scripts/${file}`;
      if (files.has(candidate) || files.has(`scripts/${file}`)) {
        continue;
      }
      problems.add(`\`${path}\` names scripts/${file}, but no such script ships with this harness`);
    }
  }
  for (const path of referenced) {
    if (!files.has(path)) {
      problems.add(`a component names ${path}, but no such script ships with this harness`);
    }
  }

  return { ok: problems.size === 0, problems: [...problems].sort() };
}

/** Apply one edit. A write replaces a component; a delete removes one, and refuses an absent path. */
export function applyHarnessEdit(harness: Harness, edit: HarnessEdit): Harness {
  const path = normalizeHarnessPath(edit.path);
  if (componentOf(path) === null) {
    throw new Error(`\`${path}\` is not on the editable harness surface`);
  }
  const without = harness.files.filter((file) => file.path !== path);
  if (edit.op === 'delete') {
    if (without.length === harness.files.length) {
      throw new Error(`delete: \`${path}\` is not in the harness`);
    }
    return { files: without.sort(byPath) };
  }
  if (edit.content === undefined) {
    throw new Error(`write: \`${path}\` needs content`);
  }
  return { files: [...without, { path, content: edit.content }].sort(byPath) };
}

/** Apply a candidate's edits in order. Editing the same path twice is refused, not last-wins. */
export function applyHarnessEdits(harness: Harness, edits: readonly HarnessEdit[]): Harness {
  const seen = new Set<string>();
  let current = harness;
  for (const edit of edits) {
    const path = normalizeHarnessPath(edit.path);
    if (seen.has(path)) {
      throw new Error(`candidate edits \`${path}\` more than once`);
    }
    seen.add(path);
    current = applyHarnessEdit(current, edit);
  }
  return current;
}

/** What changed between two harnesses, one entry per path, in path order. */
export function harnessDiff(parent: Harness, child: Harness): HarnessChange[] {
  const before = new Map(parent.files.map((file) => [file.path, file.content]));
  const after = new Map(child.files.map((file) => [file.path, file.content]));
  const paths = [...new Set([...before.keys(), ...after.keys()])].sort();
  const changes: HarnessChange[] = [];
  for (const path of paths) {
    const left = before.get(path) ?? null;
    const right = after.get(path) ?? null;
    if (left === null && right !== null) {
      changes.push({ path, kind: 'added', before: null, after: right });
    } else if (left !== null && right === null) {
      changes.push({ path, kind: 'removed', before: left, after: null });
    } else if (left !== right) {
      changes.push({ path, kind: 'changed', before: left, after: right });
    }
  }
  return changes;
}

/**
 * Load every file under a directory. Every file is loaded, not only the ones that look like
 * components, so an off-surface file is reported by `validateHarness` instead of being dropped
 * silently — the failure Harness2 warns about.
 */
export function loadHarnessDirectory(dir: string): Harness {
  return {
    files: filesUnder(dir).map((path) => ({
      path,
      content: readFileSync(join(dir, path), 'utf8'),
    })),
  };
}

/**
 * Write a harness to a directory. It writes the files it is given and deletes nothing, so a caller
 * that composes repeatedly should use a fresh output directory; a path that would escape the
 * directory is refused by `normalizeHarnessPath`, as at every other boundary.
 */
export function writeHarnessDirectory(dir: string, harness: Harness): void {
  for (const file of harness.files) {
    const path = join(dir, normalizeHarnessPath(file.path));
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, file.content, 'utf8');
  }
}
