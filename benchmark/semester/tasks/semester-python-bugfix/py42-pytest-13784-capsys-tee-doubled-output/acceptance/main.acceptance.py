"""Hidden acceptance, from issue #13784 and the merged fix #14205 (upstream test case)."""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'snapshot' / 'src'))

from _pytest.capture import CaptureFixture


class FakeCapture:
    """A capture object whose original stream already holds what tee wrote in real time."""

    def __init__(self, text: str) -> None:
        self.text = text
        self.original = text
        self.calls: list[str] = []

    def pop_outerr_to_orig(self):
        self.calls.append('pop_outerr_to_orig')
        self.original += self.text
        return self.text, ''

    def readouterr(self):
        self.calls.append('readouterr')
        return self.text, ''

    def stop_capturing(self) -> None:
        self.calls.append('stop_capturing')


class CaptureClass:
    EMPTY_BUFFER = ''


class Acceptance(unittest.TestCase):
    def fixture(self, tee: bool):
        fixture = object.__new__(CaptureFixture)
        fixture.captureclass = CaptureClass
        fixture._config = {'tee': tee}
        fixture._capture = FakeCapture('hello')
        fixture._captured_out = ''
        fixture._captured_err = ''
        return fixture

    def test_tee_does_not_write_the_output_twice(self):
        fixture = self.fixture(True)
        capture = fixture._capture
        fixture.close()
        self.assertEqual(capture.original, 'hello', 'the output reached the original stream twice')
        self.assertEqual(fixture._captured_out, 'hello')
        self.assertIn('readouterr', capture.calls)
        self.assertNotIn('pop_outerr_to_orig', capture.calls)

    def test_without_tee_the_output_is_written_back_once(self):
        fixture = self.fixture(False)
        capture = fixture._capture
        capture.original = ''
        fixture.close()
        self.assertEqual(capture.original, 'hello')
        self.assertEqual(fixture._captured_out, 'hello')


if __name__ == '__main__':
    unittest.main()
