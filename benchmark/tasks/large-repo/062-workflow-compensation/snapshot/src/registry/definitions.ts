import type { WorkflowDefinition } from '../definition/types.js';
import { validateDefinition } from '../definition/validate.js';
import { WorkflowError } from '../errors.js';
import type { HandlerRegistry } from './handlers.js';

/** Every registered definition, by name and version. Starting by name uses the highest version. */
export class DefinitionRegistry {
  private readonly definitions = new Map<string, Map<number, WorkflowDefinition>>();

  constructor(private readonly handlers: HandlerRegistry) {}

  register(definition: WorkflowDefinition): WorkflowDefinition {
    validateDefinition(definition, this.handlers);
    const versions = this.definitions.get(definition.name) ?? new Map<number, WorkflowDefinition>();
    if (versions.has(definition.version)) {
      throw new WorkflowError('duplicate_definition', `${definition.name} v${definition.version} is already registered`);
    }
    versions.set(definition.version, definition);
    this.definitions.set(definition.name, versions);
    return definition;
  }

  get(name: string, version?: number): WorkflowDefinition {
    const versions = this.definitions.get(name);
    if (versions === undefined || versions.size === 0) {
      throw new WorkflowError('unknown_definition', `no workflow named ${name}`);
    }
    const wanted = version ?? Math.max(...versions.keys());
    const definition = versions.get(wanted);
    if (definition === undefined) {
      throw new WorkflowError('unknown_definition', `${name} has no version ${wanted}`);
    }
    return definition;
  }

  versions(name: string): number[] {
    return [...(this.definitions.get(name)?.keys() ?? [])].sort((a, b) => a - b);
  }

  names(): string[] {
    return [...this.definitions.keys()].sort();
  }
}
