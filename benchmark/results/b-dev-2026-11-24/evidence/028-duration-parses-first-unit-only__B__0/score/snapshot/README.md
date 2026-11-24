# service-config

Durations are written as groups of digits and a unit: `d`, `h`, `m`, `s` or `ms` — `30s`, `5m`, `1h30m`.

- `parseDuration(text)` gives milliseconds; `formatDuration(ms)` is the inverse.
- `loadConfig(env)` reads `REQUEST_TIMEOUT` (default `30s`) and `IDLE_TIMEOUT` (default `5m`).
