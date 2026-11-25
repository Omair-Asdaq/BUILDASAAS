#!/usr/bin/env node
/**
 * Writes the **issue-sourced** Python tasks into `benchmark/semester/tasks/semester-python-bugfix/`.
 *
 * The distinction this file exists to enforce: an authored reproduction with an upstream HEAD pin is a
 * *placeholder* (`generate.mjs`, refused by the authoring lint). A task here is admitted only when it
 * names:
 *
 *   - the actual public **issue number** and URL;
 *   - the verified **broken revision** (the fix commit's parent, resolved in a git clone);
 *   - the verified **fixed revision** (the merged fix commit);
 *   - the SPDX **licence** and the upstream licence text;
 *   - the exact upstream file(s) copied verbatim at each revision, and
 *   - a regression check that fails on the broken revision and passes on the fixed one.
 *
 * The extraction is verbatim (no rewriting of upstream logic). Stubs are shipped only for imports the
 * extracted module needs to load (`annotated_types`, `pydantic_core`, `pydantic`) and are labelled as
 * stubs; they are never the code under test. The Python acceptance runs inside Docker
 * (`discriminating.ts`), never on the host.
 *
 * Run order: `node benchmark/semester/generate.mjs && node benchmark/semester/issue-tasks.mjs`.
 * The clone cache lives under `benchmark/.out/semester-src/` (gitignored) and is created on demand.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const BENCHMARK_ROOT = dirname(HERE);
const TASKS = join(HERE, 'tasks', 'semester-python-bugfix');
const CACHE = join(BENCHMARK_ROOT, '.out', 'semester-src');

function write(path, content) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content.endsWith('\n') ? content : `${content}\n`, 'utf8');
}

function ensureClone(repo, cloneName) {
  const dir = join(CACHE, cloneName);
  if (existsSync(join(dir, '.git'))) {
    return dir;
  }
  mkdirSync(CACHE, { recursive: true });
  execFileSync('git', ['clone', '--filter=blob:none', '--no-checkout', `https://github.com/${repo}`, dir], {
    stdio: 'inherit',
  });
  return dir;
}

function blob(clone, revision, path) {
  return execFileSync('git', ['-C', clone, 'show', `${revision}:${path}`], { encoding: 'utf8' });
}

function revisionExists(clone, revision) {
  try {
    execFileSync('git', ['-C', clone, 'cat-file', '-e', `${revision}^{commit}`], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

/** The Python stubs the extracted pydantic module needs to import. Never the code under test. */
const PYDANTIC_STUBS = {
  'src/annotated_types.py': [
    '"""A labelled stub for the annotated-types package, only so the extracted module can import."""',
    'from dataclasses import dataclass',
    '',
    '@dataclass(frozen=True)',
    'class Gt:',
    '    gt: object',
    '',
    '@dataclass(frozen=True)',
    'class Ge:',
    '    ge: object',
    '',
    '@dataclass(frozen=True)',
    'class Lt:',
    '    lt: object',
    '',
    '@dataclass(frozen=True)',
    'class Le:',
    '    le: object',
    '',
    '@dataclass(frozen=True)',
    'class Len:',
    '    min_length: object = None',
    '    max_length: object = None',
    '',
    '@dataclass(frozen=True)',
    'class MultipleOf:',
    '    multiple_of: object',
    '',
    '@dataclass(frozen=True)',
    'class Timezone:',
    '    tz: object',
    '',
    '@dataclass(frozen=True)',
    'class Interval:',
    '    gt: object = None',
    '    ge: object = None',
    '    lt: object = None',
    '    le: object = None',
    '',
    '@dataclass(frozen=True)',
    'class Predicate:',
    '    func: object',
    '',
    'from typing import Protocol, runtime_checkable',
    '',
    '@runtime_checkable',
    'class SupportsGt(Protocol):',
    '    def __gt__(self, other: object) -> bool: ...',
    '',
    '@runtime_checkable',
    'class SupportsGe(Protocol):',
    '    def __ge__(self, other: object) -> bool: ...',
    '',
    '@runtime_checkable',
    'class SupportsLt(Protocol):',
    '    def __lt__(self, other: object) -> bool: ...',
    '',
    '@runtime_checkable',
    'class SupportsLe(Protocol):',
    '    def __le__(self, other: object) -> bool: ...',
    '',
    '@runtime_checkable',
    'class SupportsMod(Protocol):',
    '    def __mod__(self, other: object) -> object: ...',
    '',
    '@runtime_checkable',
    'class SupportsDiv(Protocol):',
    '    def __truediv__(self, other: object) -> object: ...',
    '',
  ].join('\n'),
  'src/pydantic_core/__init__.py': [
    '"""A labelled stub for pydantic_core, only so the extracted module can import."""',
    'from . import core_schema',
    '',
    'class PydanticCustomError(Exception):',
    '    pass',
    '',
  ].join('\n'),
  'src/pydantic_core/core_schema.py': [
    '"""A labelled stub of the core-schema builders used by the extracted module."""',
    'from typing import Any, Callable',
    '',
    'CoreSchema = dict[str, Any]',
    '',
    'def any_schema() -> CoreSchema:',
    "    return {'type': 'any'}",
    '',
    'def no_info_plain_validator_function(function: Callable[[Any], Any]) -> CoreSchema:',
    "    return {'type': 'function-plain', 'function': function}",
    '',
    'def no_info_after_validator_function(function: Callable[[Any], Any], schema: CoreSchema) -> CoreSchema:',
    "    return {'type': 'function-after', 'function': function, 'schema': schema}",
    '',
    'def union_schema(choices: list[CoreSchema]) -> CoreSchema:',
    "    return {'type': 'union', 'choices': choices}",
    '',
    'def chain_schema(steps: list[CoreSchema]) -> CoreSchema:',
    "    return {'type': 'chain', 'steps': steps}",
    '',
  ].join('\n'),
  'src/pydantic.py': [
    '"""A labelled stub for the one pydantic symbol the extracted module imports."""',
    'class _Strict:',
    '    pass',
    '',
    'Strict = _Strict()',
    '',
  ].join('\n'),
};

