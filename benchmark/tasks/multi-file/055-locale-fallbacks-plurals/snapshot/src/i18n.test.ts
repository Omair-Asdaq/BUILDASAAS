import { describe, expect, it } from 'vitest';

import { Catalogs } from './catalog.js';
import { I18nError } from './errors.js';
import { render } from './format.js';
import { languageOf, normalizeLocale, regionOf } from './locale.js';
import { formatNumber } from './numbers.js';
import { paramsOf, parseMessage } from './parse.js';
import { categoriesOf, pluralCategory } from './plural.js';
import { pseudoLocalize } from './pseudo.js';
import { Translator } from './translator.js';

const EN = {
  'checkout.title': 'Checkout',
  'cart.items': '{count, plural, =0 {Your cart is empty} one {# item} other {# items}}',
  'cart.total': 'Total: {amount}',
  'greeting.hello': 'Hello, {name}!',
};

const DE = {
  'checkout.title': 'Kasse',
  'cart.items': '{count, plural, =0 {Ihr Warenkorb ist leer} one {# Artikel} other {# Artikel}}',
  'greeting.hello': 'Hallo, {name}!',
};

function refusal(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (error instanceof I18nError) {
      return error.code;
    }
    throw error;
  }
  throw new Error('expected an I18nError');
}

function translator(): Translator {
  const t = new Translator({ defaultLocale: 'en' });
  t.load('en', EN);
  t.load('de', DE);
  return t;
}

describe('locales', () => {
  it('are normalised, and split into language and region', () => {
    expect(['EN', 'pt_br', 'es-419', ' de-at '].map(normalizeLocale)).toEqual(['en', 'pt-BR', 'es-419', 'de-AT']);
    expect([languageOf('pt-BR'), regionOf('pt-BR'), regionOf('pt')]).toEqual(['pt', 'BR', null]);
    for (const bad of ['e', 'zh-Hant', 'english', 'en-GBR']) {
      expect(refusal(() => normalizeLocale(bad))).toBe('invalid_locale');
    }
  });
});

describe('messages', () => {
  it('parse into text, parameters and plurals', () => {
    expect(parseMessage('Hello, {name}!')).toEqual([
      { kind: 'text', text: 'Hello, ' },
      { kind: 'arg', name: 'name' },
      { kind: 'text', text: '!' },
    ]);
    expect(parseMessage('{n, plural, =0 {none} other {# of {total}}}')).toEqual([
      {
        kind: 'plural',
        name: 'n',
        branches: {
          '=0': [{ kind: 'text', text: 'none' }],
          other: [{ kind: 'count' }, { kind: 'text', text: ' of ' }, { kind: 'arg', name: 'total' }],
        },
      },
    ]);
    expect(paramsOf(parseMessage('{a} {n, plural, other {{b} #}} {a}'))).toEqual(['a', 'b', 'n']);
  });

  it('refuse what they cannot parse', () => {
    for (const bad of [
      'Hello {name',
      'Hello }',
      '{n, plural, one {#}}',
      '{n, plural, some {x} other {y}}',
      '{n, plural, one {a} one {b} other {c}}',
      '{n, select, a {x} other {y}}',
      '{n, plural, other {x}',
      '{1n}',
    ]) {
      expect(refusal(() => parseMessage(bad))).toBe('invalid_message');
    }
  });

  it('render with parameters, counts and exact branches', () => {
    const items = parseMessage('{count, plural, =0 {Your cart is empty} one {# item} other {# items}}');
    expect([0, 1, 2, 1234].map((count) => render(items, 'en', { count }))).toEqual([
      'Your cart is empty',
      '1 item',
      '2 items',
      '1,234 items',
    ]);
    expect(render(parseMessage('{n, plural, other {# of {total}}}'), 'de', { n: 3, total: 1500 })).toBe('3 of 1.500');
    expect(refusal(() => render(parseMessage('Hello, {name}!'), 'en', {}))).toBe('missing_param');
    expect(refusal(() => render(items, 'en', { count: 'two' }))).toBe('invalid_param');
  });
});

describe('numbers', () => {
  it('are grouped and separated as each language writes them', () => {
    expect(formatNumber('en', 1234567.5)).toBe('1,234,567.5');
    expect(formatNumber('de-AT', 1234567.5)).toBe('1.234.567,5');
    expect(formatNumber('fr', -1234.25)).toBe('-1 234,25');
    expect(formatNumber('ru', 1000)).toBe('1 000');
    expect(formatNumber('xx', 999)).toBe('999');
  });
});

describe('plurals', () => {
  it('follow English rules', () => {
    expect([0, 1, 2, 1.5].map((count) => pluralCategory('en', count))).toEqual(['other', 'one', 'other', 'other']);
    expect(categoriesOf('en-GB')).toEqual(['one', 'other']);
  });
});

describe('catalogs', () => {
  it('check keys and plural categories, and store all of a load or none of it', () => {
    const catalogs = new Catalogs();
    catalogs.load('EN', EN);
    expect(catalogs.locales()).toEqual(['en']);
    expect(catalogs.keys('en')).toEqual(['cart.items', 'cart.total', 'checkout.title', 'greeting.hello']);
    expect(refusal(() => catalogs.load('de', { 'Bad Key': 'x' }))).toBe('invalid_key');
    expect(refusal(() => catalogs.load('de', { 'checkout.title': 'Kasse', 'cart.items': '{n, plural, few {x} other {y}}' }))).toBe(
      'invalid_message',
    );
    expect(catalogs.locales()).toEqual(['en']);
    catalogs.load('en', { 'checkout.title': 'Pay' });
    expect(catalogs.get('en', 'checkout.title')?.source).toBe('Pay');
    expect(catalogs.keys('en')).toHaveLength(4);
  });
});

describe('the translator', () => {
  it('serves the locale, then the default, and counts what was missing', () => {
    const t = translator();
    expect(t.t('de', 'checkout.title')).toBe('Kasse');
    expect(t.t('DE', 'greeting.hello', { name: 'Kim' })).toBe('Hallo, Kim!');
    expect(t.t('de', 'cart.items', { count: 1234 })).toBe('1.234 Artikel');
    expect(t.t('de', 'nope.key')).toBe('nope.key');
    expect(t.t('de', 'nope.key')).toBe('nope.key');
    expect(t.chain('de')).toEqual(['de', 'en']);
    expect(t.chain('en')).toEqual(['en']);
    expect(t.missing.missingReport()).toEqual([{ locale: 'de', key: 'nope.key', count: 2 }]);
  });

  it('formats a message as the locale that served it', () => {
    const t = translator();
    expect(t.t('de', 'cart.total', { amount: 1234.5 })).toBe('Total: 1,234.5');
    expect(t.missing.fallbackReport()).toEqual([{ locale: 'de', key: 'cart.total', servedBy: 'en', count: 1 }]);
  });

  it('reports coverage of the default catalog', () => {
    const t = translator();
    expect(t.coverage('de')).toMatchObject({ locale: 'de', total: 4, translated: 3, percent: 75, untranslated: ['cart.total'] });
    expect(t.coverageReport()).toBe(`de${' '.repeat(7)}3/4  75%`);
  });
});

describe('pseudo-localisation', () => {
  it('accents and pads text, and leaves placeholders alone', () => {
    expect(pseudoLocalize('Checkout')).toBe('[Chéçkóút ~~~]');
    expect(pseudoLocalize('Hello, {name}!')).toBe('[Hélló, {name}! ~~~]');
    expect(pseudoLocalize('{count, plural, one {# item} other {# items}}')).toBe(
      '[{count, plural, one {# ítém} other {# ítéms}}]',
    );
  });
});
