"""Hidden acceptance, from issue #14036 and the merged fix #14649 (upstream test case)."""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'snapshot' / 'src'))

from _pytest._code.code import ExceptionInfo


def g1():
    __tracebackhide__ = True  # noqa: F841 - pytest reads this local
    str.does_not_exist


def f3():
    __tracebackhide__ = True  # noqa: F841
    1 / 0


def f2():
    __tracebackhide__ = True  # noqa: F841
    third = None
    try:
        f3()
    except Exception as error:  # noqa: BLE001
        third = error
    first = None
    try:
        g1()
    except Exception as error:  # noqa: BLE001
        first = error
    raise ExceptionGroup('blah', [third, first])


def f1():
    __tracebackhide__ = True  # noqa: F841
    f2()


def render() -> str:
    try:
        f1()
    except ExceptionGroup as group:
        representation = ExceptionInfo.from_exception(group).getrepr(style='short')
        return str(representation)
    raise AssertionError('f1() did not raise an exception group')


class Acceptance(unittest.TestCase):
    def test_the_group_and_each_member_are_shown(self):
        output = render()
        self.assertIn('ExceptionGroup: blah', output)
        self.assertIn('ZeroDivisionError', output)
        self.assertIn('AttributeError', output)
        self.assertIn('does_not_exist', output)

    def test_hidden_frames_are_not_shown(self):
        output = render()
        self.assertNotIn('in f1', output)
        self.assertNotIn('in f2', output)
        self.assertNotIn('in f3', output)
        self.assertNotIn('in g1', output)


if __name__ == '__main__':
    unittest.main()
