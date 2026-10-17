import type { Clock } from './clock.js';
import { dailyDigest } from './digest.js';
import { validateInput, type AuditInput, type AuditRecord, type Category } from './events.js';
import { toCsv, toJsonLines } from './export.js';
import { runQuery, type Page, type Query } from './query.js';
import { forgetSubject, type ForgetReport } from './redact.js';
import { RetentionPolicies, type RetentionPolicy } from './retention.js';
import { RecordStore } from './store.js';
import { sweep, type SweepReport } from './sweep.js';

export interface AuditLogOptions {
  readonly clock: Clock;
  /** Days per category, over the defaults. */
  readonly retention?: Partial<Record<Category, number | null>>;
}

/** The entry point: recording, querying, retention and exports. */
export class AuditLog {
  readonly store = new RecordStore();
  readonly policies: RetentionPolicies;
  private readonly clock: Clock;
  private readonly history: SweepReport[] = [];

  constructor(options: AuditLogOptions) {
    this.clock = options.clock;
    this.policies = new RetentionPolicies(options.retention);
  }

  record(input: AuditInput): AuditRecord {
    validateInput(input);
    return this.store.append(input, this.clock.now());
  }

  get(id: string): AuditRecord {
    return this.store.require(id);
  }

  query(query: Query = {}): Page {
    return runQuery(this.store.all(), query);
  }

  /** Changes how long a category is kept, and records who did. */
  setRetention(category: string, keepDays: number | null, by: string): RetentionPolicy {
    const policy = this.policies.set(category, keepDays);
    this.record({
      tenant: 'platform',
      actor: by,
      action: 'retention.changed',
      category: 'admin',
      subject: policy.category,
      details: { keepDays: policy.keepDays ?? 'forever' },
    });
    return policy;
  }

  /** Deletes every expired record, and keeps the report. */
  sweep(): SweepReport {
    const report = sweep(this.store, this.policies, this.clock.now());
    this.history.push(report);
    return report;
  }

  sweeps(): SweepReport[] {
    return [...this.history];
  }

  /** Forgets a person, and records who asked. */
  forget(subject: string, by: string): ForgetReport {
    const report = forgetSubject(this.store, subject);
    this.record({
      tenant: 'platform',
      actor: by,
      action: 'subject.forgotten',
      category: 'admin',
      subject,
      details: { records: report.redacted },
    });
    return report;
  }

  exportCsv(query: Query = {}): string {
    return toCsv(this.queryAll(query));
  }

  exportJsonLines(query: Query = {}): string {
    return toJsonLines(this.queryAll(query));
  }

  digest(day: string): string {
    return dailyDigest(this.store.all(), day);
  }

  /** Every matching record, past any page limit. */
  private queryAll(query: Query): AuditRecord[] {
    const records: AuditRecord[] = [];
    let after = query.after;
    for (;;) {
      const page = this.query({ ...query, after, limit: 500 });
      records.push(...page.records);
      if (page.next === null) {
        return records;
      }
      after = page.next;
    }
  }
}
