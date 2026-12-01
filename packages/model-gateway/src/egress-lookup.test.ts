import { describe, expect, it } from 'vitest';

import { guardedLookup, isPrivateHost } from './transport.js';
import type { ResolveAll } from './transport.js';
import type { LookupAddress } from 'node:dns';
import type { LookupFunction } from 'node:net';

/**
 * A resolver that answers from a fixed table, so a rebinding case needs no network: the URL check
 * sees a public name, the socket lookup sees whatever the table says.
 */
function resolverFor(table: Record<string, LookupAddress[]>): ResolveAll {
  return (hostname, _options, callback) => {
    const addresses = table[hostname];
    if (addresses === undefined) {
      callback(Object.assign(new Error(`no such host ${hostname}`), { code: 'ENOTFOUND' }), []);
      return;
    }
    callback(null, addresses);
  };
}

type LookupResult = { address: string; family: number };

function look(lookup: LookupFunction, hostname: string): Promise<LookupResult> {
  return new Promise((resolve, reject) => {
    lookup(hostname, { all: false }, (error, address, family) => {
      if (error !== null) reject(error);
      else resolve({ address: address as string, family: family as number });
    });
  });
}

describe('the outbound guard pins the addresses the socket actually connects to', () => {
  it('admits a name that resolves only to global addresses', async () => {
    const lookup = guardedLookup({}, resolverFor({ 'api.example.com': [{ address: '93.184.216.34', family: 4 }] }));
    await expect(look(lookup, 'api.example.com')).resolves.toEqual({
      address: '93.184.216.34',
      family: 4,
    });
  });

  it('refuses a name that resolves to the cloud metadata address, though its URL looks public', async () => {
    // This is the rebinding case: `assertSafeOutboundUrl` passes the *name*, and the socket would have
    // connected to 169.254.169.254 anyway. The lookup is the only place the two can be compared.
    const lookup = guardedLookup({}, resolverFor({ 'metadata.example.com': [{ address: '169.254.169.254', family: 4 }] }));
    await expect(look(lookup, 'metadata.example.com')).rejects.toThrow(
      'DNS resolved to an unsafe or empty address set',
    );
  });

  it('refuses the whole answer set when any address is private, never pinning the safe half', async () => {
    const lookup = guardedLookup(
      {},
      resolverFor({
        'split.example.com': [
          { address: '93.184.216.34', family: 4 },
          { address: '10.0.0.7', family: 4 },
        ],
      }),
    );
    await expect(look(lookup, 'split.example.com')).rejects.toThrow(
      'DNS resolved to an unsafe or empty address set',
    );
  });

  it('refuses an empty answer set rather than connecting to nothing', async () => {
    const lookup = guardedLookup({}, resolverFor({ 'empty.example.com': [] }));
    await expect(look(lookup, 'empty.example.com')).rejects.toThrow(
      'DNS resolved to an unsafe or empty address set',
    );
  });

  it('admits only loopback under a local-dev guard, and refuses a global address there', async () => {
    const localDev = { allowInsecureLocalhost: true } as const;
    const loopback = guardedLookup(localDev, resolverFor({ local: [{ address: '127.0.0.1', family: 4 }] }));
    await expect(look(loopback, 'local')).resolves.toEqual({ address: '127.0.0.1', family: 4 });

    const publicName = guardedLookup(localDev, resolverFor({ remote: [{ address: '93.184.216.34', family: 4 }] }));
    await expect(look(publicName, 'remote')).rejects.toThrow(
      'DNS resolved to an unsafe or empty address set',
    );
  });

  it('propagates a resolver failure instead of treating it as an unsafe address', async () => {
    const lookup = guardedLookup({}, resolverFor({}));
    await expect(look(lookup, 'missing.example.com')).rejects.toThrow('no such host missing.example.com');
  });

  it('still recognises every private range the URL check recognises', () => {
    for (const host of ['127.0.0.1', '10.1.2.3', '192.168.1.1', '169.254.169.254', '172.16.0.1', '::1', '::']) {
      expect(isPrivateHost(host), host).toBe(true);
    }
    for (const host of ['93.184.216.34', '8.8.8.8', '2606:2800:220:1:248:1893:25c8:1946']) {
      expect(isPrivateHost(host), host).toBe(false);
    }
  });
});
