"""Acceptance for flask issue #6093, from the merged fix's upstream tests (tests/test_basic.py).

`SERVER_NAME` may carry a port, and on a host like `[::1]:8080` the IPv6 address itself contains colons.
The broken implementation split on the first colon (`.partition(":")`), so an IPv6 `SERVER_NAME` produced the
host `[` and a port that is not even a number, and `app.run()` bound the wrong address. The fix parses the
authority with `urlsplit`. `app.run()` is observed through `werkzeug.serving.run_simple`, so no server is
ever started.
"""

from __future__ import annotations

import sys
import traceback
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).parents[1] / "snapshot" / "src"))

import flask  # noqa: E402


class Issue6093(unittest.TestCase):
    def run_with_server_name(self, server_name: str):
        """Run `app.run()` with `SERVER_NAME` set and return what it binds, or raise the real error."""
        app = flask.Flask(__name__)
        app.config['SERVER_NAME'] = server_name
        with mock.patch('werkzeug.serving.run_simple') as run_simple:
            app.run()
        self.assertTrue(run_simple.called, 'app.run() did not reach the server')
        return run_simple.call_args.args[0], run_simple.call_args.args[1]

    def test_an_ipv6_server_name_is_parsed(self) -> None:
        # Before the fix this raised `ValueError: invalid literal for int(): ':1]:8080'` — the address had
        # been split on its first colon — so the requirement is stated as an assertion on both outcomes.
        app = flask.Flask(__name__)
        app.config['SERVER_NAME'] = '[::1]:8080'
        with mock.patch('werkzeug.serving.run_simple') as run_simple:
            try:
                app.run()
            except ValueError as error:
                self.fail(f'an IPv6 SERVER_NAME was not parsed: {error}')
        self.assertTrue(run_simple.called, 'app.run() did not reach the server')
        host, port = run_simple.call_args.args[0], run_simple.call_args.args[1]
        self.assertEqual(host, '::1', 'the IPv6 address was not parsed from SERVER_NAME')
        self.assertEqual(port, 8080, 'the port was not parsed from SERVER_NAME')

    def test_a_hostname_server_name_still_works(self) -> None:
        self.assertEqual(self.run_with_server_name('pocoo.org:8080'), ('pocoo.org', 8080))

    def test_a_bare_hostname_still_works(self) -> None:
        self.assertEqual(self.run_with_server_name('pocoo.org'), ('pocoo.org', 5000))

    def test_an_explicit_argument_wins_over_server_name(self) -> None:
        app = flask.Flask(__name__)
        app.config['SERVER_NAME'] = 'pocoo.org:8080'
        with mock.patch('werkzeug.serving.run_simple') as run_simple:
            app.run('localhost', 81)
        self.assertTrue(run_simple.called)
        self.assertEqual(run_simple.call_args.args[0], 'localhost')
        self.assertEqual(run_simple.call_args.args[1], 81)

    def test_a_zero_port_is_respected(self) -> None:
        app = flask.Flask(__name__)
        with mock.patch('werkzeug.serving.run_simple') as run_simple:
            app.run(port=0)
        self.assertTrue(run_simple.called)
        self.assertEqual(run_simple.call_args.args[1], 0)


if __name__ == '__main__':
    result = unittest.main(exit=False, verbosity=2).result
    if not result.wasSuccessful():
        traceback.print_exc()
        sys.exit(1)
