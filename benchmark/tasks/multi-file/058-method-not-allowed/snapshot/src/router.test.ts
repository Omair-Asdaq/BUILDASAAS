import { describe, expect, it } from 'vitest';

import { describeRoutes } from './describe.js';
import { HttpError, RouterError } from './errors.js';
import { byteLength, empty, json, request, serialize, text } from './http.js';
import { cors, logger, methodOverride, requestId } from './middleware.js';
import { negotiate } from './negotiate.js';
import { compilePattern, matchPattern } from './path.js';
import { formatQuery, parseQuery } from './query.js';
import { Router } from './router.js';

function refusal(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (error instanceof RouterError) {
      return error.code;
    }
    throw error;
  }
  throw new Error('expected a RouterError');
}

function users(): Router {
  const router = new Router();
  router.get('/users', () => json(200, [{ id: 1 }]), 'users.list');
  router.post('/users', (req) => json(201, { name: req.body }));
  router.get('/users/:id(\\d+)', (req) => json(200, { id: Number(req.params.id) }), 'users.show');
  router.get('/users/:name', (req) => json(200, { name: req.params.name }));
  router.get('/files/*path', (req) => text(200, req.params.path), 'files');
  return router;
}

describe('patterns', () => {
  it('match static segments, params, param patterns and the rest of the path', () => {
    const pattern = compilePattern('/users/:id(\\d+)/files/*path');
    expect(matchPattern(pattern, '/users/42/files/a/b%20c.txt')).toEqual({ id: '42', path: 'a/b c.txt' });
    expect(matchPattern(pattern, '/users/me/files/x')).toBeNull();
    expect(matchPattern(compilePattern('/users'), '/users/')).toEqual({});
    expect(matchPattern(compilePattern('/'), '/')).toEqual({});
    expect(matchPattern(compilePattern('/a.b'), '/axb')).toBeNull();
  });

  it('refuse what they cannot route', () => {
    for (const bad of ['users', '/users/', '/a b', '/files/*path/more', '/x/:id/:id', '/x/:id([)']) {
      expect(refusal(() => compilePattern(bad))).toBe('invalid_route');
    }
  });
});

describe('requests', () => {
  it('split the URL, parse the query and lower header names', () => {
    expect(parseQuery('a=1&b=2&b=3&c&q=hello+world%21')).toEqual({ a: '1', b: ['2', '3'], c: '', q: 'hello world!' });
    expect(formatQuery({ q: 'a b', tag: ['x', 'y'], page: 2 })).toBe('page=2&q=a%20b&tag=x&tag=y');
    const req = request('get', '/search?q=a+b&page=2', { headers: { 'X-Trace': '1' } });
    expect([req.method, req.path, req.query, req.headers]).toEqual(['GET', '/search', { q: 'a b', page: '2' }, { 'x-trace': '1' }]);
  });
});

describe('routing', () => {
  it('answers with the first route that matches, and 404 when none does', () => {
    const router = users();
    expect(router.handle(request('GET', '/users/42'))).toMatchObject({ status: 200, body: '{"id":42}' });
    expect(router.handle(request('GET', '/users/kim'))).toMatchObject({ status: 200, body: '{"name":"kim"}' });
    expect(router.handle(request('POST', '/users', { body: 'ana' }))).toMatchObject({ status: 201, body: '{"name":"ana"}' });
    expect(router.handle(request('GET', '/files/docs/a.md')).body).toBe('docs/a.md');
    const missing = router.handle(request('DELETE', '/teams/1'));
    expect([missing.status, JSON.parse(missing.body)]).toEqual([404, { error: 'not_found', path: '/teams/1' }]);
    expect(router.handle(request('GET', '/users/%zz')).status).toBe(400);
  });

  it('refuses repeated routes, and builds URLs for named ones', () => {
    const router = users();
    expect(refusal(() => router.get('/users', () => empty()))).toBe('duplicate_route');
    expect(refusal(() => router.post('/other', () => empty(), 'users.list'))).toBe('duplicate_route');
    expect(refusal(() => router.route('TRACE', '/x', () => empty()))).toBe('invalid_route');
    expect(router.urlFor('users.show', { id: 42 }, { tab: 'posts' })).toBe('/users/42?tab=posts');
    expect(router.urlFor('files', { path: 'docs/a b.md' })).toBe('/files/docs/a%20b.md');
    expect(refusal(() => router.urlFor('users.show', { id: 'kim' }))).toBe('invalid_params');
    expect(refusal(() => router.urlFor('users.show', {}))).toBe('invalid_params');
    expect(refusal(() => router.urlFor('nope'))).toBe('unknown_route');
  });

  it('turns what handlers throw into responses', () => {
    const seen: string[] = [];
    const router = new Router({ onError: (error) => seen.push(String(error)) });
    router.get('/missing', () => {
      throw new HttpError(404, 'no such user');
    });
    router.get('/down', () => {
      throw new HttpError(503, 'database down');
    });
    router.get('/broken', () => {
      throw new Error('boom');
    });
    expect(router.handle(request('GET', '/missing'))).toMatchObject({ status: 404, body: '{"error":"no such user"}' });
    expect(router.handle(request('GET', '/down'))).toMatchObject({ status: 503, body: '{"error":"Service Unavailable"}' });
    expect(router.handle(request('GET', '/broken'))).toMatchObject({ status: 500, body: '{"error":"internal_error"}' });
    expect(seen).toEqual(['Error: boom']);
  });

  it('hands paths under a mount to the mounted router', () => {
    const lines: string[] = [];
    const api = users().use(logger(lines));
    const root = new Router();
    root.get('/health', () => text(200, 'ok'));
    root.mount('/api', api);
    expect(root.handle(request('GET', '/api/users/42'))).toMatchObject({ status: 200, body: '{"id":42}' });
    expect(root.handle(request('GET', '/api/teams'))).toMatchObject({ status: 404, body: '{"error":"not_found","path":"/teams"}' });
    expect(root.handle(request('GET', '/health')).body).toBe('ok');
    expect(lines).toEqual(['GET /users/42 -> 200', 'GET /teams -> 404']);
    expect(refusal(() => root.mount('/:id', api))).toBe('invalid_route');
  });
});

