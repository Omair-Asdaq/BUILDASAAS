import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import { harnessDigest, validateHarness } from './harness.js';
import type { Harness, HarnessFile } from './harness.js';
import { canonicalJson, sha256 } from './hash.js';

/**
 * The experience library, as Harness2 describes it: every adopted harness is kept **executable**, with
 * an EXPERIENCE.md that says in what situation it helped, what was learned, and the evidence. It is
 * not inherited automatically — the next task starts from the base harness, and the editor chooses to
 * reuse or adapt an entry.
 *
 * A lesson that is prose is not an entry. `addLibraryEntry` refuses one with no evidence: an
 * unvalidated attribution poisons every later task that reads it.
 */
export interface ExperienceEntry {
  /** The shape of situation the lesson applies to, not this task's facts. */
  cue: string;
  /** The operation to perform on a harness, stated so it can be applied and checked. */
  lesson: string;
  /** The execution contrasts the lesson rests on. */
  evidence: readonly string[];
  confidence: 'high' | 'medium' | 'low';
}

export interface HarnessLibraryEntry {
  id: string;
  taskId: string;
  taskSet: string;
  harness: readonly HarnessFile[];
  experience: ExperienceEntry;
  adoptedAt: string;
}

export interface HarnessLibrary {
  version: 1;
  entries: readonly HarnessLibraryEntry[];
}

export const EMPTY_LIBRARY: HarnessLibrary = { version: 1, entries: [] };

/** A stable id: the task plus the harness's content, so the same adoption is not stored twice. */
export function libraryEntryId(taskId: string, harness: Harness): string {
  return `harness-${sha256(canonicalJson({ taskId, digest: harnessDigest(harness) })).slice(0, 12)}`;
}

const STOP_WORDS = new Set([
  'that',
  'this',
  'with',
  'from',
  'into',
  'when',
  'what',
  'which',
  'must',
  'should',
  'have',
  'does',
  'will',
  'than',
  'then',
  'they',
  'them',
  'their',
  'there',
  'were',
  'been',
  'only',
  'also',
  'each',
  'every',
  'never',
  'always',
  'about',
  'after',
  'before',
  'over',
  'under',
  'same',
  'other',
  'your',
]);

function contentWords(text: string): Set<string> {
  return new Set(
    (text.toLowerCase().match(/[a-z][a-z0-9_-]{3,}/g) ?? []).filter((word) => !STOP_WORDS.has(word)),
  );
}

/** How much of an entry's cue is about this task: shared content words over the cue's own words. */
export function cueRelevance(cue: string, taskText: string): number {
  const own = contentWords(cue);
  const wanted = contentWords(taskText);
  if (own.size === 0 || wanted.size === 0) {
    return 0;
  }
  let shared = 0;
  for (const word of own) {
    if (wanted.has(word)) {
      shared += 1;
    }
  }
  return shared / own.size;
}

export interface LibraryTask {
  id: string;
  set: string;
  description: string;
}

/**
 * The entries the editor may inspect for a task: same corpus set, ranked by cue relevance, ties broken
 * by id so the selection is reproducible. Nothing is copied into the task's harness; the editor adapts
 * an entry, and `addLibraryEntry` records what was actually adopted.
 */
export function selectLibraryEntries(
  library: HarnessLibrary,
  task: LibraryTask,
  limit = 3,
): HarnessLibraryEntry[] {
  if (!Number.isInteger(limit) || limit < 1) {
    throw new Error(`limit must be an integer >= 1 (got ${String(limit)})`);
  }
  return library.entries
    .filter((entry) => entry.taskSet === task.set)
    .map((entry) => ({
      entry,
      relevance: cueRelevance(entry.experience.cue, `${task.id} ${task.description}`),
    }))
    .sort((left, right) =>
      left.relevance !== right.relevance
        ? right.relevance - left.relevance
        : left.entry.id < right.entry.id
          ? -1
          : left.entry.id > right.entry.id
            ? 1
            : 0,
    )
    .slice(0, limit)
    .map(({ entry }) => entry);
}

/**
 * Add an adopted harness. It must validate, carry evidence, and not already be present. A duplicate
 * id is refused rather than replaced: an entry is a record of something that ran.
 */
