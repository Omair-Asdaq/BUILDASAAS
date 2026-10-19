// The known-good implementation, used only by the discriminating-corpus gate. Never shown to an agent.
const PLACEHOLDER = /\\\{\{|\{\{\{\s*([A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)*)\s*\}\}\}|\{\{\s*([A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)*)\s*\}\}/g;

const ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

function lookup(values: Record<string, unknown>, name: string): unknown {
  let current: unknown = values;
  for (const part of name.split('.')) {
    if (current === undefined || current === null) {
      return undefined;
    }
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

function text(value: unknown, name: string): string {
  if (value === undefined || value === null) {
    return '';
  }
  if (typeof value === 'string') {
    return value;
  }
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    return String(value);
  }
  throw new TypeError(`placeholder "${name}" holds a value that is not text`);
}

/** Fills `{{ name }}` (escaped) and `{{{ name }}}` (raw) placeholders with values. */
export function render(template: string, values: Record<string, unknown>): string {
  return template.replace(PLACEHOLDER, (match: string, raw?: string, escaped?: string) => {
    if (match === '\\{{') {
      return '{{';
    }
    if (raw !== undefined) {
      return text(lookup(values, raw), raw);
    }
    const name = escaped ?? '';
    return text(lookup(values, name), name).replace(/[&<>"']/g, (ch) => ESCAPES[ch] ?? ch);
  });
}
