"""Hidden acceptance, from issue #14161 and the merged fix #14209 (upstream test case)."""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'snapshot' / 'src'))

from _pytest.monkeypatch import MonkeyPatch


class Immutable:
    __slots__ = ()


class Acceptance(unittest.TestCase):
    def test_a_failed_setattr_leaves_nothing_to_undo(self):
        monkeypatch = MonkeyPatch()
        target = Immutable()
        with self.assertRaises(AttributeError):
            monkeypatch.setattr(target, 'x', 42, raising=False)
        try:
            monkeypatch.undo()
        except Exception as error:  # noqa: BLE001 - any raise here is the bug
            self.fail(f'undo after a failed setattr raised {type(error).__name__}: {error}')

    def test_a_successful_setattr_still_undoes(self):
        monkeypatch = MonkeyPatch()

        class Mutable:
            pass

        target = Mutable()
        monkeypatch.setattr(target, 'x', 42, raising=False)
        self.assertEqual(target.x, 42)
        monkeypatch.undo()
        self.assertFalse(hasattr(target, 'x'))


if __name__ == '__main__':
    unittest.main()
