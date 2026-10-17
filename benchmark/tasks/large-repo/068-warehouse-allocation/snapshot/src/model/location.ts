import { StockError } from '../errors.js';

export type LocationKind = 'pick-face' | 'reserve' | 'bulk' | 'staging' | 'dock' | 'quarantine';

export const PICKABLE: readonly LocationKind[] = ['pick-face', 'reserve', 'bulk'];

export interface Location {
  readonly code: string;
  readonly warehouse: string;
  readonly zone: string;
  readonly kind: LocationKind;
  /** Picked by the each, or by the whole case. */
  readonly pickUnit: 'each' | 'case';
  /** Most eaches it holds; 0 for no limit. */
  readonly capacity: number;
  /** Walk order through the warehouse. */
  readonly sequence: number;
  blocked: boolean;
}

export interface LocationInput {
  code: string;
  warehouse: string;
  kind: LocationKind;
  pickUnit?: 'each' | 'case';
  capacity?: number;
  sequence?: number;
}

export interface LocationCode {
  readonly zone: string;
  readonly aisle: number;
  readonly bay: number;
  readonly level: number;
}

/** `zone-aisle-bay-level`: `A-01-03-2`. Staging and dock locations may be named freely (`STAGE-1`). */
export function parseLocationCode(code: string): LocationCode | null {
  const match = /^([A-Z]{1,3})-(\d{2})-(\d{2})-(\d)$/.exec(code);
  return match === null ? null : { zone: match[1] as string, aisle: Number(match[2]), bay: Number(match[3]), level: Number(match[4]) };
}

/** A serpentine walk: aisles in order, bays up odd aisles and down even ones, levels bottom up. */
export function walkSequence(code: LocationCode): number {
  const bay = code.aisle % 2 === 1 ? code.bay : 100 - code.bay;
  return code.aisle * 1000 + bay * 10 + code.level;
}

export function checkLocation(input: LocationInput): Location {
  const parsed = parseLocationCode(input.code);
  if (parsed === null && !/^[A-Z][A-Z0-9-]{1,15}$/.test(input.code)) {
    throw new StockError('invalid_input', `'${input.code}' is not a location code`);
  }
  if (parsed === null && (input.kind === 'pick-face' || input.kind === 'reserve' || input.kind === 'bulk')) {
    throw new StockError('invalid_input', `${input.code}: storage locations are coded zone-aisle-bay-level`);
  }
  const capacity = input.capacity ?? 0;
  if (!Number.isInteger(capacity) || capacity < 0) {
    throw new StockError('invalid_input', `${input.code}: capacity must be a whole number`);
  }
  return {
    code: input.code,
    warehouse: input.warehouse,
    zone: parsed?.zone ?? input.code,
    kind: input.kind,
    pickUnit: input.pickUnit ?? 'each',
    capacity,
    sequence: input.sequence ?? (parsed === null ? 0 : walkSequence(parsed)),
    blocked: false,
  };
}

export function isPickable(location: Location): boolean {
  return PICKABLE.includes(location.kind) && !location.blocked;
}

export function compareWalk(a: Location, b: Location): number {
  return a.sequence - b.sequence || (a.code < b.code ? -1 : a.code > b.code ? 1 : 0);
}
