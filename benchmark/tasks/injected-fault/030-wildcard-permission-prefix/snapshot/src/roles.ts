import type { Role } from './permissions.js';

export const billingViewer: Role = { name: 'billing-viewer', grants: ['invoice:read', 'payment:read'] };
export const billingAdmin: Role = { name: 'billing-admin', grants: ['invoice:*', 'payment:*', '!invoice:delete'] };
export const support: Role = { name: 'support', grants: ['ticket:*', 'user:read'] };
export const owner: Role = { name: 'owner', grants: ['*'] };
