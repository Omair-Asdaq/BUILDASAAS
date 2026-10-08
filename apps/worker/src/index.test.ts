import { describe, expect, it } from 'vitest';
import { APP_NAME, queueName } from './index.js';

describe('worker', () => {
  it('names the app', () => {
    expect(APP_NAME).toBe('worker');
  });

  it('targets the workflow queue', () => {
    expect(queueName()).toBe('buildasaas-workflow');
  });
});
