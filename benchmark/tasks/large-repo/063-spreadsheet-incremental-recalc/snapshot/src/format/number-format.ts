import { fromSerial } from '../functions/dates.js';
import { displayValue, isError } from '../values.js';
import type { CellValue } from '../values.js';

function group(integer: string): string {
  return integer.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

function pad(value: number, width: number): string {
  return String(value).padStart(width, '0');
}

/**
 * A value shown through a number format: `General`, `0`, `0.00`, `#,##0`, `#,##0.00`, `0%`, `0.0%`, or a
 * date as `yyyy-mm-dd` or `dd/mm/yyyy`. Text, booleans and errors show as they are.
 */
export function formatValue(value: CellValue, pattern = 'General'): string {
  if (typeof value !== 'number' || isError(value) || pattern === 'General') {
    return displayValue(value);
  }
  if (pattern === 'yyyy-mm-dd' || pattern === 'dd/mm/yyyy') {
    const date = fromSerial(value);
    const [y, m, d] = [date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate()];
    return pattern === 'yyyy-mm-dd' ? `${y}-${pad(m, 2)}-${pad(d, 2)}` : `${pad(d, 2)}/${pad(m, 2)}/${y}`;
  }
  const percent = pattern.endsWith('%');
  const body = percent ? pattern.slice(0, -1) : pattern;
  const decimals = body.includes('.') ? body.length - body.indexOf('.') - 1 : 0;
  const scaled = percent ? value * 100 : value;
  const fixed = Math.abs(scaled).toFixed(decimals);
  const [integer = '0', fraction] = fixed.split('.');
  const shown = body.includes(',') ? group(integer) : integer;
  const sign = scaled < 0 && Number(fixed) !== 0 ? '-' : '';
  return `${sign}${shown}${fraction === undefined ? '' : `.${fraction}`}${percent ? '%' : ''}`;
}
