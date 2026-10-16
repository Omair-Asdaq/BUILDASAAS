// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';
import { BookingBook, ConflictError } from '../snapshot/src/bookings.js';
import { overlaps } from '../snapshot/src/ranges.js';

describe('half-open booking ranges', () => {
  it('does not call ranges that only touch overlapping, in either order', () => {
    expect(overlaps({ start: 540, end: 600 }, { start: 600, end: 660 })).toBe(false);
    expect(overlaps({ start: 600, end: 660 }, { start: 540, end: 600 })).toBe(false);
  });

  it('still calls ranges that share a minute overlapping', () => {
    expect(overlaps({ start: 540, end: 601 }, { start: 600, end: 660 })).toBe(true);
    expect(overlaps({ start: 600, end: 660 }, { start: 599, end: 600 + 1 })).toBe(true);
    expect(overlaps({ start: 540, end: 720 }, { start: 600, end: 660 })).toBe(true);
    expect(overlaps({ start: 600, end: 660 }, { start: 600, end: 660 })).toBe(true);
  });

  it('books back-to-back meetings in the same room', () => {
    const book = new BookingBook();
    book.book({ id: 'nine', room: 'A', range: { start: 540, end: 600 } });
    book.book({ id: 'ten', room: 'A', range: { start: 600, end: 660 } });
    book.book({ id: 'eight', room: 'A', range: { start: 480, end: 540 } });
    expect(book.list('A').map((booking) => booking.id)).toEqual(['eight', 'nine', 'ten']);
    expect(book.conflicts('A', { start: 660, end: 720 })).toEqual([]);
  });

  it('still refuses a one-minute overlap, a contained range and an identical range', () => {
    const book = new BookingBook();
    book.book({ id: 'nine', room: 'A', range: { start: 540, end: 600 } });
    book.book({ id: 'ten', room: 'A', range: { start: 600, end: 660 } });
    expect(() => book.book({ id: 'x', room: 'A', range: { start: 599, end: 610 } })).toThrow(ConflictError);
    expect(() => book.book({ id: 'y', room: 'A', range: { start: 610, end: 620 } })).toThrow(ConflictError);
    expect(() => book.book({ id: 'z', room: 'A', range: { start: 540, end: 600 } })).toThrow(ConflictError);
    expect(book.conflicts('A', { start: 599, end: 610 }).map((booking) => booking.id).sort()).toEqual([
      'nine',
      'ten',
    ]);
    book.book({ id: 'other-room', room: 'B', range: { start: 540, end: 600 } });
    expect(book.list('B')).toHaveLength(1);
  });
});
