// The known-good implementation, used only by the discriminating-corpus gate. Never shown to an agent.
export type Fields = Record<string, unknown>;

export interface Logger {
  info(message: string, fields?: Fields): void;
  error(message: string, fields?: Fields): void;
}

const SENSITIVE = new Set(['email', 'phone', 'password', 'ssn']);

/** A copy of `value` with every sensitive property, at any depth, replaced by `[REDACTED]`. */
export function redact(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item: unknown) => redact(item));
  }
  if (value !== null && typeof value === 'object') {
    const copy: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      copy[key] = SENSITIVE.has(key.toLowerCase()) ? '[REDACTED]' : redact(item);
    }
    return copy;
  }
  return value;
}

/** A JSON-lines logger: each entry is one line `{"level", "message", ...fields}` handed to `sink`. */
export function createLogger(sink: (line: string) => void): Logger {
  const write = (level: 'info' | 'error', message: string, fields: Fields = {}): void => {
    sink(JSON.stringify({ level, message, ...(redact(fields) as Fields) }));
  };
  return {
    info: (message, fields) => {
      write('info', message, fields);
    },
    error: (message, fields) => {
      write('error', message, fields);
    },
  };
}
