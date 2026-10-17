import type { Clock } from './clock.js';
import { dailyDigest } from './digest.js';
import { validateInput, type AuditInput, type AuditRecord, type Category } from './events.js';
import { toCsv, toJsonLines } from './export.js';
import { HoldRegistry, type Hold, type HoldInput } from './holds.js';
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

/** The entry point: recording, querying, retention, legal holds and exports. */
export class AuditLog {
  readonly store = new RecordStore();
  readonly policies: RetentionPolicies;
  private readonly clock: Clock;
  private readonly history: SweepReport[] = [];
  private readonly legalHolds = new HoldRegistry();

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
    return runQuery(this.store.all(), query, (record) => this.isHeld(record));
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

  /** Places a legal hold, and records who did. */
  placeHold(input: HoldInput): Hold {
    const entry: AuditInput = {
      tenant: input.tenant ?? 'platform',
      actor: input.by,
      action: 'hold.placed',
      category: 'admin',
      subject: input.id,
      details: { reason: input.reason },
    };
    validateInput(entry);
    const hold = this.legalHolds.place(input, this.clock.now());
    this.record(entry);
    return hold;
  }

  /** Releases a legal hold, and records who did. */
  releaseHold(id: string, by: string): Hold {
    const hold = this.legalHolds.release(id, by, this.clock.now());
    this.record({
      tenant: hold.criteria.tenant ?? 'platform',
      actor: by,
      action: 'hold.released',
      category: 'admin',
      subject: hold.id,
    });
    return hold;
  }

  holds(): Hold[] {
    return this.legalHolds.list();
  }

  /** The ids of the active holds that match a record, sorted. */
  holdsOf(recordId: string): string[] {
    return this.legalHolds.matching(this.store.require(recordId));
  }

  /** Deletes every expired record no active hold matches, and keeps the report. */
  sweep(): SweepReport {
    const report = sweep(this.store, this.policies, this.clock.now(), (record) => this.legalHolds.matching(record));
    this.history.push(report);
    return report;
  }

  sweeps(): SweepReport[] {
    return [...this.history];
  }

  /** Forgets a person, except in held records, and records who asked. */
  forget(subject: string, by: string): ForgetReport {
    const report = forgetSubject(this.store, subject, (record) => this.isHeld(record));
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

  private isHeld(record: AuditRecord): boolean {
    return this.legalHolds.matching(record).length > 0;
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
