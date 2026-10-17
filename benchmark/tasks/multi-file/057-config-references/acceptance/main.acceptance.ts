// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';

import { Config, type LoadOptions } from '../snapshot/src/config.js';
import { describeChanges, diffConfigs } from '../snapshot/src/diff.js';
import { ConfigError } from '../snapshot/src/errors.js';
import type { Setting } from '../snapshot/src/schema.js';

const SCHEMA: Setting[] = [
  { key: 'paths.root', type: 'string', default: '${env:HOME:-/srv}/app' },
  { key: 'paths.data', type: 'string', default: '${paths.root}/data' },
  { key: 'paths.logs', type: 'string' },
  { key: 'paths.cache', type: 'string' },
  { key: 'server.host', type: 'string', default: 'localhost' },
  { key: 'server.port', type: 'int', default: '8080' },
  { key: 'server.admin_port', type: 'int', default: '1${server.port}' },
  { key: 'server.public_url', type: 'url', default: 'http://${server.host}:${server.port}' },
  { key: 'database.user', type: 'string' },
  { key: 'database.password', type: 'string', secret: true },
  { key: 'database.url', type: 'string' },
  { key: 'database.pool_url', type: 'string' },
];

const LOOPS: Setting[] = ['loop.a', 'loop.b', 'loop.c', 'loop.d'].map((key) => ({ key, type: 'string' }));

interface Referencing {
  text(key: string): string | undefined;
  references(key: string): string[];
}

const text = (config: Config, key: string): string | undefined => (config as unknown as Referencing).text(key);
const references = (config: Config, key: string): string[] => (config as unknown as Referencing).references(key);
const load = (options: Omit<LoadOptions, 'schema'> = {}): Config => Config.load({ schema: SCHEMA, ...options });
const line = (key: string, rest: string): string => `${key.padEnd(17)} = ${rest}`;

function refused(run: () => unknown): ConfigError {
  try {
    run();
  } catch (error) {
    if (error instanceof ConfigError) {
      return error;
    }
    throw error;
  }
  throw new Error('expected a ConfigError');
}

describe('references', () => {
  it('are replaced from any layer, before types are checked', () => {
    const config = load({
      files: [{ name: 'app.conf', text: '[paths]\nlogs = ${paths.data}/logs\n[server]\nhost = example.test\n' }],
      env: { HOME: '/home/kim', APP_SERVER__PORT: '9090' },
    });
    expect(config.get('paths.root')).toBe('/home/kim/app');
    expect(config.get('paths.data')).toBe('/home/kim/app/data');
    expect(config.get('paths.logs')).toBe('/home/kim/app/data/logs');
    expect(config.get('server.admin_port')).toBe(19090);
    expect(config.get('server.public_url')).toBe('http://example.test:9090');
    expect(config.raw('paths.logs')).toBe('${paths.data}/logs');
    expect(text(config, 'paths.logs')).toBe('/home/kim/app/data/logs');
    expect(references(config, 'server.public_url')).toEqual(['server.host', 'server.port']);
    expect(references(config, 'paths.root')).toEqual(['env:HOME']);
    expect(references(config, 'server.host')).toEqual([]);
  });

  it('fall back when a key or variable is not set, and $${ stands for ${', () => {
    const files = [
      {
        name: 'app.conf',
        text: [
          'paths.cache = ${env:CACHE_DIR:-/tmp/cache}',
          'paths.logs = ${paths.cache:-/var/log}/logs',
          'database.pool_url = $${database.url} stays${database.url:-}',
          'database.user = $HOME/$$user',
        ].join('\n'),
      },
    ];
    const config = load({ files });
    expect(config.get('paths.root')).toBe('/srv/app');
    expect(config.get('paths.cache')).toBe('/tmp/cache');
    expect(config.get('paths.logs')).toBe('/tmp/cache/logs');
    expect(config.get('database.pool_url')).toBe('${database.url} stays');
    expect(references(config, 'database.pool_url')).toEqual(['database.url']);
    expect(config.get('database.user')).toBe('$HOME/$$user');
    const withEnv = load({ files, env: { CACHE_DIR: '/var/cache/app', HOME: '/home/kim' } });
    expect([withEnv.get('paths.cache'), withEnv.get('paths.logs'), withEnv.get('paths.data')]).toEqual([
      '/var/cache/app',
      '/var/cache/app/logs',
      '/home/kim/app/data',
    ]);
  });

  it('refuse references they cannot follow', () => {
    expect(refused(() => load({ files: [{ name: 'app.conf', text: 'database.url = postgres://${database.host}/app\n' }] })).code).toBe(
      'unknown_reference',
    );
    expect(refused(() => load({ overrides: { 'paths.cache': '${env:CACHE_DIR}' } })).code).toBe('unknown_reference');
    for (const value of ['${}', '${Paths.data}', '${env:}', '${env:1X}', '${paths.data', 'x ${paths..data} y']) {
      expect(refused(() => load({ overrides: { 'paths.cache': value } })).code).toBe('invalid_reference');
    }
  });

  it('refuse loops, naming only the keys of the loop', () => {
    const loop = (overrides: Record<string, string>): ConfigError => refused(() => Config.load({ schema: LOOPS, overrides }));
    const two = loop({ 'loop.b': '${loop.a}', 'loop.a': 'x${loop.b}' });
    expect([two.code, two.message]).toEqual(['reference_cycle', 'reference cycle: loop.a -> loop.b -> loop.a']);
    expect(loop({ 'loop.a': '${loop.c}', 'loop.c': '${loop.b}', 'loop.b': '${loop.a}' }).message).toBe(
      'reference cycle: loop.a -> loop.c -> loop.b -> loop.a',
    );
    expect(loop({ 'loop.d': '${loop.c}', 'loop.c': '${loop.b}', 'loop.b': '${loop.c}', 'loop.a': '${loop.d}' }).message).toBe(
      'reference cycle: loop.b -> loop.c -> loop.b',
    );
    expect(loop({ 'loop.c': '${loop.c:-x}' }).message).toBe('reference cycle: loop.c -> loop.c');
  });
});

