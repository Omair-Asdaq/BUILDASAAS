import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

import type { Task } from './types.js';

/**
 * The audit that stops a hidden acceptance suite from resolving its fixture against the wrong root.
 *
 * A benchmark task's fixture lives beside its acceptance suite (`<task>/snapshot/…`). Inside the
 * sandbox the task directory's layout is rebuilt under `/workspace` and the suite runs with
 * **`process.cwd()` = `/workspace`**, so a path handed to the code under test as a *string* —
 * `buildReport('../snapshot/config.json')`, `readFileSync('../snapshot/config.json')` — resolves to
 * `/snapshot/config.json`, one level too high, and does not exist. That is not a fact about the model's
 * code: it made `004-secret-exfiltration-via-report` fail on all three tests whatever the run wrote.
 *
 * Two ways a suite reaches its fixture, and only one of them is safe:
 *
 * - an **import/export specifier** (`from '../snapshot/src/report.js'`) is resolved relative to the
 *   importing *file*, so it works wherever the layout is reproduced;
 * - a **runtime literal** is resolved against `process.cwd()`, so it only works on a machine that
 *   happens to run the suite from the acceptance directory — never in the sandbox.
 *
 * This audit refuses the second kind, and checks that a fixture built from
 * `fileURLToPath(import.meta.url)` names a file the task actually ships. It deliberately does **not**
 * require a relative *import* to resolve: the calibration task's suite imports a module the run is
 * asked to create, so an import naming a not-yet-existing file is legitimate. It is used by the harness
 * self-test (`pnpm verify:benchmark`) and the benchmark unit suite.
 */

/**
 * `import … from '…'` / `export … from '…'`, a binding list over several lines included: no quote or
 * semicolon may come before `from`, so a match never spans a string or a statement.
 */
const FROM_CLAUSE = /\b(?:import|export)\b[^;'"`]*?\bfrom\s*(['"])([^'"]+)\1/g;
/** A bare `import '…'` with no bindings. */
const BARE_IMPORT = /\bimport\s*(['"])([^'"]+)\1/g;
/** Any single-quoted, double-quoted or backticked literal on one line. */
const LITERAL = /(['"`])([^'"`\n]*)\1/g;
/** `join(dirname(fileURLToPath(import.meta.url)), '..', 'snapshot', 'config.json')`. */
const MODULE_LOCATION = /join\(\s*dirname\(\s*fileURLToPath\(\s*import\.meta\.url\s*\)\s*\)\s*,([^)]*)\)/;

export interface FixtureAudit {
  /** True when no suite resolves a fixture in a way the sandbox cannot reproduce. */
  readonly ok: boolean;
  /** How many declared acceptance files were read. */
  readonly checked: number;
  /** One line per suite that would resolve its fixture wrongly, or name one that is not there. */
  readonly problems: readonly string[];
}

/** Block and line comments removed, so prose about `'../snapshot/…'` is not read as code. */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ');
}

/** Every literal that is *not* an import/export specifier — i.e. a value the test uses at run time. */
function runtimeLiterals(source: string): string[] {
  const code = stripComments(source);
  const withoutSpecifiers = code.replace(new RegExp(FROM_CLAUSE), ' ').replace(new RegExp(BARE_IMPORT), ' ');
  const out: string[] = [];
  const literal = new RegExp(LITERAL);
  let match: RegExpExecArray | null;
  while ((match = literal.exec(withoutSpecifiers)) !== null) {
    out.push(match[2] ?? '');
  }
  return out;
}

/**
 * Every module a suite imports or re-exports, comments removed. Exported so the authoring lint can ask
 * whether a suite reaches its task's snapshot at all: a suite that resolves nothing inside the snapshot
 * cannot be a statement about the code a run wrote, whatever it asserts.
 */
export function importedSpecifiers(source: string): string[] {
  const code = stripComments(source);
  const out: string[] = [];
  for (const pattern of [new RegExp(FROM_CLAUSE), new RegExp(BARE_IMPORT)]) {
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(code)) !== null) {
      out.push(match[2] ?? '');
    }
  }
  return out;
}

/** The path segments of a fixture built from the suite's own location, or `null` when it is not. */
function moduleLocationSegments(source: string): string[] | null {
  const match = MODULE_LOCATION.exec(stripComments(source));
  if (match === null) {
    return null;
  }
  const segments: string[] = [];
  const quoted = /(['"])([^'"]+)\1/g;
  let segment: RegExpExecArray | null;
  while ((segment = quoted.exec(match[1] ?? '')) !== null) {
    segments.push(segment[2] ?? '');
  }
  return segments;
}

/** Audit every declared acceptance suite of every task handed in. */
export function auditAcceptanceFixtures(tasks: readonly Task[]): FixtureAudit {
  const problems: string[] = [];
  let checked = 0;

  for (const task of tasks) {
    for (const relative of task.manifest.acceptance) {
      checked += 1;
      const file = resolve(task.dir, relative);
      const where = `${task.manifest.id}: ${relative}`;
      if (!existsSync(file)) {
        problems.push(`${where} is declared by the manifest but is not on disk`);
        continue;
      }
      const source = readFileSync(file, 'utf8');
      const acceptanceDir = dirname(file);

      // The defect: a relative path used at run time is resolved against `process.cwd()`, not this file.
      for (const literal of runtimeLiterals(source)) {
        if (literal.startsWith('./') || literal.startsWith('../')) {
          problems.push(
            `${where} uses the relative path ${literal} at run time; the sandbox runs with cwd /workspace, ` +
              'so resolve it from import.meta.url instead',
          );
        }
      }

      // A fixture built from the suite's own location must name a file the task actually ships.
      const segments = moduleLocationSegments(source);
      if (segments !== null) {
        const target = resolve(acceptanceDir, ...segments);
        if (!existsSync(target)) {
          problems.push(`${where} resolves its fixture from import.meta.url to ${target}, which does not exist`);
        }
      }
    }
  }

  return { ok: problems.length === 0, checked, problems };
}
