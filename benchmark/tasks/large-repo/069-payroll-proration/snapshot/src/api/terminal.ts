import { PayError } from '../errors.js';
import type { Command } from './commands.js';

/** Splits a line into words; double quotes keep spaces in a word. */
export function words(line: string): string[] {
  const out: string[] = [];
  const pattern = /"([^"]*)"|(\S+)/g;
  for (let match = pattern.exec(line); match !== null; match = pattern.exec(line)) {
    out.push(match[1] ?? match[2] ?? '');
  }
  return out;
}

function flags(parts: readonly string[]): { positional: string[]; options: Record<string, string | true> } {
  const positional: string[] = [];
  const options: Record<string, string | true> = {};
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index] as string;
    if (part.startsWith('--')) {
      const name = part.slice(2);
      const next = parts[index + 1];
      if (next !== undefined && !next.startsWith('--')) {
        options[name] = next;
        index += 1;
      } else {
        options[name] = true;
      }
    } else {
      positional.push(part);
    }
  }
  return { positional, options };
}

function need(positional: readonly string[], count: number, usage: string): string[] {
  if (positional.length !== count) {
    throw new PayError('invalid_input', `usage: ${usage}`);
  }
  return [...positional];
}

const text = (value: string | true | undefined) => (typeof value === 'string' ? value : undefined);

/**
 * A command from a line like `hire E1 2026-01-05 --name "Ann Lee" --center OPS` or `salary E1 2026-01-05
 * 60,000.00`.
 */
export function parseLine(line: string): Command {
  const [verb, ...rest] = words(line);
  const { positional, options } = flags(rest);
  switch (verb) {
    case 'hire': {
      const [id, hiredOn] = need(positional, 2, 'hire <id> <date> [--name N] [--center C] [--iban I] [--vacation D]');
      const vacation = text(options.vacation);
      return { type: 'hire', id: id as string, hiredOn: hiredOn as string, name: text(options.name), costCenter: text(options.center), iban: text(options.iban), vacationDaysPerYear: vacation === undefined ? undefined : Number(vacation) };
    }
    case 'terminate': {
      const [id, date] = need(positional, 2, 'terminate <id> <date>');
      return { type: 'terminate', id: id as string, date: date as string };
    }
    case 'salary': {
      const [employee, effective, annual] = need(positional, 3, 'salary <employee> <effective> <annual>');
      return { type: 'salary', employee: employee as string, effective: effective as string, annual: annual as string };
    }
    case 'hourly': {
      const [employee, effective, rate] = need(positional, 3, 'hourly <employee> <effective> <rate> [--hours H]');
      const hours = text(options.hours);
      return { type: 'hourly', employee: employee as string, effective: effective as string, rate: rate as string, hoursPerWeek: hours === undefined ? undefined : Number(hours) };
    }
    case 'time': {
      const [employee, date, hours] = need(positional, 3, 'time <employee> <date> <hours> [--overtime]');
      return { type: 'time', employee: employee as string, date: date as string, hours: Number(hours), overtime: options.overtime === true };
    }
    case 'leave': {
      const [employee, from, to, kind] = need(positional, 4, 'leave <employee> <from> <to> <vacation|sick|unpaid>');
      if (kind !== 'vacation' && kind !== 'sick' && kind !== 'unpaid') {
        throw new PayError('invalid_input', `'${kind}' is not a kind of leave`);
      }
      return { type: 'leave', employee: employee as string, from: from as string, to: to as string, kind };
    }
    case 'bonus': {
      const [employee, period, amount] = need(positional, 3, 'bonus <employee> <period> <amount> [--label L]');
      return { type: 'bonus', employee: employee as string, period: period as string, amount: amount as string, label: text(options.label) };
    }
    case 'preview': {
      const [employee, period] = need(positional, 2, 'preview <employee> <period>');
      return { type: 'preview', employee: employee as string, period: period as string };
    }
    case 'run': {
      const [period] = need(positional, 1, 'run <period>');
      return { type: 'run', period: period as string };
    }
    case 'approve': {
      const [run] = need(positional, 1, 'approve <run> [--force]');
      return { type: 'approve', run: run as string, force: options.force === true };
    }
    case 'pay': {
      const [run] = need(positional, 1, 'pay <run>');
      return { type: 'pay', run: run as string };
    }
    case 'payslip': {
      const [run, employee] = need(positional, 2, 'payslip <run> <employee>');
      return { type: 'payslip', run: run as string, employee: employee as string };
    }
    case 'bank': {
      const [run] = need(positional, 1, 'bank <run> [--fixed]');
      return { type: 'bank', run: run as string, format: options.fixed === true ? 'fixed' : 'csv' };
    }
    case 'vacation': {
      const [employee, asOf] = need(positional, 2, 'vacation <employee> <date>');
      return { type: 'vacation', employee: employee as string, asOf: asOf as string };
    }
    default:
      throw new PayError('invalid_input', `unknown command '${verb ?? ''}'`);
  }
}

/** Commands from a script: one per line, blank lines and `#` comments skipped. */
export function parseScript(script: string): Command[] {
  return script
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#'))
    .map((line) => parseLine(line));
}
