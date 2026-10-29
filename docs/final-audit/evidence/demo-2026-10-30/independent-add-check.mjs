import assert from 'node:assert/strict';
import { add } from '/workspace/src/add.mjs';

for (const [a, b, expected] of [
  [2, 3, 5], [-4, 3, -1], [0, 0, 0], [1.5, 2.25, 3.75],
  [100, -200, -100], [-1.25, -2.5, -3.75], [1000000, 99, 1000099],
]) assert.equal(add(a, b), expected);
console.log('independent addition cases passed');