describe('middleware', () => {
  it('wraps routing in the order added, 404s included', () => {
    const lines: string[] = [];
    const router = users()
      .use(requestId())
      .use(logger(lines))
      .use((req, next) => {
        lines.push(`inner ${req.headers['x-request-id']}`);
        return next(req);
      });
    const first = router.handle(request('GET', '/users/42'));
    const second = router.handle(request('GET', '/teams', { headers: { 'X-Request-Id': 'abc' } }));
    expect([first.headers['x-request-id'], second.headers['x-request-id']]).toEqual(['req-1', 'abc']);
    expect(lines).toEqual(['inner req-1', 'GET /users/42 -> 200', 'inner abc', 'GET /teams -> 404']);
  });

  it('lets listed origins call us, and answers their preflights', () => {
    const router = users().use(cors({ origins: ['https://app.test'], maxAgeSeconds: 60 }));
    const ok = router.handle(request('GET', '/users', { headers: { Origin: 'https://app.test' } }));
    expect(ok.headers).toMatchObject({ 'access-control-allow-origin': 'https://app.test', vary: 'origin' });
    const other = router.handle(request('GET', '/users', { headers: { Origin: 'https://evil.test' } }));
    expect(other.headers['access-control-allow-origin']).toBeUndefined();
    const preflight = router.handle(
      request('OPTIONS', '/users', {
        headers: { Origin: 'https://app.test', 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type' },
      }),
    );
    expect(preflight).toEqual({
      status: 204,
      headers: {
        'access-control-allow-origin': 'https://app.test',
        vary: 'origin',
        'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE',
        'access-control-allow-headers': 'content-type',
        'access-control-max-age': '60',
        'content-length': '0',
      },
      body: '',
    });
  });

  it('routes a POST with a method override as that method', () => {
    const router = new Router().use(methodOverride());
    router.delete('/users/:id', (req) => text(200, `deleted ${req.params.id}`));
    expect(router.handle(request('POST', '/users/7', { headers: { 'X-HTTP-Method-Override': 'delete' } })).body).toBe('deleted 7');
    expect(router.handle(request('POST', '/other', { headers: { 'X-HTTP-Method-Override': 'TRACE' } })).status).toBe(404);
  });
});

describe('content', () => {
  it('is negotiated from Accept', () => {
    const req = (accept?: string) => request('GET', '/', accept === undefined ? {} : { headers: { Accept: accept } });
    expect(negotiate(req('text/html;q=0.5, application/json'), ['text/html', 'application/json'])).toBe('application/json');
    expect(negotiate(req('text/*;q=0.8, */*;q=0.1'), ['application/json', 'text/csv'])).toBe('text/csv');
    expect(negotiate(req('application/json;q=0, */*'), ['application/json'])).toBeNull();
    expect(negotiate(req(), ['text/csv', 'application/json'])).toBe('text/csv');
    expect(negotiate(req('image/png'), ['application/json'])).toBeNull();
  });

  it('is sent with its length in bytes, and the routes can be listed', () => {
    expect(byteLength('Zoë')).toBe(4);
    expect(serialize(users().handle(request('GET', '/users')))).toBe(
      'HTTP/1.1 200 OK\r\ncontent-length: 10\r\ncontent-type: application/json; charset=utf-8\r\n\r\n[{"id":1}]',
    );
    expect(describeRoutes(users().routes()).split('\n')).toEqual([
      'GET     /users           users.list',
      'POST    /users',
      'GET     /users/:id(\\d+)  users.show',
      'GET     /users/:name',
      'GET     /files/*path     files',
    ]);
  });
});
