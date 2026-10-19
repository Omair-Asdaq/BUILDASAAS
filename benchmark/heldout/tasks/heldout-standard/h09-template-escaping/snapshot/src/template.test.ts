import { describe, expect, it } from 'vitest';

import { render } from './template.js';

describe('render', () => {
  it('fills a placeholder, with or without spaces', () => {
    expect(render('Hi {{name}}!', { name: 'Ada' })).toBe('Hi Ada!');
    expect(render('Hi {{ name }}!', { name: 'Ada' })).toBe('Hi Ada!');
  });

  it('inserts nothing for a missing value', () => {
    expect(render('[{{missing}}]', {})).toBe('[]');
  });
});
