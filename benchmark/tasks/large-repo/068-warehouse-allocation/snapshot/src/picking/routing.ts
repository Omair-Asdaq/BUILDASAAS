import { parseLocationCode } from '../model/location.js';

/** Bays are 1.5 m apart along an aisle; aisles 3 m apart; the cross aisle sits before bay 1. */
const BAY = 1.5;
const AISLE = 3;

/**
 * Metres walked on an S-shaped route from the start of aisle 1: every aisle with a stop is walked end to
 * end (to its deepest stop if it is the last one), then back to the start.
 */
export function routeLength(locations: readonly string[], baysPerAisle = 40): number {
  const stops = locations.map((code) => parseLocationCode(code)).filter((code): code is NonNullable<typeof code> => code !== null);
  if (stops.length === 0) {
    return 0;
  }
  const aisles = [...new Set(stops.map((stop) => stop.aisle))].sort((a, b) => a - b);
  const last = aisles[aisles.length - 1] as number;
  let metres = (last - 1) * AISLE;
  aisles.forEach((aisle, index) => {
    const deepest = Math.max(...stops.filter((stop) => stop.aisle === aisle).map((stop) => stop.bay));
    const full = baysPerAisle * BAY;
    if (index === aisles.length - 1 && aisles.length % 2 === 1) {
      metres += 2 * deepest * BAY;
    } else {
      metres += full;
    }
  });
  metres += (last - 1) * AISLE;
  return Math.round(metres * 10) / 10;
}
