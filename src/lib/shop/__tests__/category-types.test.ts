import { describe, expect, it } from 'vitest';
import {
  CATEGORY_SETTINGS, categoryBrand, categoryRows, classifyCategory, isCategorySetting, resolveCategory, sanitizeCategoryTypes, settingToStore, summarizeCategories,
} from '../category-types';
import { CORE_DEALER_TYPES, DEALER_TYPE_LABELS, DEALER_TYPES, isCoreDealerType } from '../types';

describe('dealer type lists', () => {
  it('has a label for every family and keeps "อื่นๆ" out of the core list', () => {
    expect(DEALER_TYPES).toEqual(['CAR', 'TRUCK', 'WHEEL', 'OTHER']);
    expect(Object.keys(DEALER_TYPE_LABELS).sort()).toEqual([...DEALER_TYPES].sort());
    expect(DEALER_TYPE_LABELS.OTHER).toBe('อื่นๆ');
    expect(CORE_DEALER_TYPES).toEqual(['CAR', 'TRUCK', 'WHEEL']);
    expect(isCoreDealerType('WHEEL')).toBe(true);
    expect(isCoreDealerType('OTHER')).toBe(false);
    expect(isCoreDealerType('BATTERY')).toBe(false);
  });
});

describe('isCategorySetting / sanitizeCategoryTypes', () => {
  it('accepts every family and HIDDEN, nothing else', () => {
    expect(CATEGORY_SETTINGS).toEqual(['CAR', 'TRUCK', 'WHEEL', 'OTHER', 'HIDDEN']);
    for (const value of CATEGORY_SETTINGS) expect(isCategorySetting(value)).toBe(true);
    for (const value of ['', 'MOTORCYCLE', 'other', null, undefined, 3, {}]) expect(isCategorySetting(value)).toBe(false);
  });

  it('drops entries with a bad id or an unknown choice', () => {
    expect(sanitizeCategoryTypes({ 21: 'OTHER', 22: 'HIDDEN', 23: 'BATTERY', abc: 'CAR', '-4': 'CAR', 24: null })).toEqual({ 21: 'OTHER', 22: 'HIDDEN' });
  });

  it('returns an empty map for anything that is not an object', () => {
    for (const input of [null, undefined, 'OTHER', 7, ['CAR'], true]) expect(sanitizeCategoryTypes(input)).toEqual({});
  });
});

describe('categoryBrand', () => {
  it('uses the last path segment before the first dash', () => {
    expect(categoryBrand('PD')).toBe('PD');
    expect(categoryBrand('All / Saleable / pd')).toBe('PD');
    expect(categoryBrand('acme-oil')).toBe('ACME');
    expect(categoryBrand('')).toBe('');
  });
});

describe('resolveCategory', () => {
  it('follows the name suffix when the admin chose nothing', () => {
    expect(resolveCategory(11, 'YK-PCR', {})).toEqual({ brand: 'YK', dealerType: 'CAR' });
    expect(resolveCategory(21, 'PD', {})).toBeNull();
    expect(resolveCategory(21, 'PD', { 99: 'OTHER' })).toBeNull();
  });

  it('puts a category without a known suffix into the chosen group', () => {
    expect(resolveCategory(21, 'PD', { 21: 'OTHER' })).toEqual({ brand: 'PD', dealerType: 'OTHER' });
    expect(resolveCategory(22, 'All / Goods', { 22: 'CAR' })).toEqual({ brand: 'GOODS', dealerType: 'CAR' });
  });

  it('lets the choice win over the name and keeps the brand from the name', () => {
    expect(resolveCategory(11, 'YK-PCR', { 11: 'TRUCK' })).toEqual({ brand: 'YK', dealerType: 'TRUCK' });
    expect(resolveCategory(11, 'YK-PCR', { 11: 'OTHER' })).toEqual({ brand: 'YK', dealerType: 'OTHER' });
  });

  it('hides a category the name would have shown', () => {
    expect(resolveCategory(11, 'YK-PCR', { 11: 'HIDDEN' })).toBeNull();
    expect(resolveCategory(21, 'PD', { 21: 'HIDDEN' })).toBeNull();
  });
});

describe('summarizeCategories', () => {
  it('counts products per category, keeps unknown names and sorts by name', () => {
    const rows = summarizeCategories([
      { categ_id: [12, 'YK-TBR'] }, { categ_id: [11, 'YK-PCR'] }, { categ_id: [21, 'PD'] }, { categ_id: [11, 'YK-PCR'] }, { categ_id: false }, { categ_id: [21, 'PD'] }, { categ_id: [21, 'PD'] },
    ]);
    expect(rows).toEqual([
      { id: 21, name: 'PD', productCount: 3, autoType: null },
      { id: 11, name: 'YK-PCR', productCount: 2, autoType: 'CAR' },
      { id: 12, name: 'YK-TBR', productCount: 1, autoType: 'TRUCK' },
    ]);
  });

  it('returns nothing for an empty product list', () => {
    expect(summarizeCategories([])).toEqual([]);
  });
});

describe('categoryRows', () => {
  const categories = [
    { id: 11, name: 'YK-PCR', productCount: 2, autoType: 'CAR' as const },
    { id: 21, name: 'PD', productCount: 3, autoType: null },
    { id: 22, name: 'Goods', productCount: 1, autoType: null },
  ];

  it('shows the saved choice, else the family from the name, else blank', () => {
    expect(categoryRows(categories, { 21: 'OTHER' }).map((r) => [r.name, r.value])).toEqual([['YK-PCR', 'CAR'], ['PD', 'OTHER'], ['Goods', '']]);
    expect(categoryRows(categories, { 11: 'HIDDEN' })[0].value).toBe('HIDDEN');
  });
});

describe('settingToStore', () => {
  it('drops the entry for a blank choice or the family the name already gives', () => {
    expect(settingToStore('', null)).toBeNull();
    expect(settingToStore('', 'CAR')).toBeNull();
    expect(settingToStore('CAR', 'CAR')).toBeNull();
  });

  it('stores a real override', () => {
    expect(settingToStore('OTHER', null)).toBe('OTHER');
    expect(settingToStore('TRUCK', 'CAR')).toBe('TRUCK');
    expect(settingToStore('HIDDEN', 'CAR')).toBe('HIDDEN');
  });

  it('rejects values that are not a choice', () => {
    expect(settingToStore('BATTERY', null)).toBeUndefined();
    expect(settingToStore('<script>', 'CAR')).toBeUndefined();
  });
});

describe('classifyCategory (unchanged naming rule)', () => {
  it('never classifies a name as OTHER on its own', () => {
    expect(classifyCategory('PD')).toBeNull();
    expect(classifyCategory('PD-OTHER')).toBeNull();
  });
});
