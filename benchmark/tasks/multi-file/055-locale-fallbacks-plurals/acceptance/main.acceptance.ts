// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';

import { I18nError } from '../snapshot/src/errors.js';
import { categoriesOf, pluralCategory } from '../snapshot/src/plural.js';
import { Translator } from '../snapshot/src/translator.js';

const EN = {
  'checkout.title': 'Checkout',
  'cart.items': '{count, plural, =0 {Your cart is empty} one {# item} other {# items}}',
  'cart.total': 'Total: {amount}',
  'greeting.hello': 'Hello, {name}!',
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

function translator(fallbacks?: Record<string, string[]>): Translator {
  const options = { defaultLocale: 'en', fallbacks };
  const t = new Translator(options as ConstructorParameters<typeof Translator>[0]);
  t.load('en', EN);
  return t;
}

const categories = (locale: string, counts: number[]): string[] => counts.map((count) => pluralCategory(locale, count));

describe('plural categories', () => {
  it('follow each language', () => {
    expect(categories('ru', [1, 2, 5, 11, 12, 14, 21, 22, 25, 111, 0, 1.5])).toEqual([
      'one',
      'few',
      'many',
      'many',
      'many',
      'many',
      'one',
      'few',
      'many',
      'many',
      'many',
      'other',
    ]);
    expect(categories('uk-UA', [31, 33, 35])).toEqual(['one', 'few', 'many']);
    expect(categories('pl', [1, 2, 5, 12, 22, 0, 101])).toEqual(['one', 'few', 'many', 'many', 'few', 'many', 'many']);
    expect(categories('ar', [0, 1, 2, 3, 10, 11, 99, 100, 103, 1.5])).toEqual([
      'zero',
      'one',
      'two',
      'few',
      'few',
      'many',
      'many',
      'other',
      'few',
      'other',
    ]);
    expect(categories('fr', [0, 1, 2])).toEqual(['one', 'one', 'other']);
    expect(categories('pt-BR', [0, 1, 2])).toEqual(['one', 'one', 'other']);
    expect(categories('ja', [0, 1, 2])).toEqual(['other', 'other', 'other']);
    expect(categories('en', [0, 1, -1])).toEqual(['other', 'one', 'one']);
    expect(categories('xx', [1, 2])).toEqual(['one', 'other']);
    expect(categories('ru', [-21])).toEqual(['one']);
  });

  it('are the ones a language may use, in order', () => {
    expect(categoriesOf('ru-RU')).toEqual(['one', 'few', 'many', 'other']);
    expect(categoriesOf('pl')).toEqual(['one', 'few', 'many', 'other']);
    expect(categoriesOf('ar')).toEqual(['zero', 'one', 'two', 'few', 'many', 'other']);
    expect(categoriesOf('zh')).toEqual(['other']);
    expect(categoriesOf('fr')).toEqual(['one', 'other']);
    expect(categoriesOf('xx')).toEqual(['one', 'other']);
  });

  it('let catalogs use their language categories, and only those', () => {
    const t = translator();
    t.load('ru', { 'cart.items': '{count, plural, one {# товар} few {# товара} many {# товаров} other {# товара}}' });
    const items = (count: number): string => t.t('ru', 'cart.items', { count });
    expect([1, 3, 5, 11, 21, 22, 25, 1234, 1.5].map(items)).toEqual([
      '1 товар',
      '3 товара',
      '5 товаров',
      '11 товаров',
      '21 товар',
      '22 товара',
      '25 товаров',
      '1 234 товара',
      '1,5 товара',
    ]);
    t.load('ar', { 'cart.items': '{n, plural, zero {zero} one {one} two {two} few {few #} many {many #} other {other #}}' });
    expect([0, 1, 2, 3, 11, 1000, 103].map((n) => t.t('ar', 'cart.items', { n }))).toEqual([
      'zero',
      'one',
      'two',
      'few 3',
      'many 11',
      'other 1,000',
      'few 103',
    ]);
    t.load('ja', { 'cart.items': '{count, plural, =0 {なし} other {# 個}}' });
    expect([0, 1].map((count) => t.t('ja', 'cart.items', { count }))).toEqual(['なし', '1 個']);
    expect(refusal(() => t.load('ja', { 'cart.other': '{n, plural, one {#} other {#}}' }))).toBe('invalid_message');
    expect(refusal(() => t.load('en', { 'cart.other': '{n, plural, few {#} other {#}}' }))).toBe('invalid_message');
    expect(refusal(() => t.load('ru', { 'cart.other': '{n, plural, two {#} other {#}}' }))).toBe('invalid_message');
  });
});

describe('fallback chains', () => {
  it('visit fallbacks depth-first, then the language, then the default', () => {
    const t = translator({ 'pt-BR': ['pt-PT'], nb: ['no', 'da'] });
    expect(t.chain('pt-BR')).toEqual(['pt-BR', 'pt-PT', 'pt', 'en']);
    expect(t.chain('NB_no')).toEqual(['nb-NO', 'nb', 'no', 'da', 'en']);
    expect(t.chain('en-GB')).toEqual(['en-GB', 'en']);
    expect(t.chain('de-AT')).toEqual(['de-AT', 'de', 'en']);
    expect(t.chain('fr')).toEqual(['fr', 'en']);
    expect(t.chain('en')).toEqual(['en']);
  });

  it('skip a locale already in the chain, so a loop ends', () => {
    const t = translator({ 'PT-br': ['pt-pt'], 'pt-PT': ['pt-BR', 'es'] });
    expect(t.chain('pt-BR')).toEqual(['pt-BR', 'pt-PT', 'es', 'pt', 'en']);
  });

  it('refuse a fallback that is not a locale, or a locale that falls back to itself', () => {
    expect(refusal(() => translator({ 'pt-BR': ['pt-!'] }))).toBe('invalid_locale');
    expect(refusal(() => translator({ 'p!': ['pt'] }))).toBe('invalid_locale');
    expect(refusal(() => translator({ de: ['fr', 'DE'] }))).toBe('invalid_fallback');
  });

  it('serve each key from the first locale of the chain that has it, formatted as that locale', () => {
    const t = translator({ 'pt-BR': ['pt-PT'] });
    t.load('pt-PT', {
      'checkout.title': 'Finalizar compra',
      'cart.items': '{count, plural, one {# artigo} other {# artigos}}',
    });
    t.load('pt', { 'greeting.hello': 'Olá, {name}!' });
    t.load('pt-BR', { 'checkout.title': 'Finalizar pedido' });
    expect(t.t('pt-BR', 'checkout.title')).toBe('Finalizar pedido');
    expect(t.t('pt-BR', 'cart.items', { count: 1 })).toBe('1 artigo');
    expect(t.t('pt-BR', 'cart.items', { count: 1234 })).toBe('1.234 artigos');
    expect(t.t('pt-BR', 'greeting.hello', { name: 'Ana' })).toBe('Olá, Ana!');
    expect(t.t('pt-BR', 'cart.total', { amount: 1234.5 })).toBe('Total: 1,234.5');
    expect(t.missing.fallbackReport()).toEqual([
      { locale: 'pt-BR', key: 'cart.items', servedBy: 'pt-PT', count: 2 },
      { locale: 'pt-BR', key: 'cart.total', servedBy: 'en', count: 1 },
      { locale: 'pt-BR', key: 'greeting.hello', servedBy: 'pt', count: 1 },
    ]);
  });

  it('try the language of a regional locale before the default', () => {
    const t = translator();
    t.load('de', { 'checkout.title': 'Kasse', 'cart.items': '{count, plural, one {# Artikel} other {# Artikel}}' });
    expect(t.t('de-AT', 'checkout.title')).toBe('Kasse');
    expect(t.t('de-CH', 'cart.items', { count: 1500 })).toBe('1.500 Artikel');
    expect(t.t('de-AT', 'greeting.hello', { name: 'Kim' })).toBe('Hello, Kim!');
    expect(t.t('de-AT', 'nope.key')).toBe('nope.key');
    expect(t.missing.missingReport()).toEqual([{ locale: 'de-AT', key: 'nope.key', count: 1 }]);
  });
});

describe('coverage', () => {
  it('names the untranslated keys a fallback other than the default serves', () => {
    const t = translator({ 'pt-BR': ['pt-PT'] });
    t.load('pt-PT', {
      'checkout.title': 'Finalizar compra',
      'cart.items': '{count, plural, one {# artigo} other {# artigos}}',
    });
    t.load('pt-BR', { 'checkout.title': 'Finalizar pedido' });
    expect(t.coverage('pt-BR')).toEqual({
      locale: 'pt-BR',
      total: 4,
      translated: 1,
      percent: 25,
      untranslated: ['cart.items', 'cart.total', 'greeting.hello'],
      viaFallback: ['cart.items'],
    });
    expect(t.coverage('pt-PT')).toMatchObject({ translated: 2, viaFallback: [] });
    expect(t.coverageReport().split('\n')).toEqual(['pt-BR    1/4  25%, 1 via fallback', 'pt-PT    2/4  50%']);
  });
});

describe('what already held still holds', () => {
  it('falls back to the default locale with English plurals', () => {
    const t = translator();
    t.load('de', { 'checkout.title': 'Kasse' });
    expect(t.t('de', 'checkout.title')).toBe('Kasse');
    expect(t.t('de', 'cart.items', { count: 1 })).toBe('1 item');
    expect(t.t('de', 'cart.items', { count: 0 })).toBe('Your cart is empty');
    expect(t.t('en', 'cart.items', { count: 2 })).toBe('2 items');
    expect(t.chain('de')).toEqual(['de', 'en']);
  });
});
