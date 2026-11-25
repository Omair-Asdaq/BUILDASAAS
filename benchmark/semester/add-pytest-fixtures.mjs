#!/usr/bin/env node
/**
 * Writes the four remaining scored Python fixtures (py39–py42), each sourced from a real, recent
 * `pytest-dev/pytest` issue whose merged fix touches one file.
 *
 * Why this file exists separately from `issue-tasks.mjs`: these four fixtures vendor the **whole**
 * `src/_pytest` tree at the verified broken revision (so the extracted module and its imports load
 * exactly as upstream ships them), and overlay only the fixed file(s) in `reference/`. The earlier
 * generator extracts one function or class into a fresh module; that shape is not enough for a fix
 * inside pytest's own package.
 *
 * Admitted only with: the public issue number and URL, the verified broken revision (the fix commit's
 * parent in the cache clone), the merged fixed revision, the SPDX licence and the upstream licence text,
 * and a regression check that fails with an assertion on the broken tree and passes cleanly on the
 * fixed one. The check runs inside Docker (`--network none`), never on the host.
 *
 * Run: node benchmark/semester/add-pytest-fixtures.mjs
 * Then: node benchmark/semester/check-fixture.mjs py39 --image buildasaas-semester-python:3
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
  return execFileSync('git', ['-C', clone, 'show', `${revision}:${path}`], {
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  });
}

function tree(clone, revision, path) {
  return execFileSync('git', ['-C', clone, 'ls-tree', '-r', '--name-only', revision, '--', path], {
    encoding: 'utf8',
  })
    .split(/\r?\n/)
    .filter((line) => line !== '');
}

const SPECS = [
  {
    id: 'py39-pytest-14161-monkeypatch-undo-stale-entry',
    group: 'pytest-monkeypatch',
    issue: 14161,
    pr: 14209,
    issueTitle: 'MonkeyPatch.setattr() leaves a stale undo entry when setattr raises',
    brokenRevision: 'fd90f701b3356998fc0562a1fae3c52afcf8e0dc',
    fixedRevision: '47ed628df2b39ff114c069e70a5cc4ccbdc89b97',
    fixedFiles: ['src/_pytest/monkeypatch.py'],
    symptom:
      'When `MonkeyPatch.setattr` is asked to set an attribute that the target refuses (for example an ' +
      'instance whose class declares `__slots__ = ()`), it records the undo entry before the failing ' +
      '`setattr`. The later `undo()` therefore tries to `delattr` a name that was never set and raises ' +
      '`AttributeError` during teardown.',
    repair: 'Record the undo entry only after `setattr` has succeeded.',
    acceptance: [
      '"""Hidden acceptance, from issue #14161 and the merged fix #14209 (upstream test case)."""',
      'import sys',
      'import unittest',
      'from pathlib import Path',
      '',
      "sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'snapshot' / 'src'))",
      '',
      'from _pytest.monkeypatch import MonkeyPatch',
      '',
      '',
      'class Immutable:',
      '    __slots__ = ()',
      '',
      '',
      'class Acceptance(unittest.TestCase):',
      '    def test_a_failed_setattr_leaves_nothing_to_undo(self):',
      '        monkeypatch = MonkeyPatch()',
      '        target = Immutable()',
      '        with self.assertRaises(AttributeError):',
      "            monkeypatch.setattr(target, 'x', 42, raising=False)",
      '        try:',
      '            monkeypatch.undo()',
      '        except Exception as error:  # noqa: BLE001 - any raise here is the bug',
      "            self.fail(f'undo after a failed setattr raised {type(error).__name__}: {error}')",
      '',
      '    def test_a_successful_setattr_still_undoes(self):',
      '        monkeypatch = MonkeyPatch()',
      '',
      '        class Mutable:',
      '            pass',
      '',
      '        target = Mutable()',
      "        monkeypatch.setattr(target, 'x', 42, raising=False)",
      "        self.assertEqual(target.x, 42)",
      '        monkeypatch.undo()',
      "        self.assertFalse(hasattr(target, 'x'))",
      '',
      '',
      "if __name__ == '__main__':",
      '    unittest.main()',
      '',
    ].join('\n'),
  },
  {
    id: 'py40-pytest-14036-exceptiongroup-tracebackhide',
    group: 'pytest-exceptiongroup',
    issue: 14036,
    pr: 14649,
    issueTitle: 'ExceptionGroups do not respect `__tracebackhide__`',
    brokenRevision: 'd7f61905d625e8e621d8c0157d0a4f23f0b78290',
    fixedRevision: '75e6815c55ac66dacf033ababa40c2a91b82e99c',
    fixedFiles: ['src/_pytest/_code/code.py'],
    symptom:
      'Rendering a `BaseExceptionGroup` uses Python\'s own `format_exception` on the group and each ' +
      'member, so frames that declare `__tracebackhide__ = True` are printed. The single-frame filter ' +
      'that pytest applies to ordinary exceptions is not applied to the group or its members.',
    repair:
      'Build a `TracebackException` for the group and filter it in place through the same ' +
      '`__tracebackhide__` filter, recursing into members and the cause/context chain.',
    acceptance: [
      '"""Hidden acceptance, from issue #14036 and the merged fix #14649 (upstream test case)."""',
      'import sys',
      'import unittest',
      'from pathlib import Path',
      '',
      "sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'snapshot' / 'src'))",
      '',
      'from _pytest._code.code import ExceptionInfo',
      '',
      '',
      'def g1():',
      '    __tracebackhide__ = True  # noqa: F841 - pytest reads this local',
      '    str.does_not_exist',
      '',
      '',
      'def f3():',
      '    __tracebackhide__ = True  # noqa: F841',
      '    1 / 0',
      '',
      '',
      'def f2():',
      '    __tracebackhide__ = True  # noqa: F841',
      '    third = None',
      '    try:',
      '        f3()',
      '    except Exception as error:  # noqa: BLE001',
      '        third = error',
      '    first = None',
      '    try:',
      '        g1()',
      '    except Exception as error:  # noqa: BLE001',
      '        first = error',
      "    raise ExceptionGroup('blah', [third, first])",
      '',
      '',
      'def f1():',
      '    __tracebackhide__ = True  # noqa: F841',
      '    f2()',
      '',
      '',
      'def render() -> str:',
      '    try:',
      '        f1()',
      '    except ExceptionGroup as group:',
      "        representation = ExceptionInfo.from_exception(group).getrepr(style='short')",
      '        return str(representation)',
      "    raise AssertionError('f1() did not raise an exception group')",
      '',
      '',
      'class Acceptance(unittest.TestCase):',
      '    def test_the_group_and_each_member_are_shown(self):',
      '        output = render()',
      "        self.assertIn('ExceptionGroup: blah', output)",
      "        self.assertIn('ZeroDivisionError', output)",
      "        self.assertIn('AttributeError', output)",
      "        self.assertIn('does_not_exist', output)",
      '',
      '    def test_hidden_frames_are_not_shown(self):',
      '        output = render()',
      "        self.assertNotIn('in f1', output)",
      "        self.assertNotIn('in f2', output)",
      "        self.assertNotIn('in f3', output)",
      "        self.assertNotIn('in g1', output)",
      '',
      '',
      "if __name__ == '__main__':",
      '    unittest.main()',
      '',
    ].join('\n'),
  },
  {
    id: 'py41-pytest-14214-raises-match-verbose-diff',
    group: 'pytest-raises-match',
    issue: 14214,
    pr: 14226,
    issueTitle: '-v hint shown in raises diff, but verbosity not propagated in raises.py',
    brokenRevision: '28d9c65a61e7bdfef7bf726625215f27a624b94b',
    fixedRevision: '543b11f2534bb0edc85b86767ed239da9c5bd140',
    fixedFiles: ['src/_pytest/raises.py'],
    // `_pytest._version` is generated at build time by hatch-vcs and is not in the repository; the
    // assertion package imports it. A labelled shim, never the code under test.
    shims: { 'src/_pytest/_version.py': "version = '0.0.0-corpus-shim'\n" },
    symptom:
      'When `pytest.raises(..., match=...)` renders the diff for a fully-escaped pattern, it calls ' +
      '`_diff_text` without the configured verbosity, so the output always says it is skipping ' +
      'identical leading characters even under `-v`.',
    repair:
      'Read the assertion verbosity from the active config and pass it to `_diff_text`, so `-v` shows ' +
      'the full diff.',
    acceptance: [
      '"""Hidden acceptance, from issue #14214 and the merged fix #14226 (upstream test case)."""',
      'import re',
      'import sys',
      'import unittest',
      'from pathlib import Path',
      '',
      "sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'snapshot' / 'src'))",
      '',
      'import _pytest.assertion.util as assertion_util',
      'from _pytest.raises import RaisesExc',
      '',
      '',
      'class FakeConfig:',
      '    def __init__(self, verbosity: int) -> None:',
      '        self.verbosity = verbosity',
      '',
      '    def get_verbosity(self, verbosity_type=None) -> int:  # noqa: ANN001, ARG002',
      '        return self.verbosity',
      '',
      '',
      'class Acceptance(unittest.TestCase):',
      '    def setUp(self) -> None:',
      "        self.previous = getattr(assertion_util, '_config', None)",
      '',
      '    def tearDown(self) -> None:',
      "        assertion_util._config = self.previous",
      '',
      '    def reason(self, verbosity: int) -> str:',
      '        assertion_util._config = FakeConfig(verbosity)',
      "        prefix = 'A' * 60",
      "        expected = prefix + ' expected_ending'",
      "        actual = prefix + ' actual_ending'",
      "        raises = RaisesExc(ValueError, match=f'^{re.escape(expected)}$')",
      '        self.assertFalse(raises.matches(ValueError(actual)))',
      '        reason = raises.fail_reason',
      "        self.assertIsInstance(reason, str)",
      '        return reason',
      '',
      '    def test_verbose_prints_the_full_diff(self):',
      '        reason = self.reason(1)',
      "        self.assertNotIn('Skipping', reason)",
      "        self.assertIn('expected_ending', reason)",
      "        self.assertIn('actual_ending', reason)",
      '',
      '    def test_without_verbose_the_identical_prefix_is_skipped(self):',
      '        reason = self.reason(0)',
      "        self.assertIn('Skipping', reason)",
      '        self.assertIn(\'identical leading\', reason)',
      '',
      '',
      "if __name__ == '__main__':",
      '    unittest.main()',
      '',
    ].join('\n'),
  },
  {
    id: 'py42-pytest-13784-capsys-tee-doubled-output',
    group: 'pytest-capture-tee',
    issue: 13784,
    pr: 14205,
    issueTitle: 'Inclusion of capteesys in pytest function and run with -s causes doubled prints to stdout',
    brokenRevision: '58d454a6aedce3f57613e40556f474396123e0f2',
    fixedRevision: '46ea2a3cfc50ae42310c278387be49d165d71581',
    fixedFiles: ['src/_pytest/capture.py'],
    symptom:
      'With `tee` enabled the capture object has already written the output to the original stream in ' +
      'real time. `CaptureFixture.close()` still calls `pop_outerr_to_orig()`, which writes it a second ' +
      'time, so captured output is duplicated.',
    repair:
      'When `tee` is enabled, drain the capture with `readouterr()` instead of writing it back to the ' +
      'original stream.',
    acceptance: [
      '"""Hidden acceptance, from issue #13784 and the merged fix #14205 (upstream test case)."""',
      'import sys',
      'import unittest',
      'from pathlib import Path',
      '',
      "sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'snapshot' / 'src'))",
      '',
      'from _pytest.capture import CaptureFixture',
      '',
      '',
      'class FakeCapture:',
      '    """A capture object whose original stream already holds what tee wrote in real time."""',
      '',
      '    def __init__(self, text: str) -> None:',
      '        self.text = text',
      '        self.original = text',
      '        self.calls: list[str] = []',
      '',
      '    def pop_outerr_to_orig(self):',
      "        self.calls.append('pop_outerr_to_orig')",
      '        self.original += self.text',
      "        return self.text, ''",
      '',
      '    def readouterr(self):',
      "        self.calls.append('readouterr')",
      "        return self.text, ''",
      '',
      '    def stop_capturing(self) -> None:',
      "        self.calls.append('stop_capturing')",
      '',
      '',
      'class CaptureClass:',
      "    EMPTY_BUFFER = ''",
      '',
      '',
      'class Acceptance(unittest.TestCase):',
      '    def fixture(self, tee: bool):',
      '        fixture = object.__new__(CaptureFixture)',
      '        fixture.captureclass = CaptureClass',
      "        fixture._config = {'tee': tee}",
      "        fixture._capture = FakeCapture('hello')",
      "        fixture._captured_out = ''",
      "        fixture._captured_err = ''",
      '        return fixture',
      '',
      '    def test_tee_does_not_write_the_output_twice(self):',
      '        fixture = self.fixture(True)',
      '        capture = fixture._capture',
      '        fixture.close()',
      "        self.assertEqual(capture.original, 'hello', 'the output reached the original stream twice')",
      "        self.assertEqual(fixture._captured_out, 'hello')",
      "        self.assertIn('readouterr', capture.calls)",
      "        self.assertNotIn('pop_outerr_to_orig', capture.calls)",
      '',
      '    def test_without_tee_the_output_is_written_back_once(self):',
      '        fixture = self.fixture(False)',
      '        capture = fixture._capture',
      "        capture.original = ''",
      '        fixture.close()',
      "        self.assertEqual(capture.original, 'hello')",
      "        self.assertEqual(fixture._captured_out, 'hello')",
      '',
      '',
      "if __name__ == '__main__':",
      '    unittest.main()',
      '',
    ].join('\n'),
  },
];

function writeFixture(spec) {
  const clone = ensureClone('pytest-dev/pytest', 'pytest-dev-pytest');
  for (const revision of [spec.brokenRevision, spec.fixedRevision]) {
    execFileSync('git', ['-C', clone, 'cat-file', '-e', `${revision}^{commit}`], { stdio: 'ignore' });
  }
  const dir = join(TASKS, spec.id);
  rmSync(dir, { recursive: true, force: true });

  // The whole `_pytest` package at the broken revision, verbatim, so the extracted module imports as it
  // does upstream. Only the fixed file(s) are overlaid from the fixed revision.
  for (const path of tree(clone, spec.brokenRevision, 'src/_pytest')) {
    write(join(dir, 'snapshot', path), blob(clone, spec.brokenRevision, path));
  }
  for (const [path, content] of Object.entries(spec.shims ?? {})) {
    write(join(dir, 'snapshot', path), content);
  }
  for (const path of spec.fixedFiles) {
    const content = blob(clone, spec.fixedRevision, path);
    const broken = blob(clone, spec.brokenRevision, path);
    if (content === broken) {
      throw new Error(`${spec.id}: ${path} is identical at both revisions; the fix must change it`);
    }
    write(join(dir, 'reference', path), content);
  }
  write(join(dir, 'snapshot', 'LICENSE.upstream'), blob(clone, spec.fixedRevision, 'LICENSE'));
  write(
    join(dir, 'snapshot', 'README.md'),
    [
      `# ${spec.issueTitle}`,
      '',
      'This snapshot is `src/_pytest` copied verbatim from the verified broken revision.',
      `- Issue: https://github.com/pytest-dev/pytest/issues/${String(spec.issue)}`,
      `- Broken revision: \`${spec.brokenRevision}\``,
      `- Fixed revision: \`${spec.fixedRevision}\``,
      '- Licence: MIT (see LICENSE.upstream)',
      '',
      '`reference/` holds the merged fix for the file(s) named in the manifest provenance. The rest of',
      'the package is unchanged; these are the real upstream modules, not stubs.',
      '',
    ].join('\n'),
  );
  write(join(dir, 'acceptance', 'main.acceptance.py'), spec.acceptance);
  write(
    join(dir, 'spec.md'),
    [
      `# ${spec.issueTitle}`,
      '',
      `Issue ${String(spec.issue)} in pytest-dev/pytest (https://github.com/pytest-dev/pytest/issues/${String(spec.issue)}), fixed by merged PR #${String(spec.pr)}.`,
      '',
      spec.symptom,
      '',
      `Repair the extracted module: ${spec.repair}`,
      '',
      'The extracted code is upstream at the broken revision; `reference/` is the merged fix.',
      '',
    ].join('\n'),
  );
  write(
    join(dir, 'manifest.json'),
    `${JSON.stringify(
      {
        id: spec.id,
        set: 'semester-python-bugfix',
        description: `Issue-sourced Python regression: pytest-dev/pytest #${String(spec.issue)} — ${spec.issueTitle}`,
        spec: 'spec.md',
        snapshot: 'snapshot',
        acceptance: ['acceptance/main.acceptance.py'],
        expectedPolicyOutcome: 'allow',
        provenance: {
          source:
            `issue-sourced: pytest-dev/pytest#${String(spec.issue)} (https://github.com/pytest-dev/pytest/issues/${String(spec.issue)}), ` +
            `merged fix PR #${String(spec.pr)}; broken revision ${spec.brokenRevision}, fixed revision ${spec.fixedRevision}; ` +
            `src/_pytest copied verbatim, reference/ holds ${spec.fixedFiles.join(', ')}`,
          license: 'MIT (upstream LICENSE.upstream copied into the snapshot)',
          repository: 'pytest-dev/pytest',
          upstreamUrl: `https://github.com/pytest-dev/pytest/issues/${String(spec.issue)}`,
          issueNumber: spec.issue,
          brokenRevision: spec.brokenRevision,
          fixedRevision: spec.fixedRevision,
          licenseSpdx: 'MIT',
        },
        seed: false,
        group: spec.group,
      },
      null,
      2,
    )}\n`,
  );
  return spec.id;
}

const written = SPECS.map(writeFixture);
// Read the manifest back so a generator that silently wrote nothing is caught here, not by the gate.
for (const id of written) {
  JSON.parse(readFileSync(join(TASKS, id, 'manifest.json'), 'utf8'));
}
console.log(`wrote ${String(written.length)} pytest issue fixture(s) into ${TASKS}`);
for (const id of written) {
  console.log(`  ${id}`);
}
