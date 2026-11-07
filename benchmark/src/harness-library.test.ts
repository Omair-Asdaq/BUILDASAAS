import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  EMPTY_LIBRARY,
  addLibraryEntry,
  cueRelevance,
  experienceMarkdown,
  libraryEntryId,
  readHarnessLibrary,
  renderLibrary,
  selectLibraryEntries,
  writeHarnessLibrary,
} from './harness-library.js';
import type { ExperienceEntry, HarnessLibrary, HarnessLibraryEntry } from './harness-library.js';
import type { Harness } from './harness.js';

const harness: Harness = {
  files: [
    { path: 'systemprompt.md', content: 'Load the `reconcile` skill when reconciling a schedule.' },
    { path: 'guardrails.md', content: 'Never delete files outside the project.' },
    {
      path: 'skills/reconcile/SKILL.md',
      content: '---\nname: reconcile\ndescription: Reconcile files\n---\nRun scripts/check.py.',
    },
    { path: 'skills/reconcile/scripts/check.py', content: 'print("ok")\n' },
  ],
};

const experience: ExperienceEntry = {
  cue: 'a schedule, roster and budget must be reconciled across files',
  lesson: 'inventory every input with scripts/check.py before writing the deliverable',
  evidence: ['the reference never reconciled the files; the candidate did and succeeded'],
  confidence: 'low',
};

const entry = (overrides: Partial<HarnessLibraryEntry> = {}): HarnessLibraryEntry => {
  const id = overrides.id ?? libraryEntryId('task-1', harness);
  return {
    id,
    taskId: 'task-1',
    taskSet: 'primary',
    harness: harness.files,
    experience,
    adoptedAt: '2026-10-26T00:00:00.000Z',
    ...overrides,
  };
};

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

describe('adding an adopted harness', () => {
  it('stores an entry whose harness validates and whose lesson has evidence', () => {
    const library = addLibraryEntry(EMPTY_LIBRARY, entry());
    expect(library.entries).toHaveLength(1);
    expect(library.entries[0]?.experience.cue).toContain('schedule');
    expect(libraryEntryId('task-1', harness)).toMatch(/^harness-[0-9a-f]{12}$/);
  });

  it('refuses an entry with no evidence, an invalid harness, or a duplicate id', () => {
    expect(() =>
      addLibraryEntry(EMPTY_LIBRARY, entry({ experience: { ...experience, evidence: [] } })),
    ).toThrow('no evidence');
    expect(() =>
      addLibraryEntry(EMPTY_LIBRARY, entry({ harness: [...harness.files, { path: 'README.md', content: 'x' }] })),
    ).toThrow('does not validate');
    const withEntry = addLibraryEntry(EMPTY_LIBRARY, entry());
    expect(() => addLibraryEntry(withEntry, entry())).toThrow('already exists');
    expect(() =>
      addLibraryEntry(EMPTY_LIBRARY, entry({ experience: { ...experience, cue: '' } })),
    ).toThrow('no cue');
  });
});

describe('selecting entries for a task', () => {
  it('only offers entries from the same set, ranked by cue relevance, with a stable tie-break', () => {
    const relevant = entry({
      id: 'harness-relevant',
      experience: { ...experience, cue: 'reconcile schedule roster budget across files' },
    });
    const irrelevant = entry({
      id: 'harness-irrelevant',
      experience: { ...experience, cue: 'a legal redline must survive conversion to text' },
    });
    const otherSet = entry({
      id: 'harness-other-set',
      taskSet: 'secondary',
      experience: { ...experience, cue: 'reconcile schedule roster budget across files' },
    });
    const library: HarnessLibrary = {
      version: 1,
      entries: [irrelevant, relevant, otherSet],
    };
    const selected = selectLibraryEntries(library, {
      id: 'task-2',
      set: 'primary',
      description: 'reconcile the schedule, roster and budget files',
    });
    expect(selected.map((candidate) => candidate.id)).toEqual(['harness-relevant', 'harness-irrelevant']);
    expect(selected.some((candidate) => candidate.taskSet === 'secondary')).toBe(false);
    expect(selectLibraryEntries(library, { id: 'task-2', set: 'primary', description: '' }, 1)).toHaveLength(1);
    expect(cueRelevance('schedule roster', 'the schedule and the roster')).toBeGreaterThan(0);
    expect(cueRelevance('', 'anything')).toBe(0);
    expect(() => selectLibraryEntries(library, { id: 'x', set: 'primary', description: '' }, 0)).toThrow(
      'limit must be an integer',
    );
  });
});

describe('the EXPERIENCE.md and the library index', () => {
  it('renders the cue, lesson, evidence and confidence in a fixed shape', () => {
    const markdown = experienceMarkdown(entry());
    expect(markdown).toContain('cue: a schedule, roster and budget');
    expect(markdown).toContain('lesson: inventory every input');
    expect(markdown).toContain('- the reference never reconciled the files');
    expect(markdown).toContain('confidence: low');
    expect(markdown).toContain('task: task-1 (primary)');
  });

  it('renders an empty library as empty, and a non-empty one per entry', () => {
    expect(renderLibrary(EMPTY_LIBRARY)).toBe('harness library: empty');
    expect(renderLibrary({ version: 1, entries: [entry()] })).toContain('1 entry/entries');
  });
});

describe('persisting the library', () => {
  it('round-trips an entry through a file, and a missing file is an empty library', () => {
    const root = mkdtempSync(join(tmpdir(), 'buildasaas-library-'));
    roots.push(root);
    const path = join(root, 'library.json');
    expect(readHarnessLibrary(path)).toEqual(EMPTY_LIBRARY);
    const library = addLibraryEntry(EMPTY_LIBRARY, entry());
    writeHarnessLibrary(path, library);
    expect(readHarnessLibrary(path)).toEqual(library);
  });

  it('refuses malformed JSON and an entry whose harness does not validate', () => {
    const root = mkdtempSync(join(tmpdir(), 'buildasaas-library-'));
    roots.push(root);
    const path = join(root, 'library.json');
    writeFileSync(path, 'not json', 'utf8');
    expect(() => readHarnessLibrary(path)).toThrow();
    writeFileSync(
      path,
      `${JSON.stringify({ version: 1, entries: [{ ...entry(), harness: [{ path: 'README.md', content: 'x' }] }] })}\n`,
      'utf8',
    );
    expect(() => readHarnessLibrary(path)).toThrow('does not validate');
  });
});
