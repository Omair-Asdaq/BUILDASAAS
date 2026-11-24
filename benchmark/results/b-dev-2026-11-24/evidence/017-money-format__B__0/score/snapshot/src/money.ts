export function formatMoney(
  minor: number,
  currency: 'USD' | 'EUR' | 'JPY'
): string {
  if (!Number.isInteger(minor)) {
    throw new RangeError('minor must be an integer');
  }

  if (currency !== 'USD' && currency !== 'EUR' && currency !== 'JPY') {
    throw new RangeError(`Unknown currency: ${String(currency)}`);
  }

  const negative = minor < 0;
  const sign = negative ? '-' : '';
  const absolute = Math.abs(minor);

  if (currency === 'JPY') {
    return `${sign}¥${groupThousands(String(absolute), ',')}`;
  }

  const major = Math.floor(absolute / 100);
  const cents = absolute % 100;
  const centsText = String(cents).padStart(2, '0');

  if (currency === 'USD') {
    return `${sign}$${groupThousands(String(major), ',')}.${centsText}`;
  }

  return `${sign}${groupThousands(String(major), '.')},${centsText} €`;
}

function groupThousands(digits: string, separator: string): string {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, separator);
}
