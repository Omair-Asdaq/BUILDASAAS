# Nested `caplog.filtering` usage may remove filters early

This snapshot is a verbatim extraction of `LogCaptureFixture.filtering` from `src/_pytest/logging.py` at the
verified broken revision. The class around it is a labelled harness supplying the capture handler; it is not
the code under test.

- Issue: https://github.com/pytest-dev/pytest/issues/14189
- Broken revision: `6a30f9e5764d106ce5a37e5bb706e797d46e318f`
- Fixed revision: `c7f9e75c5d3b04bf96e8389a9eac6d98da2be8f4`
- Licence: MIT (see LICENSE.upstream)
