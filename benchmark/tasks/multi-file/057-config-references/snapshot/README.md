# config

Typed settings, layered from defaults, config files, the environment and overrides.

## Modules

- `src/schema.ts` — settings, their types, and converting text to them.
- `src/durations.ts` — `30s`, `1h30m`.
- `src/source.ts` — the config file format.
- `src/layers.ts` — values by key, and where each came from.
- `src/env.ts` — settings from environment variables.
- `src/redact.ts` — masking secrets.
- `src/describe.ts` — a config as text.
- `src/diff.ts` — what changed between two configs.
- `src/docs.ts` — a Markdown table of the settings.
- `src/profiles.ts` — which files a profile such as `staging` loads.
- `src/config.ts` — `Config`, the entry point.

## Rules

- Layers, lowest first: schema defaults, config files in the order given, environment variables, overrides.
  The highest layer with a value wins; `origin(key)` says which, and `replaced(key)` what it replaced.
- Config files: `key = value` lines, `[section]` headers that prefix the keys under them, and `#` comments. A
  value in double quotes keeps its spaces and may use `\n`, `\t`, `\"` and `\\`.
- Environment variables: `APP_DATABASE__MAX_CONNECTIONS` sets `database.max_connections` (the prefix, upper
  case, `__` between sections). Variables with the prefix that set no setting are reported by `warnings()`,
  not refused.
- Every value is checked against its setting's type when loading. `Config.load` refuses with
  `invalid_config`, listing every problem in `problems`.
- Secrets are never shown: `describe()` masks them (`******`, followed by the last four characters for a value
  of 16 characters or more), and diffs say only that they changed.
- Refusals throw `ConfigError` with a stable `code`.

## Tests

`npm test` runs `src/config.test.ts`.
