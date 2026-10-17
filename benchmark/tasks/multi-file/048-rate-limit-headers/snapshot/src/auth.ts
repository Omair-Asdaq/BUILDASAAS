import { errorResponse, header, type Request, type Response } from './http.js';
import type { ApiKeyStore } from './keys.js';

const BEARER = /^Bearer\s+(\S+)$/i;

/** The key in `Authorization: Bearer <key>`, or `null`. */
export function bearerToken(request: Request): string | null {
  const value = header(request, 'authorization');
  if (value === undefined) {
    return null;
  }
  const match = BEARER.exec(value.trim());
  return match?.[1] ?? null;
}

function unauthorized(error: string): Response {
  return errorResponse(401, error, { 'www-authenticate': 'Bearer' });
}

/** The account the request is from, or the `401` that refuses it. */
export function authenticate(request: Request, keys: ApiKeyStore): { accountId: string } | { refused: Response } {
  const token = bearerToken(request);
  if (token === null) {
    return { refused: unauthorized('missing_key') };
  }
  const accountId = keys.resolve(token);
  if (accountId === null) {
    return { refused: unauthorized('invalid_key') };
  }
  return { accountId };
}
