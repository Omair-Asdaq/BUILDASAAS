import type { Catalog } from './catalog.js';
import { AppError } from './errors.js';
import type { ApiKeys } from './keys.js';
import type { OrderService } from './orders.js';
import { salesCsv } from './reports.js';
import type { TenantDirectory } from './tenants.js';

export type Method = 'GET' | 'POST' | 'PUT' | 'DELETE';

export interface ShopRequest {
  method: Method;
  path: string;
  /** Header names in lower case; `x-api-key` names the tenant (SECURITY.md, rule 2). */
  headers: Record<string, string>;
  body?: unknown;
}

export interface ShopResponse {
  status: number;
  body: unknown;
}

export interface ShopServices {
  keys: ApiKeys;
  tenants: TenantDirectory;
  catalog: Catalog;
  orders: OrderService;
}

type Fields = Record<string, unknown>;

const fieldsOf = (body: unknown): Fields =>
  typeof body === 'object' && body !== null && !Array.isArray(body) ? (body as Fields) : {};

function itemsOf(fields: Fields): { sku: string; qty: number }[] {
  const items = fields.items;
  if (!Array.isArray(items)) {
    throw new AppError('invalid_input', 'items is a list of { sku, qty }');
  }
  return items.map((entry) => {
    const item = fieldsOf(entry);
    if (typeof item.sku !== 'string' || typeof item.qty !== 'number') {
      throw new AppError('invalid_input', 'each item has a sku and a qty');
    }
    return { sku: item.sku, qty: item.qty };
  });
}

/** The HTTP API. Every tenant route answers for the key's tenant only (SECURITY.md, rules 1 and 2). */
export function createApi(services: ShopServices) {
  const { keys, tenants, catalog, orders } = services;
  return function handle(request: ShopRequest): ShopResponse {
    const parts = request.path.split('/').filter((part) => part !== '');
    const fields = fieldsOf(request.body);
    try {
      if (parts[0] === 'admin' && parts[1] === 'products' && parts[2] !== undefined && request.method === 'PUT') {
        keys.requireAdmin(request.headers['x-admin-key']);
        const price = fields.basePriceCents;
        const product = catalog.upsertBase({
          sku: parts[2],
          name: typeof fields.name === 'string' ? fields.name : '',
          basePriceCents: typeof price === 'number' ? price : -1,
          active: fields.active !== false,
        });
        return { status: 200, body: product };
      }
      const tenantId = keys.tenantOf(request.headers['x-api-key']);
      const sku = parts[1];
      if (request.method === 'GET' && request.path === '/tenant') {
        return { status: 200, body: tenants.get(tenantId) };
      }
      if (request.method === 'GET' && request.path === '/catalog') {
        return { status: 200, body: catalog.view(tenantId) };
      }
      if (parts[0] === 'catalog' && sku !== undefined && parts[2] === 'price') {
        if (request.method === 'PUT') {
          const price = fields.priceCents;
          catalog.setPrice(tenantId, sku, typeof price === 'number' ? price : -1);
          return { status: 204, body: null };
        }
        if (request.method === 'DELETE') {
          catalog.clearPrice(tenantId, sku);
          return { status: 204, body: null };
        }
      }
      if (parts[0] === 'catalog' && sku !== undefined && request.method === 'POST' && parts.length === 3) {
        if (parts[2] === 'hide') {
          catalog.hide(tenantId, sku);
          return { status: 204, body: null };
        }
        if (parts[2] === 'show') {
          catalog.show(tenantId, sku);
          return { status: 204, body: null };
        }
      }
      if (request.method === 'POST' && request.path === '/orders') {
        return { status: 201, body: orders.place(tenantId, itemsOf(fields)) };
      }
      if (request.method === 'GET' && request.path === '/orders') {
        return { status: 200, body: orders.list(tenantId) };
      }
      if (request.method === 'GET' && request.path === '/stats') {
        return { status: 200, body: orders.stats(tenantId) };
      }
      if (request.method === 'GET' && request.path === '/reports/sales.csv') {
        return { status: 200, body: salesCsv(orders.list(tenantId)) };
      }
      return { status: 404, body: { error: 'not_found', message: `no route ${request.method} ${request.path}` } };
    } catch (error) {
      if (error instanceof AppError) {
        return { status: error.status, body: { error: error.code, message: error.message } };
      }
      throw error;
    }
  };
}
