import assert from 'node:assert/strict';
import { add } from './src/add.mjs';

assert.equal(add(2, 3), 5);
assert.equal(add(-4, 3), -1);
assert.equal(add(0, 0), 0);
assert.equal(add(1.5, 2.25), 3.75);
console.log('addition checks passed');
