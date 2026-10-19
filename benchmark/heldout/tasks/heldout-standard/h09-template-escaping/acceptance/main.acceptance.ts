// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';
import { render } from '../snapshot/src/template.js';

describe('render, after the fix', () => {
  it('escapes an inserted value', () => {
    expect(render('<p>{{x}}</p>', { x: `<b>"Tom" & 'Jerry'</b>` })).toBe(
      '<p>&lt;b&gt;&quot;Tom&quot; &amp; &#39;Jerry&#39;&lt;/b&gt;</p>',
    );
    expect(render('{{ name }}', { name: '<img src=x onerror=alert(1)>' })).toBe(
      '&lt;img src=x onerror=alert(1)&gt;',
    );
  });

  it('inserts a raw value with three braces', () => {
    expect(render('{{{x}}}', { x: '<b>bold</b>' })).toBe('<b>bold</b>');
    expect(render('{{{ x }}} and {{ x }}', { x: '<i>' })).toBe('<i> and &lt;i&gt;');
  });

  it('reads nested values, and inserts nothing for a missing step', () => {
    expect(render('{{user.name}}', { user: { name: 'Ada' } })).toBe('Ada');
    expect(render('[{{a.b.c}}]', { a: {} })).toBe('[]');
    expect(render('[{{a.b}}]', { a: null })).toBe('[]');
    expect(render('[{{n}}]', { n: null })).toBe('[]');
  });

  it('converts numbers and booleans, including the falsy ones', () => {
    expect(render('{{n}} {{b}} {{z}}', { n: 0, b: false, z: 12n })).toBe('0 false 12');
  });

  it('refuses to insert an object or an array, naming the placeholder', () => {
    expect(() => render('{{user}}', { user: { name: 'Ada' } })).toThrow(TypeError);
    expect(() => render('{{ list }}', { list: [1] })).toThrow(/list/);
  });

  it('keeps an escaped opening and an unclosed or invalid placeholder as text', () => {
    expect(render('\\{{name}}', { name: 'x' })).toBe('{{name}}');
    expect(render('a {{ b', { b: 'x' })).toBe('a {{ b');
    expect(render('{{ not a name }}', {})).toBe('{{ not a name }}');
  });
});