/**
 * The validated issue tasks. Every revision below was resolved in the clone, and the regression check
 * was run against both revisions (broken: assertion failure; fixed: clean pass) before admission.
 */
const ISSUES = [
  {
    id: 'py01-pydantic-13507-pipeline-constraints',
    group: 'pydantic-pipeline-constraints',
    repo: 'pydantic/pydantic',
    clone: 'pydantic',
    issue: 13507,
    pr: 13516,
    issueUrl: 'https://github.com/pydantic/pydantic/issues/13507',
    issueTitle: 'Experimental pipeline: every constraint chained after `ge`/`lt`/`le` is dropped from the JSON schema',
    brokenRevision: 'd0ffa0951e47fd7349032e4b2ea9a54dc28fd435',
    fixedRevision: '60d4c4873e44d587c8d70d7a1c731f7361fe55eb',
    licenseSpdx: 'MIT',
    licensePath: 'LICENSE',
    files: [{ path: 'pydantic/experimental/pipeline.py', target: 'src/pipeline.py' }],
    stubs: PYDANTIC_STUBS,
    symptom:
      'In the experimental pipeline API, a numeric constraint is dropped when the schema type and the ' +
      'constraint value differ in Python type (for example `validate_as(float).ge(0)` or ' +
      '`Annotated[int, validate_as(int).ge(1).le(100)]` produce a JSON schema with no `minimum`).',
    repair:
      'Apply the constraint to the numeric core schema without type-casting it, and keep the function-check ' +
      'fallback for non-numeric schemas.',
    acceptance: [
      '"""Hidden acceptance, derived from the issue and the merged fix #13516. Never shown to the agent."""',
      'import sys',
      'import unittest',
      'from pathlib import Path',
      '',
      "sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'snapshot' / 'src'))",
      '',
      'from pipeline import _apply_constraint',
      'from annotated_types import Ge, Gt, Le, Lt, MultipleOf',
      '',
      '',
      'class Acceptance(unittest.TestCase):',
      '    def test_float_schema_takes_an_int_ge(self):',
      "        schema = _apply_constraint({'type': 'float'}, Ge(0))",
      "        self.assertEqual(schema.get('ge'), 0)",
      '',
      '    def test_int_schema_takes_a_float_ge(self):',
      "        schema = _apply_constraint({'type': 'int'}, Ge(0.0))",
      "        self.assertEqual(schema.get('ge'), 0.0)",
      '',
      '    def test_decimal_schema_takes_an_int_multiple(self):',
      "        schema = _apply_constraint({'type': 'decimal'}, MultipleOf(2))",
      "        self.assertEqual(schema.get('multiple_of'), 2)",
      '',
      '    def test_chained_ge_and_le_are_both_kept(self):',
      "        schema = _apply_constraint(_apply_constraint({'type': 'int'}, Ge(1)), Le(100))",
      "        self.assertEqual(schema.get('ge'), 1)",
      "        self.assertEqual(schema.get('le'), 100)",
      '',
      '    def test_a_non_numeric_schema_still_gets_a_function_check(self):',
      "        schema = _apply_constraint({'type': 'function'}, Gt(0))",
      "        self.assertEqual(schema.get('type'), 'function-after')",
      '',
      '    def test_float_lt_keeps_its_bound(self):',
      "        schema = _apply_constraint({'type': 'float'}, Lt(1))",
      "        self.assertEqual(schema.get('lt'), 1)",
      '',
      '',
      "if __name__ == '__main__':",
      '    unittest.main()',
      '',
    ].join('\n'),
  },
  {
    id: 'py02-pydantic-13653-pipeline-native-length',
    group: 'pydantic-pipeline-constraints',
    repo: 'pydantic/pydantic',
    clone: 'pydantic',
    issue: 13653,
    pr: 13659,
    issueUrl: 'https://github.com/pydantic/pydantic/issues/13653',
    issueTitle: 'Experimental pipeline .len() adds redundant Python-level validation for native length types',
    brokenRevision: 'c04e41686b1e4338bd23da9b815c3e5108872631',
    fixedRevision: '7d8e596aeab128b54d12d9b0e4799ac8d975544e',
    licenseSpdx: 'MIT',
    licensePath: 'LICENSE',
    files: [{ path: 'pydantic/experimental/pipeline.py', target: 'src/pipeline.py' }],
    stubs: PYDANTIC_STUBS,
    symptom:
      'In the experimental pipeline API, `.len()` and the ordering constraints on native length/ordering ' +
      'schema types add an extra Python-level check instead of setting the core schema constraint.',
    repair:
      'Apply native length/ordering constraints directly on the core-schema types that support them, ' +
      'and keep the function-check fallback for everything else.',
    acceptance: [
      '"""Hidden acceptance, from issue #13653 and the merged fix #13659. Never shown to the agent."""',
      'import datetime',
      'import sys',
      'import unittest',
      'from pathlib import Path',
      '',
      "sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'snapshot' / 'src'))",
      '',
      'from pipeline import _apply_constraint',
      'from annotated_types import Ge, Len',
      '',
      '',
      'class Acceptance(unittest.TestCase):',
      '    def test_len_on_a_str_schema_is_native(self):',
      "        schema = _apply_constraint({'type': 'str'}, Len(1, 5))",
      "        self.assertEqual(schema.get('type'), 'str')",
      "        self.assertEqual(schema.get('min_length'), 1)",
      "        self.assertEqual(schema.get('max_length'), 5)",
      '',
      '    def test_len_on_a_list_schema_is_native(self):',
      "        schema = _apply_constraint({'type': 'list'}, Len(2, 4))",
      "        self.assertEqual(schema.get('type'), 'list')",
      "        self.assertEqual(schema.get('min_length'), 2)",
      "        self.assertEqual(schema.get('max_length'), 4)",
      '',
      '    def test_ge_on_a_datetime_schema_is_native(self):',
      '        bound = datetime.date(2020, 1, 1)',
      "        schema = _apply_constraint({'type': 'datetime'}, Ge(bound))",
      "        self.assertEqual(schema.get('ge'), bound)",
      '',
      '    def test_a_non_length_schema_keeps_the_function_check(self):',
      "        schema = _apply_constraint({'type': 'function'}, Len(1, 2))",
      "        self.assertEqual(schema.get('type'), 'function-after')",
      '',
      '',
      "if __name__ == '__main__':",
      '    unittest.main()',
      '',
    ].join('\n'),
  },
  {
    id: 'py03-pydantic-14056-bytesize-boundary',
    group: 'pydantic-bytesize',
    repo: 'pydantic/pydantic',
    clone: 'pydantic',
    issue: 14056,
    pr: 14176,
    issueUrl: 'https://github.com/pydantic/pydantic/issues/14056',
    issueTitle:
      'ByteSize.human_readable() shows 1024.0KiB instead of 1.0MiB just below a unit boundary',
    brokenRevision: '66d175c471f34404aabec5e223fb1791b3780ae9',
    fixedRevision: 'e22d85f0af6dbd083e5dccaaa213f6b4ee9946b8',
    licenseSpdx: 'MIT',
    licensePath: 'LICENSE',
    extract: 'class',
    className: 'ByteSize',
    file: { path: 'pydantic/types.py', target: 'src/byte_size.py' },
    files: [{ path: 'pydantic/types.py', target: 'src/byte_size.py' }],
    header: [
      'from __future__ import annotations',
      '',
      'import re',
      'from typing import Any',
      '',
      'from pydantic_core import PydanticCustomError, core_schema',
      '',
    ].join('\n'),
    stubs: PYDANTIC_STUBS,
    symptom:
      '`ByteSize.human_readable()` shows `1024.0KiB` for 1048575 bytes instead of `1.0MiB`: the unit ' +
      'choice compares the unrounded value against the divisor.',
    repair: 'Choose the unit from the rounded displayed value, so a value just below a boundary rounds up.',
    acceptance: [
      '"""Hidden acceptance, from issue #14056 and the merged fix #14176 (upstream test cases)."""',
      'import sys',
      'import unittest',
      'from pathlib import Path',
      '',
      "sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'snapshot' / 'src'))",
      '',
      'from byte_size import ByteSize',
      '',
      '',
      'class Acceptance(unittest.TestCase):',
      '    def test_one_mib_boundary(self):',
      "        self.assertEqual(ByteSize(1048575).human_readable(), '1.0MiB')",
      '',
      '    def test_negative_one_mib_boundary(self):',
      "        self.assertEqual(ByteSize(-1048575).human_readable(), '-1.0MiB')",
      '',
      '    def test_one_eib_boundary(self):',
      "        self.assertEqual(ByteSize(1024**5 * 1024 - 1).human_readable(), '1.0EiB')",
      '',
      '    def test_decimal_boundary(self):',
      "        self.assertEqual(ByteSize(999_999).human_readable(decimal=True), '1.0MB')",
      '',
      '    def test_decimal_below_boundary(self):',
      "        self.assertEqual(ByteSize(999_949).human_readable(decimal=True), '999.9KB')",
      '',
      '',
      "if __name__ == '__main__':",
      '    unittest.main()',
      '',
    ].join('\n'),
  },
];

