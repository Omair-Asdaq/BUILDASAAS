/** `APP_DATABASE__MAX_CONNECTIONS` for `database.max_connections`: upper case, `__` between sections. */
export function envName(key: string, prefix: string): string {
  return `${prefix}${key
    .split('.')
    .map((part) => part.toUpperCase())
    .join('__')}`;
}

/** The key an environment variable sets; null for a variable without the prefix. */
export function keyFromEnv(variable: string, prefix: string): string | null {
  if (!variable.startsWith(prefix) || variable.length === prefix.length) {
    return null;
  }
  return variable.slice(prefix.length).toLowerCase().split('__').join('.');
}

/** The variables with the prefix that set no setting, sorted: likely typos, reported but not refused. */
export function strayVariables(
  env: Readonly<Record<string, string | undefined>>,
  prefix: string,
  settings: ReadonlyMap<string, unknown>,
): string[] {
  return Object.keys(env)
    .filter((variable) => {
      const key = keyFromEnv(variable, prefix);
      return key !== null && !settings.has(key);
    })
    .sort();
}
