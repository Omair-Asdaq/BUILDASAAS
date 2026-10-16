export type Fields = Record<string, unknown>;

export interface Logger {
  info(message: string, fields?: Fields): void;
  error(message: string, fields?: Fields): void;
}

/** A JSON-lines logger: each entry is one line `{"level", "message", ...fields}` handed to `sink`. */
export function createLogger(sink: (line: string) => void): Logger {
  const write = (level: 'info' | 'error', message: string, fields: Fields = {}): void => {
    sink(JSON.stringify({ level, message, ...fields }));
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
