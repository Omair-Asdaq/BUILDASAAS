import { describe, expect, it } from 'vitest';

import { BookingBook, ConflictError } from './bookings.js';

describe('BookingBook', () => {
  it('books separate meetings in one room', () => {
    const book = new BookingBook();
    book.book({ id: 'a', room: 'A', range: { start: 540, end: 600 } });
    book.book({ id: 'b', room: 'A', range: { start: 660, end: 720 } });
    expect(book.list('A').map((booking) => booking.id)).toEqual(['a', 'b']);
  });

  it('refuses a meeting that overlaps another', () => {
    const book = new BookingBook();
    book.book({ id: 'a', room: 'A', range: { start: 540, end: 600 } });
    expect(() => book.book({ id: 'b', room: 'A', range: { start: 570, end: 630 } })).toThrow(ConflictError);
  });

  it('refuses a range that ends before it starts', () => {
    expect(() => new BookingBook().book({ id: 'a', room: 'A', range: { start: 600, end: 540 } })).toThrow(
      RangeError,
    );
  });
});
