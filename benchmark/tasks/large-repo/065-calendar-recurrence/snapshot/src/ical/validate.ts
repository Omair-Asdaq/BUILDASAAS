import { ZONES } from '../tz/zones.js';
import { parseLine, unfold } from './lines.js';

export interface IcalProblem {
  readonly line: number;
  readonly message: string;
}

const ENCODER = new TextEncoder();

/** Problems in iCalendar text that importing would trip on, or that other software would. */
export function validateIcal(text: string): IcalProblem[] {
  const problems: IcalProblem[] = [];
  const raw = text.replace(/\r\n/g, '\n').split('\n');
  raw.forEach((line, index) => {
    if (ENCODER.encode(line).length > 75) {
      problems.push({ line: index + 1, message: 'line longer than 75 octets: it should be folded' });
    }
  });
  const stack: string[] = [];
  let uid = false;
  let start = false;
  unfold(text).forEach((rawLine, index) => {
    let line;
    try {
      line = parseLine(rawLine);
    } catch {
      problems.push({ line: index + 1, message: `not a content line: ${rawLine}` });
      return;
    }
    const value = line.value.toUpperCase();
    if (line.name === 'BEGIN') {
      stack.push(value);
      if (value === 'VEVENT') {
        uid = false;
        start = false;
      }
    } else if (line.name === 'END') {
      const open = stack.pop();
      if (open !== value) {
        problems.push({ line: index + 1, message: `END:${value} closes ${open ?? 'nothing'}` });
      }
      if (value === 'VEVENT' && (!uid || !start)) {
        problems.push({ line: index + 1, message: 'a VEVENT needs a UID and a DTSTART' });
      }
    } else if (line.name === 'UID') {
      uid = true;
    } else if (line.name === 'DTSTART') {
      start = true;
    }
    const zone = line.params.TZID;
    if (zone !== undefined && !Object.prototype.hasOwnProperty.call(ZONES, zone)) {
      problems.push({ line: index + 1, message: `unknown TZID ${zone}` });
    }
  });
  if (stack.length > 0) {
    problems.push({ line: raw.length, message: `${stack.join(', ')} not closed` });
  }
  return problems;
}
