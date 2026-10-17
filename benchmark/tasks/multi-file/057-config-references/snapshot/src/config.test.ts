import { describe, expect, it } from 'vitest';

import { Config } from './config.js';
import { describeChanges, diffConfigs } from './diff.js';
import { settingsTable } from './docs.js';
import { formatDuration, parseDuration } from './durations.js';
import { envName, keyFromEnv } from './env.js';
import { ConfigError } from './errors.js';
import { filesForProfile, profilesOf } from './profiles.js';
import { coerce, type Setting, type ValueType } from './schema.js';
import { parseConfig } from './source.js';

const SCHEMA: Setting[] = [
  { key: 'database.host', type: 'string', default: 'localhost', description: 'Where Postgres listens.' },
  { key: 'database.port', type: 'int', default: '5432', min: 1, max: 65535 },
  { key: 'database.password', type: 'string', secret: true, required: true },
  { key: 'database.pool', type: 'int', default: '10', min: 1 },
  { key: 'server.timeout', type: 'duration', default: '30s' },
  { key: 'server.debug', type: 'bool', default: 'false' },
  { key: 'server.origins', type: 'list' },
  { key: 'server.public_url', type: 'url' },
];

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

const line = (key: string, rest: string): string => `${key.padEnd(17)} = ${rest}`;

describe('config files', () => {
  it('parse sections, comments and quoted values', () => {
    const text = [
      '# comment',
      '',
      'name = shop',
      '[database]',
      'host = db.internal',
      'max_pool = 20',
      '[server.tls]',
      'cert = "/etc/tls/cert.pem"',
      'banner = "Hello,\\n  \\"world\\"\\t\\\\"',
      'tls.url = http://x.test/?a=b',
    ].join('\n');
    expect(parseConfig(text, 'app.conf')).toEqual([
      { key: 'name', value: 'shop', line: 3 },
      { key: 'database.host', value: 'db.internal', line: 5 },
      { key: 'database.max_pool', value: '20', line: 6 },
      { key: 'server.tls.cert', value: '/etc/tls/cert.pem', line: 8 },
      { key: 'server.tls.banner', value: 'Hello,\n  "world"\t\\', line: 9 },
      { key: 'server.tls.tls.url', value: 'http://x.test/?a=b', line: 10 },
    ]);
  });

  it('refuse what they cannot parse, with the file and line', () => {
    const message = (text: string): string => {
      const error = refused(() => parseConfig(text, 'app.conf'));
      expect(error.code).toBe('parse_error');
      return error.message;
    };
    expect(message('name shop')).toBe('app.conf:1: expected key = value or [section]');
    expect(message('\nName = x')).toBe("app.conf:2: 'Name' is not a key like max_connections");
    expect(message('a = 1\n[x]\nb = 2\n[]\nc = 3')).toBe('app.conf:4: expected key = value or [section]');
    expect(message('[db]\nhost = a\n[db]\nhost = b')).toBe('app.conf:4: db.host is already set on line 2');
    expect(message('motd = "unclosed')).toBe('app.conf:1: the quoted value is not closed');
    expect(message('motd = "bad \\q"')).toBe('app.conf:1: \\q is not an escape');
  });
});

describe('types', () => {
  it('convert text, and say why they cannot', () => {
    const int: Setting = { key: 'a.n', type: 'int', min: 1, max: 10 };
    const bool: Setting = { key: 'a.b', type: 'bool' };
    const url: Setting = { key: 'a.u', type: 'url' };
    expect([coerce('7', int), coerce('0', int), coerce('11', int), coerce('7.5', int)]).toEqual([
      { value: 7 },
      { problem: '0 is less than 1' },
      { problem: '11 is more than 10' },
      { problem: "'7.5' is not a whole number" },
    ]);
    expect(['YES', 'off', '1', 'maybe'].map((text) => coerce(text, bool))).toEqual([
      { value: true },
      { value: false },
      { value: true },
      { problem: "'maybe' is not true or false" },
    ]);
    expect(coerce(' a, b ,,c ', { key: 'a.l', type: 'list' })).toEqual({ value: ['a', 'b', 'c'] });
    expect(coerce('https://x.test/path', url)).toEqual({ value: 'https://x.test/path' });
    expect(coerce('mailto:kim@x.test', url)).toEqual({ problem: "'mailto:kim@x.test' is not an http or https URL" });
  });

  it('include durations', () => {
    expect(['30s', '1h30m', '250ms', '2d', '1m1s1ms'].map(parseDuration)).toEqual([30_000, 5_400_000, 250, 172_800_000, 61_001]);
    expect(['', '30', '1.5h', '1x', 'h1'].map(parseDuration).every(Number.isNaN)).toBe(true);
    expect([5_400_000, 0, 61_001, 86_400_000].map(formatDuration)).toEqual(['1h30m', '0s', '1m1s1ms', '1d']);
  });

  it('come from a schema that refuses what it cannot use', () => {
    const bad: Setting[][] = [
      [{ key: 'Database.host', type: 'string' }],
      [
        { key: 'a.b', type: 'string' },
        { key: 'a.b', type: 'int' },
      ],
      [{ key: 'a.b', type: 'float' as ValueType }],
      [{ key: 'a.b', type: 'string', required: true, default: 'x' }],
    ];
    for (const schema of bad) {
      expect(refused(() => Config.load({ schema })).code).toBe('invalid_schema');
    }
  });
});

