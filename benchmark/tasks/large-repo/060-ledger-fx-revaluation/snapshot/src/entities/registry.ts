import { LedgerError } from '../errors.js';
import { makeEntity } from './entity.js';
import type { Entity, EntityInput } from './entity.js';

export class EntityRegistry {
  private readonly entities = new Map<string, Entity>();

  add(input: EntityInput): Entity {
    if (this.entities.has(input.id)) {
      throw new LedgerError('duplicate_entity', `entity '${input.id}' already exists`);
    }
    const entity = makeEntity(input);
    this.entities.set(entity.id, entity);
    return entity;
  }

  get(id: string): Entity {
    const entity = this.entities.get(id);
    if (entity === undefined) {
      throw new LedgerError('unknown_entity', `unknown entity '${id}'`);
    }
    return entity;
  }

  has(id: string): boolean {
    return this.entities.has(id);
  }

  list(): Entity[] {
    return [...this.entities.values()].sort((a, b) => a.id.localeCompare(b.id));
  }
}
