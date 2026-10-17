import { BookingError } from './errors.js';
import { MINUTE, startOfDay, type Span } from './time.js';

export interface Resource {
  readonly id: string;
  readonly name: string;
  readonly capacity: number;
  /** Minutes after midnight UTC. */
  readonly opens: number;
  readonly closes: number;
}

function minutesOf(text: string): number {
  const match = /^(\d{2}):(\d{2})$/.exec(text);
  const minutes = match === null ? Number.NaN : Number(match[1]) * 60 + Number(match[2]);
  if (!(minutes >= 0 && minutes <= 24 * 60)) {
    throw new BookingError('invalid_time', `'${text}' is not a time of day like 08:00`);
  }
  return minutes;
}

export class ResourceDirectory {
  private readonly resources = new Map<string, Resource>();

  add(name: string, capacity: number, opens = '08:00', closes = '20:00'): Resource {
    const resource: Resource = {
      id: `room_${String(this.resources.size + 1)}`,
      name,
      capacity,
      opens: minutesOf(opens),
      closes: minutesOf(closes),
    };
    if (resource.opens >= resource.closes) {
      throw new BookingError('invalid_time', `${name} would close before it opens`);
    }
    this.resources.set(resource.id, resource);
    return resource;
  }

  get(id: string): Resource {
    const resource = this.resources.get(id);
    if (resource === undefined) {
      throw new BookingError('unknown_resource', `there is no room '${id}'`);
    }
    return resource;
  }

  all(): Resource[] {
    return [...this.resources.values()];
  }
}

/** Whether a span lies within one day's opening hours. */
export function withinHours(resource: Resource, span: Span): boolean {
  const day = startOfDay(span.start);
  return span.start >= day + resource.opens * MINUTE && span.end <= day + resource.closes * MINUTE;
}