describe('loading', () => {
  it('layers defaults, files, the environment and overrides', () => {
    const config = Config.load({
      schema: SCHEMA,
      files: [
        { name: 'app.conf', text: '[database]\nhost = db.internal\npassword = "s3cret pass"\n[server]\ndebug = yes\n' },
        { name: 'prod.conf', text: '# production\n[database]\nhost = db.prod\n' },
      ],
      env: { APP_DATABASE__PORT: '6432', APP_DATABASE__HOST: 'db.env', HOME: '/root' },
      overrides: { 'server.timeout': '1m30s' },
    });
    expect(config.get('database.host')).toBe('db.env');
    expect(config.origin('database.host')).toEqual({ kind: 'env', where: 'APP_DATABASE__HOST' });
    expect(config.replaced('database.host').map((origin) => origin.where)).toEqual(['default', 'app.conf:2', 'prod.conf:3']);
    expect([config.get('database.port'), config.get('database.password'), config.get('server.debug')]).toEqual([6432, 's3cret pass', true]);
    expect(config.get('server.timeout')).toBe(90_000);
    expect(config.origin('server.timeout')).toEqual({ kind: 'override', where: 'override' });
    expect([config.has('server.origins'), config.get('server.origins')]).toEqual([false, undefined]);
    expect(config.keys()).toEqual(['database.host', 'database.password', 'database.pool', 'database.port', 'server.debug', 'server.timeout']);
    expect(refused(() => config.get('database.nope')).code).toBe('unknown_key');
  });

  it('names environment variables, and reports the ones that set nothing', () => {
    expect(envName('database.max_connections', 'APP_')).toBe('APP_DATABASE__MAX_CONNECTIONS');
    expect(keyFromEnv('APP_DATABASE__MAX_CONNECTIONS', 'APP_')).toBe('database.max_connections');
    expect(keyFromEnv('HOME', 'APP_')).toBeNull();
    const config = Config.load({
      schema: SCHEMA,
      env: { APP_DATABASE__PASSWORD: 'x', APP_DATABSE__HOST: 'typo', APP_: 'empty', PATH: '/bin' },
    });
    expect(config.warnings()).toEqual(['APP_DATABSE__HOST sets no setting']);
    expect(config.origin('database.password')).toEqual({ kind: 'env', where: 'APP_DATABASE__PASSWORD' });
  });

  it('refuses the lot, naming every problem', () => {
    const error = refused(() =>
      Config.load({
        schema: SCHEMA,
        files: [{ name: 'app.conf', text: '[database]\nport = 70000\npool = many\nhots = x\n[server]\npublic_url = ftp://files\n' }],
      }),
    );
    expect(error.code).toBe('invalid_config');
    expect(error.problems).toEqual([
      'database.hots is not a setting (app.conf:4)',
      'database.password is required',
      "database.pool: 'many' is not a whole number (app.conf:3)",
      'database.port: 70000 is more than 65535 (app.conf:2)',
      "server.public_url: 'ftp://files' is not an http or https URL (app.conf:6)",
    ]);
  });
});

describe('profiles', () => {
  it('load the base file, then the profile, then local values', () => {
    const files = ['app.conf', 'app.staging.conf', 'app.prod.conf', 'app.staging.local.conf', 'other.conf'].map((name) => ({
      name,
      text: '',
    }));
    expect(filesForProfile('staging', files).map((file) => file.name)).toEqual([
      'app.conf',
      'app.staging.conf',
      'app.staging.local.conf',
    ]);
    expect(filesForProfile('dev', files).map((file) => file.name)).toEqual(['app.conf']);
    expect(profilesOf(files)).toEqual(['prod', 'staging']);
    expect(refused(() => filesForProfile('Prod!', files)).code).toBe('invalid_config');
  });
});

describe('describing', () => {
  it('shows every value and where it came from, secrets masked', () => {
    const config = Config.load({
      schema: SCHEMA,
      files: [{ name: 'app.conf', text: 'database.password = hunter2\nserver.origins = "a.test,\\nb.test"\n' }],
    });
    expect(config.describe().split('\n')).toEqual([
      line('database.host', 'localhost  (default)'),
      line('database.password', '******  (app.conf:1)'),
      line('database.pool', '10  (default)'),
      line('database.port', '5432  (default)'),
      line('server.debug', 'false  (default)'),
      line('server.origins', 'a.test,\\nb.test  (app.conf:2)'),
      line('server.timeout', '30s  (default)'),
    ]);
    const long = Config.load({ schema: SCHEMA, overrides: { 'database.password': 'correct-horse-battery-staple' } });
    expect(long.describe()).toContain(line('database.password', '******aple  (override)'));
  });

  it('diffs two configs, never showing a secret', () => {
    const before = Config.load({ schema: SCHEMA, files: [{ name: 'a.conf', text: 'database.password = one\nserver.origins = a.test\n' }] });
    const after = Config.load({
      schema: SCHEMA,
      files: [{ name: 'b.conf', text: 'database.password = two\ndatabase.host = db.prod\nserver.public_url = https://app.test\n' }],
    });
    expect(describeChanges(diffConfigs(before, after))).toEqual([
      '~ database.host: localhost -> db.prod',
      '~ database.password (secret)',
      '- server.origins',
      '+ server.public_url = https://app.test',
    ]);
    expect(diffConfigs(before, before)).toEqual([]);
  });

  it('documents the settings as a Markdown table', () => {
    expect(settingsTable(SCHEMA.slice(0, 3)).split('\n')).toEqual([
      '| Setting | Type | Default | Variable | Description |',
      '|---|---|---|---|---|',
      '| `database.host` | string | `localhost` | `APP_DATABASE__HOST` | Where Postgres listens. |',
      '| `database.password` | string (required) | (secret) | `APP_DATABASE__PASSWORD` |  |',
      '| `database.port` | int | `5432` | `APP_DATABASE__PORT` |  |',
    ]);
  });
});
