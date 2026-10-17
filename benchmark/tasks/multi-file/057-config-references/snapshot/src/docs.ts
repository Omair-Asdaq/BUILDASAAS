import { envName } from './env.js';
import type { Setting } from './schema.js';

/** A Markdown table of the settings, sorted by key: type, default, environment variable and description. */
export function settingsTable(settings: readonly Setting[], prefix = 'APP_'): string {
  const rows = [...settings]
    .sort((a, b) => (a.key < b.key ? -1 : 1))
    .map((setting) => {
      const type = `${setting.type}${setting.required === true ? ' (required)' : ''}`;
      const fallback =
        setting.secret === true ? '(secret)' : setting.default === undefined ? '' : `\`${setting.default}\``;
      return `| \`${setting.key}\` | ${type} | ${fallback} | \`${envName(setting.key, prefix)}\` | ${setting.description ?? ''} |`;
    });
  return ['| Setting | Type | Default | Variable | Description |', '|---|---|---|---|---|', ...rows].join('\n');
}