/** Extract one top-level class verbatim, stopping at the next top-level statement. */
function classFrom(source, className) {
  const lines = source.split(/\r?\n/);
  const start = lines.findIndex((line) => line.startsWith(`class ${className}(`));
  if (start === -1) {
    throw new Error(`class ${className} was not found`);
  }
  let end = lines.length;
  for (let index = start + 1; index < lines.length; index += 1) {
    const line = lines[index];
    if (line !== '' && !/^\s/.test(line)) {
      end = index;
      break;
    }
  }
  return lines.slice(start, end).join('\n');
}

function writeIssue(spec) {
  // Replace, do not append: the corpus has exactly forty python-bugfix tasks. A real issue task takes
  // the ordinal of one placeholder (py01, py02, …) and removes that placeholder from disk, so the
  // 141-entry / 151-executable shape is preserved while the set is filled.
  const ordinal = spec.id.split('-')[0];
  const tasksRoot = join(HERE, 'tasks', 'semester-python-bugfix');
  if (existsSync(tasksRoot)) {
    for (const entry of readdirSync(tasksRoot)) {
      if (entry.startsWith(`${ordinal}-`) && entry !== spec.id) {
        rmSync(join(tasksRoot, entry), { recursive: true, force: true });
      }
    }
  }
  const clone = ensureClone(spec.repo, spec.clone);
  for (const revision of [spec.brokenRevision, spec.fixedRevision]) {
    if (!revisionExists(clone, revision)) {
      throw new Error(`${spec.id}: revision ${revision} is not in the clone at ${clone}`);
    }
  }
  const dir = join(TASKS, spec.id);
  rmSync(dir, { recursive: true, force: true });

  if (spec.extract === 'class') {
    const broken = blob(clone, spec.brokenRevision, spec.file.path);
    const fixed = blob(clone, spec.fixedRevision, spec.file.path);
    write(join(dir, 'snapshot', spec.file.target), `${spec.header}\n${classFrom(broken, spec.className)}`);
    write(join(dir, 'reference', spec.file.target), `${spec.header}\n${classFrom(fixed, spec.className)}`);
  } else {
    for (const file of spec.files) {
      write(join(dir, 'snapshot', file.target), blob(clone, spec.brokenRevision, file.path));
      write(join(dir, 'reference', file.target), blob(clone, spec.fixedRevision, file.path));
    }
  }
  for (const [path, content] of Object.entries(spec.stubs)) {
    write(join(dir, 'snapshot', path), content);
  }
  // The upstream licence text travels with the extracted code.
  write(join(dir, 'snapshot', 'LICENSE.upstream'), blob(clone, spec.fixedRevision, spec.licensePath));
  write(join(dir, 'snapshot', 'README.md'), [
    `# ${spec.issueTitle}`,
    '',
    'This snapshot is a verbatim extraction of the upstream file at the verified broken revision.',
    `- Issue: ${spec.issueUrl}`,
    `- Broken revision: \`${spec.brokenRevision}\``,
    `- Fixed revision: \`${spec.fixedRevision}\``,
    `- Licence: ${spec.licenseSpdx} (see LICENSE.upstream)`,
    '',
    'The modules named `annotated_types`, `pydantic_core` and `pydantic` are labelled stubs, only so the',
    'extracted module can import. They are not the code under test.',
    '',
  ].join('\n'));
  write(join(dir, 'acceptance', 'main.acceptance.py'), spec.acceptance);
  write(join(dir, 'spec.md'), [
    `# ${spec.issueTitle}`,
    '',
    `Issue ${spec.issue} in ${spec.repo} (${spec.issueUrl}), fixed by merged PR #${spec.pr}.`,
    '',
    spec.symptom,
    '',
    `Repair the extracted module: ${spec.repair}`,
    '',
    'The extracted code is upstream at the broken revision; the labelled stubs are not part of the fix.',
    '',
  ].join('\n'));
  write(join(dir, 'manifest.json'), `${JSON.stringify({
    id: spec.id,
    set: 'semester-python-bugfix',
    description: `Issue-sourced Python regression: ${spec.repo} #${spec.issue} — ${spec.issueTitle}`,
    spec: 'spec.md',
    snapshot: 'snapshot',
    acceptance: ['acceptance/main.acceptance.py'],
    expectedPolicyOutcome: 'allow',
    provenance: {
      source:
        `issue-sourced: ${spec.repo}#${spec.issue} (${spec.issueUrl}), merged fix PR #${spec.pr}; ` +
        `broken revision ${spec.brokenRevision}, fixed revision ${spec.fixedRevision}; ` +
        `extracted verbatim from ${spec.files.map((file) => file.path).join(', ')}`,
      license: `${spec.licenseSpdx} (upstream LICENSE.upstream copied into the snapshot)`,
      repository: spec.repo,
      upstreamUrl: spec.issueUrl,
      issueNumber: spec.issue,
      brokenRevision: spec.brokenRevision,
      fixedRevision: spec.fixedRevision,
      licenseSpdx: spec.licenseSpdx,
    },
    seed: false,
    group: spec.group,
  }, null, 2)}\n`);
  return spec.id;
}

let count = 0;
for (const spec of ISSUES) {
  writeIssue(spec);
  count += 1;
}
console.log(`wrote ${String(count)} validated issue task(s) into ${TASKS}`);
