import { exportAccount } from './account-export.js';
import { AccountStore } from './accounts.js';
import { ActivityLog } from './activity.js';
import { ConsentLog } from './consents.js';
import type { Mailer } from './mailer.js';
import { OrderStore } from './orders.js';
import { Receipts } from './receipts.js';
import { SupportDesk } from './tickets.js';

export interface AppOptions {
  clock?: () => Date;
  mailer: Mailer;
  /** Makes the ids of requests; random in production. */
  makeId?: () => string;
}

/** The account service, wired together on one clock and one mailer. */
export function createApp(options: AppOptions) {
  const clock = options.clock ?? (() => new Date());
  const accounts = new AccountStore(clock);
  const orders = new OrderStore(clock);
  const desk = new SupportDesk(clock);
  const consents = new ConsentLog(clock);
  const activity = new ActivityLog(clock);
  return {
    accounts,
    orders,
    desk,
    consents,
    activity,
    receipts: new Receipts(accounts, orders, options.mailer),
    mailer: options.mailer,
    exportAccount: (userId: string): string => exportAccount(userId, { accounts, orders }),
  };
}

export type App = ReturnType<typeof createApp>;
