// The known-good implementation, used only by the discriminating-corpus gate. Never shown to an agent.
function group(digits: string, separator: string): string {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, separator);
}

export function formatMoney(minor: number, currency: 'USD' | 'EUR' | 'JPY'): string {
  if (!Number.isInteger(minor)) {
    throw new RangeError('minor must be an integer');
  }
  const sign = minor < 0 ? '-' : '';
  const value = Math.abs(minor);
  if (currency === 'JPY') {
    return `${sign}¥${group(String(value), ',')}`;
  }
  const whole = group(String(Math.floor(value / 100)), currency === 'USD' ? ',' : '.');
  const cents = String(value % 100).padStart(2, '0');
  if (currency === 'USD') {
    return `${sign}$${whole}.${cents}`;
  }
  if (currency === 'EUR') {
    return `${sign}${whole},${cents} €`;
  }
  throw new RangeError('currency must be USD, EUR or JPY');
}
