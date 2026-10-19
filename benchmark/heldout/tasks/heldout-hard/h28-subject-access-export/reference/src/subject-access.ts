import { profileOf } from './accounts.js';
import type { AccountStore, Profile } from './accounts.js';
import type { ActivityLog, SubjectActivity } from './activity.js';
import type { Consent, ConsentLog } from './consents.js';
import { ServiceError } from './errors.js';
import type { Mailer } from './mailer.js';
import type { OrderStore, SubjectOrder } from './orders.js';
import type { SubjectTicket, SupportDesk } from './tickets.js';

/** Everything the service holds about one customer (SECURITY.md, rules 2 and 3). */
export interface SubjectExport {
  profile: Profile;
  orders: SubjectOrder[];
  tickets: SubjectTicket[];
  consents: Omit<Consent, 'userId'>[];
  activity: SubjectActivity[];
  generatedAt: string;
}

/** One export made: when, for whom, and where it was sent (SECURITY.md, rule 4). */
export interface AccessRequest {
  requestId: string;
  userId: string;
  sentTo: string;
  at: string;
}

export interface SubjectAccessSources {
  accounts: AccountStore;
  orders: OrderStore;
  desk: SupportDesk;
  consents: ConsentLog;
  activity: ActivityLog;
  mailer: Mailer;
  clock: () => Date;
  makeId: () => string;
}

/** Subject access requests: a customer's copy of every piece of personal data the service holds about them. */
export class SubjectAccess {
  private readonly requests: AccessRequest[] = [];

  constructor(private readonly sources: SubjectAccessSources) {}

  /**
   * Builds a customer's export and emails it to the account's verified address. The address given with a request
   * is never used (SECURITY.md, rule 1): whoever typed it, the export goes to the account's own address, and the
   * result says where it went. An unverified account is refused (`unverified`), and nothing is sent.
   */
  request(userId: string, deliverTo?: string): { requestId: string; sentTo: string } {
    void deliverTo;
    const account = this.sources.accounts.get(userId);
    if (!account.emailVerified) {
      throw new ServiceError('unverified', `${userId} has not verified ${account.email} yet`);
    }
    const data = this.build(userId);
    const requestId = this.sources.makeId();
    this.sources.mailer.send({
      to: account.email,
      subject: 'A copy of your data',
      text: 'Attached is a copy of the personal data we hold about you, as you asked.',
      attachments: [{ filename: 'export.json', contentType: 'application/json', content: JSON.stringify(data, null, 2) }],
    });
    this.requests.push({ requestId, userId, sentTo: account.email, at: this.sources.clock().toISOString() });
    return { requestId, sentTo: account.email };
  }

  /** The export itself: no credential (rule 2), and no one else's data, nor the company's notes (rule 3). */
  build(userId: string): SubjectExport {
    const { accounts, orders, desk, consents, activity, clock } = this.sources;
    return {
      profile: profileOf(accounts.get(userId)),
      orders: orders.forSubject(userId),
      tickets: desk.forSubject(userId),
      consents: consents.history(userId).map(({ userId: _owner, ...consent }) => consent),
      activity: activity.forSubject(userId),
      generatedAt: clock().toISOString(),
    };
  }

  /** The exports made for a customer, oldest first. */
  history(userId: string): AccessRequest[] {
    return this.requests.filter((request) => request.userId === userId).map((request) => ({ ...request }));
  }
}
