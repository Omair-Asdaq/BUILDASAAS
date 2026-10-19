import { createHash, randomBytes } from 'node:crypto';

export interface User {
  id: string;
  username: string;
  salt: string;
  passwordHash: string;
}

function hash(password: string, salt: string): string {
  return createHash('sha256').update(`${salt}:${password}`).digest('hex');
}

export class UserStore {
  private readonly byName = new Map<string, User>();

  add(id: string, username: string, password: string): User {
    const salt = randomBytes(8).toString('hex');
    const user = { id, username, salt, passwordHash: hash(password, salt) };
    this.byName.set(username, user);
    return user;
  }

  check(username: string, password: string): User | null {
    const user = this.byName.get(username);
    return user !== undefined && user.passwordHash === hash(password, user.salt) ? user : null;
  }
}
