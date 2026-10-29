import { HandlerError } from '../errors.js';
import type { JsonValue } from '../json.js';
import type { Handler, StepContext } from '../registry/handlers.js';

/** A handler that records every call: what tests use to see what ran, with what, in what order. */
export interface RecordingHandler {
  readonly handler: Handler;
  readonly calls: { input: JsonValue; context: StepContext }[];
}

export function recording(respond: (input: JsonValue, context: StepContext) => JsonValue = () => null): RecordingHandler {
  const calls: { input: JsonValue; context: StepContext }[] = [];
  return {
    calls,
    handler: (input, context) => {
      calls.push({ input, context });
      return respond(input, context);
    },
  };
}

/** A handler that fails its first `failures` calls with `code`, then answers `output`. */
export function flaky(failures: number, output: JsonValue = null, code = 'unavailable'): RecordingHandler {
  let left = failures;
  return recording(() => {
    if (left > 0) {
      left -= 1;
      throw new HandlerError(code, `failing on purpose (${left} more to go)`);
    }
    return output;
  });
}

/** A handler that always fails with `code`. */
export function failing(code = 'unavailable', message = 'always fails'): RecordingHandler {
  return recording(() => {
    throw new HandlerError(code, message);
  });
}
