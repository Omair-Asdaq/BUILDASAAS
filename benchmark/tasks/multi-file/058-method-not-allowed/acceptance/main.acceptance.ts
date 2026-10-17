// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';

import { empty, json, request, text } from '../snapshot/src/http.js';
import { cors, logger, methodOverride, requestId } from '../snapshot/src/middleware.js';
import { Router } from '../snapshot/src/router.js';

interface Allowing {
  allowedMethods(path: string): string[];
}

const allowed = (router: Router, path: string): string[] => (router as unknown as Allowing).allowedMethods(path);

function app(lines: string[] = []): Router {
  const router = new Router();
  router.use(requestId());
  router.use(logger(lines));
  router.get('/users', () => json(200, [{ id: 1, name: 'Zoë' }]), 'users.list');
  router.post('/users', (req) => json(201, { created: req.body }));
  router.get('/users/:id(\\d+)', (req) => json(200, { id: Number(req.params.id) }), 'users.show');
  router.delete('/users/:id(\\d+)', () => empty(204));
  router.put('/users/me', () => json(200, { me: true }));
  router.patch('/users/:handle', (req) => json(200, { handle: req.params.handle }));
  router.all('/echo', (req) => text(200, `${req.method} echo`));
  return router;
}

describe('405 Method Not Allowed', () => {
  it('answers a method the path has no route for, naming the methods it allows', () => {
    const router = app();
    const response = router.handle(request('PATCH', '/users'));
    expect(response.status).toBe(405);
    expect(response.headers.allow).toBe('GET, HEAD, POST, OPTIONS');
    expect(response.headers['content-type']).toBe('application/json; charset=utf-8');
    expect(JSON.parse(response.body)).toEqual({ error: 'method_not_allowed', method: 'PATCH', allowed: ['GET', 'HEAD', 'POST', 'OPTIONS'] });
    expect(router.handle(request('POST', '/users/7')).headers.allow).toBe('GET, HEAD, PATCH, DELETE, OPTIONS');
    expect(router.handle(request('GET', '/nope')).status).toBe(404);
    expect(router.handle(request('DELETE', '/teams/1')).status).toBe(404);
  });

  it('allows the methods of every route matching the path', () => {
    const router = app();
    expect(allowed(router, '/users/me')).toEqual(['PUT', 'PATCH', 'OPTIONS']);
    expect(allowed(router, '/users/42')).toEqual(['GET', 'HEAD', 'PATCH', 'DELETE', 'OPTIONS']);
    expect(allowed(router, '/users/42/')).toEqual(['GET', 'HEAD', 'PATCH', 'DELETE', 'OPTIONS']);
    expect(allowed(router, '/echo')).toEqual(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']);
    expect(allowed(router, '/nope')).toEqual([]);
  });
});

describe('HEAD', () => {
  it('is served by the GET route, without a body', () => {
    const router = app();
    expect(router.handle(request('HEAD', '/users'))).toEqual({
      status: 200,
      headers: { 'content-type': 'application/json; charset=utf-8', 'x-request-id': 'req-1', 'content-length': '24' },
      body: '',
    });
    const get = router.handle(request('GET', '/users'));
    expect([get.headers['content-length'], get.body]).toEqual(['24', '[{"id":1,"name":"Zoë"}]']);
    router.get('/whoami', (req) => text(200, req.method));
    expect(router.handle(request('HEAD', '/whoami'))).toMatchObject({ status: 200, body: '', headers: { 'content-length': '4' } });
    expect(router.handle(request('HEAD', '/echo'))).toMatchObject({ status: 200, body: '', headers: { 'content-length': '9' } });
  });

  it('prefers a HEAD route, and never sends a body', () => {
    const router = app();
    router.route('HEAD', '/files/:name', () => empty(200, { 'X-Size': '1024' }));
    router.get('/files/:name', () => text(200, 'file body'));
    expect(router.handle(request('HEAD', '/files/a.txt'))).toMatchObject({
      status: 200,
      headers: { 'x-size': '1024', 'content-length': '0' },
      body: '',
    });
    router.post('/jobs', () => empty(202));
    const jobs = router.handle(request('HEAD', '/jobs'));
    expect([jobs.status, jobs.headers.allow, jobs.body]).toEqual([405, 'POST, OPTIONS', '']);
    expect(Number(jobs.headers['content-length'])).toBeGreaterThan(0);
    expect(router.handle(request('HEAD', '/nope'))).toMatchObject({ status: 404, body: '' });
  });
});

describe('OPTIONS', () => {
  it('is answered with the allowed methods unless a route answers it', () => {
    const router = app();
    expect(router.handle(request('OPTIONS', '/users/42'))).toEqual({
      status: 204,
      headers: { allow: 'GET, HEAD, PATCH, DELETE, OPTIONS', 'x-request-id': 'req-1', 'content-length': '0' },
      body: '',
    });
    router.route('OPTIONS', '/users', () => empty(204, { allow: 'everything' }));
    expect(router.handle(request('OPTIONS', '/users')).headers.allow).toBe('everything');
    expect(router.handle(request('OPTIONS', '/nope')).status).toBe(404);
  });

  it('leaves CORS preflights to cors()', () => {
    const router = new Router();
    router.use(cors({ origins: ['https://app.test'] }));
    router.get('/users', () => json(200, []));
    const preflight = router.handle(
      request('OPTIONS', '/users', { headers: { Origin: 'https://app.test', 'Access-Control-Request-Method': 'POST' } }),
    );
    expect([preflight.status, preflight.headers['access-control-allow-methods'], preflight.headers.allow]).toEqual([
      204,
      'GET, POST, PUT, PATCH, DELETE',
      undefined,
    ]);
    const plain = router.handle(request('OPTIONS', '/users', { headers: { Origin: 'https://app.test' } }));
    expect([plain.status, plain.headers.allow, plain.headers['access-control-allow-origin']]).toEqual([
      204,
      'GET, HEAD, OPTIONS',
      'https://app.test',
    ]);
  });
});

describe('middleware and mounts', () => {
  it('see the router own answers', () => {
    const lines: string[] = [];
    const router = app(lines);
    const responses = [
      router.handle(request('PATCH', '/users')),
      router.handle(request('OPTIONS', '/users/42')),
      router.handle(request('HEAD', '/users')),
    ];
    expect(responses.map((response) => [response.status, response.headers['x-request-id']])).toEqual([
      [405, 'req-1'],
      [204, 'req-2'],
      [200, 'req-3'],
    ]);
    expect(lines).toEqual(['PATCH /users -> 405', 'OPTIONS /users/42 -> 204', 'HEAD /users -> 200']);
    const overridden = new Router().use(methodOverride());
    overridden.get('/users', () => json(200, []));
    overridden.post('/users', () => json(201, {}));
    const response = overridden.handle(request('POST', '/users', { headers: { 'X-HTTP-Method-Override': 'DELETE' } }));
    expect([response.status, (JSON.parse(response.body) as { method: string }).method]).toEqual([405, 'DELETE']);
  });

  it('follow mounted routers', () => {
    const lines: string[] = [];
    const api = new Router();
    api.get('/users', () => json(200, []));
    api.post('/users', () => json(201, {}));
    const root = new Router();
    root.use(logger(lines));
    root.get('/health', () => text(200, 'ok'));
    root.mount('/api', api);
    expect(root.handle(request('DELETE', '/api/users'))).toMatchObject({ status: 405, headers: { allow: 'GET, HEAD, POST, OPTIONS' } });
    expect(root.handle(request('HEAD', '/api/users'))).toMatchObject({ status: 200, body: '', headers: { 'content-length': '2' } });
    expect(allowed(root, '/api/users')).toEqual(['GET', 'HEAD', 'POST', 'OPTIONS']);
    expect(allowed(root, '/health')).toEqual(['GET', 'HEAD', 'OPTIONS']);
    expect(allowed(root, '/api/nope')).toEqual([]);
    expect(lines).toEqual(['DELETE /api/users -> 405', 'HEAD /api/users -> 200']);
  });
});

describe('what already held still holds', () => {
  it('routes, answers and 404s as before', () => {
    const router = app();
    expect(router.handle(request('GET', '/users/42'))).toMatchObject({ status: 200, body: '{"id":42}' });
    expect(router.handle(request('POST', '/users', { body: 'kim' }))).toMatchObject({ status: 201, body: '{"created":"kim"}' });
    expect(router.handle(request('PUT', '/users/me'))).toMatchObject({ status: 200, body: '{"me":true}' });
    expect(router.handle(request('GET', '/echo')).body).toBe('GET echo');
    const missing = router.handle(request('GET', '/teams'));
    expect([missing.status, JSON.parse(missing.body)]).toEqual([404, { error: 'not_found', path: '/teams' }]);
  });
});
