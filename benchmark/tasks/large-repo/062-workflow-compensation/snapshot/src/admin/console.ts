import { WorkflowError, messageOf } from '../errors.js';
import type { JsonValue } from '../json.js';
import { findInstances } from '../query/queries.js';
import type { InstanceStatus } from '../runtime/instance.js';
import type { WorkflowService } from '../service.js';

/**
 * An operator's console: one command per line, answered with text.
 *
 *   start <workflow> [json input]     signal <id> <signal> [json payload]
 *   cancel <id>                       show <id>
 *   list [status]                     run
 */
export async function command(service: WorkflowService, line: string): Promise<string> {
  const trimmed = line.trim();
  const [verb = '', ...rest] = trimmed.split(/\s+/);
  const restText = trimmed.slice(verb.length).trim();
  const json = (text: string): JsonValue => {
    if (text === '') {
      return null;
    }
    try {
      return JSON.parse(text) as JsonValue;
    } catch {
      throw new WorkflowError('invalid_input', `'${text}' is not JSON`);
    }
  };
  try {
    switch (verb.toLowerCase()) {
      case 'start': {
        const [name = ''] = rest;
        const instance = service.start(name, json(restText.slice(name.length).trim()));
        return `started ${instance.id}`;
      }
      case 'signal': {
        const [id = '', signal = ''] = rest;
        const payloadText = restText.slice(id.length).trim().slice(signal.length).trim();
        service.signal(id, signal, json(payloadText));
        return service.describe(id);
      }
      case 'cancel': {
        const [id = ''] = rest;
        service.cancel(id);
        return service.describe(id);
      }
      case 'show': {
        const [id = ''] = rest;
        const lines = [service.describe(id)];
        for (const event of service.history(id)) {
          lines.push(`  ${String(event.seq).padStart(3)} ${event.type}${typeof event.detail.step === 'string' ? ` ${event.detail.step}` : ''}`);
        }
        return lines.join('\n');
      }
      case 'list': {
        const [status] = rest;
        const found = findInstances(service.store, status === undefined ? {} : { status: status as InstanceStatus });
        return found.length === 0 ? '(no instances)' : found.map((instance) => service.describe(instance.id)).join('\n');
      }
      case 'run': {
        const units = await service.run();
        return `ran ${units} unit(s) of work`;
      }
      case '':
        return '';
      default:
        return `unknown command '${verb}'; try start, signal, cancel, show, list or run`;
    }
  } catch (error) {
    return `error: ${messageOf(error)}`;
  }
}
