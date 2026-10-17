# References between settings

`snapshot/` is our configuration library: a schema of typed settings, values layered from defaults, config
files, environment variables and overrides, where each value came from, a description that masks secrets, and
diffs between two configs. It has its own suite (`npm test`), and its README describes the rules.

Today every URL, path and connection string is written out in full in every environment, so a host changed in
one place stays stale in four others. Values should be able to refer to other settings and to environment
variables.

What must hold after your change:

1. In any value, from any layer (schema defaults included):
   - `${key}` stands for the value of the setting `key`, e.g. `${database.host}`;
   - `${env:NAME}` stands for the environment variable `NAME` of the `env` option;
   - either may end with `:-fallback`, used when the key or variable is not set: `${env:PORT:-8080}`. The
     fallback is plain text up to the closing `}`, and may be empty;
   - `$${` stands for a literal `${`.

   A key in a reference must look like a key (`database.host`), and a variable like `[A-Za-z_][A-Za-z0-9_]*`.
   `Config.load` refuses any other reference, or a `${` that is never closed, with `invalid_reference`.
2. References are replaced after layering and before types are checked. `${key}` takes the value of the layer
   that won for `key`, with its own references replaced. The result is then checked and converted as the
   setting's type, so `server.admin_port = 1${server.port}` is the int 18080 when `server.port` is 8080.
3. `Config.load` refuses with `unknown_reference` a reference, without a fallback, to a key or variable that is
   not set. It refuses references that loop with `reference_cycle` and the message
   `reference cycle: <a> -> <b> -> <a>`. The message lists only the keys of the loop, starting from the one
   that comes first alphabetically: `a = ${b}` and `b = ${a}` give `reference cycle: a -> b -> a`, and
   `x = ${x}` gives `reference cycle: x -> x`.
4. `raw(key)` keeps giving the text as written. New `text(key)` gives it with references replaced. New
   `references(key)` gives the keys and variables (`env:NAME`) it refers to directly, in order of first
   appearance and each once, whether or not a fallback was used.
5. `describe()` and diffs show the text with references replaced. A `describe()` line for a value with
   references ends `(<where> via <its references, comma-separated>)`, e.g.
   `(app.conf:2 via database.host, env:USER)`.
6. A value that uses a secret setting, directly or through other values, is secret too: `isSecret(key)` is true,
   `describe()` masks it, and diffs never show it.

Everything else is unchanged, and the existing suite keeps passing.