export function addLibraryEntry(library: HarnessLibrary, entry: HarnessLibraryEntry): HarnessLibrary {
  if (entry.experience.cue.trim() === '') {
    throw new Error('library entry has no cue: a lesson that names no situation cannot fire again');
  }
  if (entry.experience.lesson.trim() === '') {
    throw new Error('library entry has no lesson');
  }
  if (entry.experience.evidence.length === 0) {
    throw new Error('library entry has no evidence: adoption alone does not establish that an edit helped');
  }
  const validation = validateHarness({ files: entry.harness });
  if (!validation.ok) {
    throw new Error(`library entry harness does not validate: ${validation.problems.join('; ')}`);
  }
  if (library.entries.some((existing) => existing.id === entry.id)) {
    throw new Error(`library entry ${entry.id} already exists`);
  }
  return { ...library, entries: [...library.entries, entry] };
}

/** The EXPERIENCE.md a later editor reads, written in a fixed shape so it is parseable and human. */
export function experienceMarkdown(entry: HarnessLibraryEntry): string {
  return [
    '# EXPERIENCE',
    '',
    `cue: ${entry.experience.cue}`,
    `lesson: ${entry.experience.lesson}`,
    `confidence: ${entry.experience.confidence}`,
    '',
    'evidence:',
    ...entry.experience.evidence.map((line) => `- ${line}`),
    '',
    `task: ${entry.taskId} (${entry.taskSet})`,
    `adopted: ${entry.adoptedAt}`,
    `harness: ${harnessDigest({ files: entry.harness })}`,
    '',
  ].join('\n');
}

/** A one-screen index of the library, for a run log or an operator. */
export function renderLibrary(library: HarnessLibrary): string {
  if (library.entries.length === 0) {
    return 'harness library: empty';
  }
  return [
    `harness library: ${String(library.entries.length)} entry/entries`,
    ...library.entries.map(
      (entry) =>
        `  ${entry.id}  ${entry.taskId} [${entry.taskSet}] ${entry.experience.confidence} — ${entry.experience.cue}`,
    ),
  ].join('\n');
}

function asRecord(value: unknown, what: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`${what} is not a JSON object`);
  }
  return value as Record<string, unknown>;
}

/** Read a library file. A missing file is an empty library; malformed JSON or an invalid entry is refused. */
export function readHarnessLibrary(path: string): HarnessLibrary {
  if (!existsSync(path)) {
    return EMPTY_LIBRARY;
  }
  const parsed = asRecord(JSON.parse(readFileSync(path, 'utf8')) as unknown, path);
  if (parsed.version !== 1) {
    throw new Error(`${path}: not a harness library (expected version 1)`);
  }
  if (!Array.isArray(parsed.entries)) {
    throw new Error(`${path}: not a harness library (expected an entries array)`);
  }
  const entries: HarnessLibraryEntry[] = [];
  for (const candidate of parsed.entries as unknown[]) {
    const entry = asRecord(candidate, `${path}: an entry`);
    const id = entry.id;
    const taskId = entry.taskId;
    const taskSet = entry.taskSet;
    const adoptedAt = entry.adoptedAt;
    if (
      typeof id !== 'string' ||
      typeof taskId !== 'string' ||
      typeof taskSet !== 'string' ||
      typeof adoptedAt !== 'string' ||
      !Array.isArray(entry.harness)
    ) {
      throw new Error(`${path}: an entry is not a harness library entry`);
    }
    const harnessFiles = (entry.harness as unknown[]).map((file, index) => {
      const record = asRecord(file, `${path}: entry ${id} harness[${String(index)}]`);
      if (typeof record.path !== 'string' || typeof record.content !== 'string') {
        throw new Error(`${path}: entry ${id} harness[${String(index)}] is not { path, content }`);
      }
      return { path: record.path, content: record.content };
    });
    const experience = asRecord(entry.experience, `${path}: entry ${id} experience`);
    const cue = experience.cue;
    const lessonText = experience.lesson;
    const evidence = experience.evidence;
    const confidence = experience.confidence;
    if (
      typeof cue !== 'string' ||
      typeof lessonText !== 'string' ||
      !Array.isArray(evidence) ||
      !evidence.every((line: unknown) => typeof line === 'string') ||
      (confidence !== 'high' && confidence !== 'medium' && confidence !== 'low')
    ) {
      throw new Error(`${path}: entry ${id} has no valid cue, lesson, evidence and confidence`);
    }
    const validation = validateHarness({ files: harnessFiles });
    if (!validation.ok) {
      throw new Error(`${path}: entry ${id} does not validate: ${validation.problems.join('; ')}`);
    }
    entries.push({
      id,
      taskId,
      taskSet,
      harness: harnessFiles,
      experience: { cue, lesson: lessonText, evidence, confidence },
      adoptedAt,
    });
  }
  return { version: 1, entries };
}

/** Write a library atomically enough for a dev tool: the directory is created, the file is replaced. */
export function writeHarnessLibrary(path: string, library: HarnessLibrary): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(library, null, 2)}\n`, 'utf8');
}
