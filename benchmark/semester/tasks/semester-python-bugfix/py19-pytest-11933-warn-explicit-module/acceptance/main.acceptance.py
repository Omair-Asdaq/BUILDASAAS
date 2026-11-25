"""Acceptance for pytest issue #11933, mirroring the upstream test in testing/test_recwarn.py.

Inside `pytest.warns(UserWarning, match_expr="user warning")` two warnings are emitted: one matches, one
does not. The unmatched one is re-emitted on exit. A `module="warnings"` filter must not swallow it,
and a filter naming the module the warning was actually emitted from must turn it into an error.
"""

from __future__ import annotations

import re
import sys
import traceback
import unittest
import warnings
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parents[1] / "snapshot" / "src"))

from recwarn import WarningsChecker  # noqa: E402


class Issue11933(unittest.TestCase):
    def test_re_emit_filename_derived_module(self) -> None:
        # When no module is passed to warn_explicit it derives one from the filename by
        # stripping the ".py" suffix.
        derived_module = re.escape(Path(__file__).resolve().as_posix().removesuffix(".py"))
        with warnings.catch_warnings():
            # Must not match the re-emitted warning below; before the fix it did, because the warning
            # was attributed to the stdlib warnings module.
            warnings.filterwarnings("ignore", module="warnings")
            # Must match the re-emitted warning.
            warnings.filterwarnings(
                "error", category=DeprecationWarning, module=derived_module
            )
            with self.assertRaises(DeprecationWarning) as raised:
                with WarningsChecker(UserWarning, match_expr="user warning", _ispytest=True):
                    warnings.warn("user warning", UserWarning)
                    warnings.warn("unmatched", DeprecationWarning)
        self.assertIn("unmatched", str(raised.exception))

    def test_recorder_records_and_matches(self) -> None:
        with WarningsChecker(FutureWarning, match_expr="later", _ispytest=True):
            warnings.warn("later future warning", FutureWarning)


if __name__ == "__main__":
    result = unittest.main(exit=False, verbosity=2).result
    if not result.wasSuccessful():
        traceback.print_exc()
        sys.exit(1)
