"""Acceptance for click issue #2110, from the merged fix's upstream tests (tests/test_testing.py).

`CliRunner.invoke()` gained a `context_settings` parameter. Before the fix it could not pass a context
setting whose name collides with one of invoke()'s own parameters — `color` is the concrete case — so a
caller who wanted to force the context's colour had no way to do it. The settings must reach the context,
take precedence over the command's declared settings for that invocation only, and collide with `extra`
like a duplicated keyword argument.
"""

from __future__ import annotations

import sys
import traceback
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parents[1] / "snapshot" / "src"))

import click  # noqa: E402
from click.testing import CliRunner  # noqa: E402


def styled_output(runner_color, context_settings):
    @click.command()
    @click.pass_context
    def cli(ctx):
        click.secho("hello world", fg="blue")
        return ctx.color

    result = CliRunner().invoke(
        cli,
        color=runner_color,
        context_settings=context_settings,
        standalone_mode=False,
    )
    return result


class Issue2110(unittest.TestCase):
    def test_a_context_color_setting_overrides_the_runner_color(self) -> None:
        cases = [
            (False, {"color": True}, True, True),
            (True, {"color": True}, True, True),
            (False, {"color": False}, False, False),
            (True, {"color": False}, False, False),
        ]
        read = 0
        for runner_color, settings, context_color, styled in cases:
            result = styled_output(runner_color, settings)
            self.assertIsNone(result.exception, f"invoke({runner_color}, {settings}) raised")
            self.assertIs(result.return_value, context_color, f"context color for {settings}")
            expected = click.style("hello world", fg="blue") if styled else "hello world"
            self.assertEqual(result.output, f"{expected}\n", f"output for {settings}")
            read += 1
        self.assertEqual(read, len(cases))

    def test_without_a_setting_the_runner_color_decides(self) -> None:
        cases = [
            (False, None, None, False),
            (True, None, None, True),
            (False, {}, None, False),
            (True, {}, None, True),
            (False, {"color": None}, None, False),
            (True, {"color": None}, None, True),
        ]
        read = 0
        for runner_color, settings, context_color, styled in cases:
            result = styled_output(runner_color, settings)
            self.assertIsNone(result.exception, f"invoke({runner_color}, {settings}) raised")
            self.assertIs(result.return_value, context_color, f"context color for {settings}")
            expected = click.style("hello world", fg="blue") if styled else "hello world"
            self.assertEqual(result.output, f"{expected}\n", f"output for {settings}")
            read += 1
        self.assertEqual(read, len(cases))

    def test_a_setting_overrides_the_command_for_one_invocation_only(self) -> None:
        @click.command(context_settings={"terminal_width": 60, "max_content_width": 70})
        @click.pass_context
        def cli(ctx):
            return ctx.terminal_width, ctx.max_content_width

        runner = CliRunner()
        result = runner.invoke(cli, context_settings={"terminal_width": 100}, standalone_mode=False)
        self.assertIsNone(result.exception)
        self.assertEqual(result.return_value, (100, 70))

        result = runner.invoke(cli, standalone_mode=False)
        self.assertIsNone(result.exception)
        self.assertEqual(result.return_value, (60, 70))
        self.assertEqual(cli.context_settings, {"terminal_width": 60, "max_content_width": 70})

    def test_a_setting_duplicated_in_extra_is_a_type_error(self) -> None:
        @click.command()
        def cli():
            pass

        runner = CliRunner()
        try:
            runner.invoke(
                cli,
                obj="extra",
                context_settings={"obj": "settings"},
                catch_exceptions=False,
            )
        except TypeError as error:
            self.assertIn("multiple values for keyword argument 'obj'", str(error))
        else:
            self.fail("a setting duplicated in extra was accepted instead of raising TypeError")


if __name__ == "__main__":
    result = unittest.main(exit=False, verbosity=2).result
    if not result.wasSuccessful():
        traceback.print_exc()
        sys.exit(1)