describe('describing and diffing', () => {
  it('show the replaced text, its references, and mask values that use a secret', () => {
    const config = load({
      files: [
        {
          name: 'app.conf',
          text: '[database]\nuser = shop\npassword = hunter2\nurl = postgres://${database.user}:${database.password}@db/${env:DB_NAME}\npool_url = ${database.url}?pool=10\n',
        },
      ],
      env: { DB_NAME: 'shop' },
    });
    expect(text(config, 'database.url')).toBe('postgres://shop:hunter2@db/shop');
    expect(['database.url', 'database.pool_url', 'database.user'].map((key) => config.isSecret(key))).toEqual([true, true, false]);
    expect(config.describe().split('\n')).toEqual([
      line('database.password', '******  (app.conf:3)'),
      line('database.pool_url', '******l=10  (app.conf:5 via database.url)'),
      line('database.url', '******shop  (app.conf:4 via database.user, database.password, env:DB_NAME)'),
      line('database.user', 'shop  (app.conf:2)'),
      line('paths.data', '/srv/app/data  (default via paths.root)'),
      line('paths.root', '/srv/app  (default via env:HOME)'),
      line('server.admin_port', '18080  (default via server.port)'),
      line('server.host', 'localhost  (default)'),
      line('server.port', '8080  (default)'),
      line('server.public_url', 'http://localhost:8080  (default via server.host, server.port)'),
    ]);
  });

  it('diff the replaced text, never showing what uses a secret', () => {
    const conf = (name: string, password: string, host: string): Config =>
      load({
        files: [
          {
            name,
            text: `[database]\npassword = ${password}\nurl = postgres://app:\${database.password}@db/app\n[server]\nhost = ${host}\n`,
          },
        ],
      });
    expect(describeChanges(diffConfigs(conf('a.conf', 'one', 'a.test'), conf('b.conf', 'two', 'b.test')))).toEqual([
      '~ database.password (secret)',
      '~ database.url (secret)',
      '~ server.host: a.test -> b.test',
      '~ server.public_url: http://a.test:8080 -> http://b.test:8080',
    ]);
  });
});

describe('what already held still holds', () => {
  it('loads, describes and diffs values without references as before', () => {
    const plain: Setting[] = [
      { key: 'server.host', type: 'string', default: 'localhost' },
      { key: 'server.port', type: 'int', default: '8080' },
      { key: 'server.token', type: 'string', secret: true },
    ];
    const config = Config.load({
      schema: plain,
      files: [{ name: 'app.conf', text: 'server.host = example.test\nserver.token = abc\n' }],
      env: { APP_SERVER__PORT: '9090' },
    });
    expect(config.get('server.port')).toBe(9090);
    expect(config.raw('server.host')).toBe('example.test');
    expect(config.isSecret('server.host')).toBe(false);
    expect(config.describe().split('\n')).toEqual([
      'server.host  = example.test  (app.conf:1)',
      'server.port  = 9090  (APP_SERVER__PORT)',
      'server.token = ******  (app.conf:2)',
    ]);
    const other = Config.load({ schema: plain, overrides: { 'server.token': 'xyz' } });
    expect(describeChanges(diffConfigs(config, other))).toEqual([
      '~ server.host: example.test -> localhost',
      '~ server.port: 9090 -> 8080',
      '~ server.token (secret)',
    ]);
  });
});
