import { ServiceError } from './errors.js';
import { checkPassword, hashPassword } from './passwords.js';

/** An account as stored. `passwordHash` and `mfaSecret` are credentials (SECURITY.md, rule 2). */
export interface Account {
  id: string;
  email: string;
  emailVerified: boolean;
  name: string;
  passwordHash: string;
  /** The two-factor (TOTP) secret, once two-factor sign-in is on. */
  mfaSecret: string | null;
  marketingOptIn: boolean;
  createdAt: string;
}

/** An account without its credentials: all that is ever shown or sent of it (SECURITY.md, rule 2). */
export interface Profile {
  id: string;
  email: string;
  emailVerified: boolean;
  name: string;
  mfaEnabled: boolean;
  marketingOptIn: boolean;
  createdAt: string;
}

export function profileOf(account: Account): Profile {
  return {
    id: account.id,
    email: account.email,
    emailVerified: account.emailVerified,
    name: account.name,
    mfaEnabled: account.mfaSecret !== null,
    marketingOptIn: account.marketingOptIn,
    createdAt: account.createdAt,
  };
}

const USER_ID = /^u_[a-z0-9]{2,20}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const TOTP_SECRET = /^[A-Z2-7]{16,64}$/;
const PASSWORD_MIN = 10;

function checkNewPassword(password: string): string {
  if (password.length < PASSWORD_MIN) {
    throw new ServiceError('invalid_input', `a password has at least ${String(PASSWORD_MIN)} characters`);
  }
  return password;
}

/** Customer accounts, as stored. Only this store and the sign-in path read credentials. */
export class AccountStore {
  private readonly accounts = new Map<string, Account>();

  constructor(private readonly clock: () => Date) {}

  create(id: string, email: string, name: string, password: string): Profile {
    if (!USER_ID.test(id)) {
      throw new ServiceError('invalid_input', `not a user id: ${id}`);
    }
    const address = email.trim().toLowerCase();
    if (!EMAIL.test(address)) {
      throw new ServiceError('invalid_input', `not an email address: ${email}`);
    }
    const label = name.trim();
    if (label === '') {
      throw new ServiceError('invalid_input', 'a name is required');
    }
    const passwordHash = hashPassword(checkNewPassword(password));
    if (this.accounts.has(id) || [...this.accounts.values()].some((account) => account.email === address)) {
      throw new ServiceError('duplicate', `${id} or ${address} already has an account`);
    }
    const account: Account = {
      id,
      email: address,
      emailVerified: false,
      name: label,
      passwordHash,
      mfaSecret: null,
      marketingOptIn: false,
      createdAt: this.clock().toISOString(),
    };
    this.accounts.set(id, account);
    return profileOf(account);
  }

  /** The account as stored, credentials included: for the service's own use, never to be shown or sent. */
  get(id: string): Account {
    return { ...this.require(id) };
  }

  verifyEmail(id: string): Profile {
    const account = this.require(id);
    account.emailVerified = true;
    return profileOf(account);
  }

  enableMfa(id: string, secret: string): Profile {
    if (!TOTP_SECRET.test(secret)) {
      throw new ServiceError('invalid_input', 'a two-factor secret is 16 to 64 base32 characters');
    }
    const account = this.require(id);
    account.mfaSecret = secret;
    return profileOf(account);
  }

  setMarketing(id: string, optIn: boolean): Profile {
    const account = this.require(id);
    account.marketingOptIn = optIn;
    return profileOf(account);
  }

  changePassword(id: string, current: string, next: string): Profile {
    const account = this.require(id);
    if (!checkPassword(current, account.passwordHash)) {
      throw new ServiceError('forbidden', 'the current password is not right');
    }
    account.passwordHash = hashPassword(checkNewPassword(next));
    return profileOf(account);
  }

  private require(id: string): Account {
    const account = this.accounts.get(id);
    if (account === undefined) {
      throw new ServiceError('not_found', `no account ${id}`);
    }
    return account;
  }
}
