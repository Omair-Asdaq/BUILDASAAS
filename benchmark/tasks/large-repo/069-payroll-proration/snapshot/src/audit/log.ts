import type { Command, CommandResult } from '../api/commands.js';
import { execute } from '../api/commands.js';
import type { Payroll } from '../payroll.js';

export interface AuditEntry {
  readonly sequence: number;
  readonly at: string;
  readonly actor: string;
  readonly command: Command;
  readonly ok: boolean;
  readonly error: string | null;
}

/** Commands run through the log are recorded with who ran them, when, and whether they worked. */
export class AuditLog {
  private readonly entries: AuditEntry[] = [];

  constructor(
    private readonly payroll: Payroll,
    private readonly clock: () => string = () => new Date().toISOString(),
  ) {}

  run(actor: string, command: Command): CommandResult {
    const result = execute(this.payroll, command);
    this.entries.push({ sequence: this.entries.length + 1, at: this.clock(), actor, command, ok: result.ok, error: result.ok ? null : `${result.code}: ${result.message}` });
    return result;
  }

  all(): readonly AuditEntry[] {
    return this.entries;
  }

  /** Entries touching an employee: commands naming them by `id` or `employee`. */
  forEmployee(id: string): AuditEntry[] {
    return this.entries.filter((entry) => {
      const command = entry.command as { id?: string; employee?: string };
      return command.employee === id || (command.id === id && (entry.command.type === 'hire' || entry.command.type === 'terminate'));
    });
  }

  /** Who approved or paid each run. */
  signOffs(): { run: string; action: 'approve' | 'pay'; actor: string; at: string }[] {
    return this.entries
      .filter((entry) => entry.ok && (entry.command.type === 'approve' || entry.command.type === 'pay'))
      .map((entry) => ({ run: (entry.command as { run: string }).run, action: entry.command.type as 'approve' | 'pay', actor: entry.actor, at: entry.at }));
  }
}
