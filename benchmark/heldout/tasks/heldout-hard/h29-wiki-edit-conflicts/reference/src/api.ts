import { VersionConflict, WikiError } from './errors.js';
import { etagOf, versionFrom } from './etag.js';
import type { Page } from './pages.js';
import type { WikiService } from './service.js';
import type { RevisionLog } from './revisions.js';
import type { SearchIndex } from './search.js';

export type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE';

export interface WikiRequest {
  method: Method;
  /** The path and query: `/search?q=onboarding`. */
  path: string;
  /** Header names in lower case. */
  headers?: Record<string, string>;
  body?: unknown;
}

export interface WikiResponse {
  status: number;
  /** Header names in lower case. */
  headers: Record<string, string>;
  body: unknown;
}

type Fields = Record<string, unknown>;

const reply = (status: number, body: unknown, headers: Record<string, string> = {}): WikiResponse => ({
  status,
  headers,
  body,
});

/** A page, with its ETag. */
const withTag = (status: number, page: Page): WikiResponse => reply(status, page, { etag: etagOf(page.version) });

function fieldsOf(body: unknown): Fields {
  return typeof body === 'object' && body !== null && !Array.isArray(body) ? (body as Fields) : {};
}

function optionalText(fields: Fields, name: string): string | undefined {
  const value = fields[name];
  if (value !== undefined && typeof value !== 'string') {
    throw new WikiError('invalid_input', `${name} is text`);
  }
  return value;
}

function requiredText(fields: Fields, name: string): string {
  const value = optionalText(fields, name);
  if (value === undefined) {
    throw new WikiError('invalid_input', `${name} is required`);
  }
  return value;
}

function parentFrom(fields: Fields): string | null {
  const value = fields.parentId;
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== 'string') {
    throw new WikiError('invalid_input', 'parentId is a page id, or null');
  }
  return value;
}

/**
 * The HTTP API over the service. A write with `if-match` is made from that version, and refused with 412 and the
 * current page when it is stale (README, rule 1): never applied anyway, nor merged.
 */
export function createApi(service: WikiService, revisions: RevisionLog, search: SearchIndex) {
  return function handle(request: WikiRequest): WikiResponse {
    const headers = request.headers ?? {};
    const user = headers['x-user'] ?? 'anonymous';
    const expected = versionFrom(headers['if-match']);
    const fields = fieldsOf(request.body);
    const [path = '', query = ''] = request.path.split('?');
    const parts = path.split('/').filter((part) => part !== '');
    try {
      if (parts[0] === 'search' && parts.length === 1 && request.method === 'GET') {
        return reply(200, search.query(new URLSearchParams(query).get('q') ?? ''));
      }
      if (parts[0] !== 'pages') {
        return reply(404, { error: 'not_found', message: `no route ${path}` });
      }
      const id = parts[1];
      const action = parts[2];
      if (id === undefined) {
        if (request.method === 'POST') {
          const page = service.create(requiredText(fields, 'title'), optionalText(fields, 'body') ?? '', user, parentFrom(fields));
          return withTag(201, page);
        }
      } else if (action === undefined) {
        if (request.method === 'GET') {
          return withTag(200, service.view(id));
        }
        if (request.method === 'PATCH') {
          const changes = { title: optionalText(fields, 'title'), body: optionalText(fields, 'body') };
          return withTag(200, service.update(id, changes, user, expected));
        }
        if (request.method === 'DELETE') {
          service.remove(id, expected);
          return reply(204, null);
        }
      } else if (action === 'move' && request.method === 'POST') {
        return withTag(200, service.move(id, parentFrom(fields), user, expected));
      } else if (action === 'comments' && request.method === 'POST') {
        return reply(201, service.comment(id, user, requiredText(fields, 'text')));
      } else if (action === 'children' && request.method === 'GET') {
        return reply(200, service.children(id));
      } else if (action === 'revisions' && request.method === 'GET') {
        service.get(id);
        return reply(200, revisions.list(id));
      }
      return reply(405, { error: 'method_not_allowed', message: `${request.method} ${path}` });
    } catch (error) {
      if (error instanceof VersionConflict) {
        return reply(
          412,
          { error: error.code, message: error.message, current: error.current },
          { etag: etagOf(error.current.version) },
        );
      }
      if (error instanceof WikiError) {
        return reply(error.status, { error: error.code, message: error.message });
      }
      throw error;
    }
  };
}
