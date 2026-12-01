import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CategoryTypes } from '@/lib/admin/types';

const rpc = vi.hoisted(() => ({ odooSearchRead: vi.fn(), odooBaseUrl: vi.fn() }));
const settings = vi.hoisted(() => ({ getCategoryTypes: vi.fn() }));
vi.mock('@/lib/odoo/rpc', () => rpc);
vi.mock('@/lib/admin/store', () => settings);

const { getCatalog, clearCatalogCache, defaultQty, searchProducts } = await import('@/lib/shop/catalog');
const { findPublicProduct, listBrands, parseDealerType, publicProducts, publicSearch } = await import('@/lib/shop/public-catalog');
const { baseUnitLabel, productBaseUnit, unitsForProduct } = await import('@/lib/shop/units');
const { freightDiscountOf } = await import('@/lib/shop/freight');

/** Raw `product.product` row as the catalog loader reads it from Odoo. */
function raw(id: number, name: string, category: [number, string], unit: [number, string] = [1, 'Units']) {
  return { id, product_tmpl_id: [id, name], name, default_code: `C${id}`, list_price: 100 * id, categ_id: category, qty_available: 10, is_published: true, uom_id: unit, uom_ids: [], taxes_id: [] };
}

const PRODUCTS = [
  raw(1, 'ยาง 195/65R15 AL30', [11, 'YK-PCR']),
  raw(2, 'AUSTONE 11R22.5 AT115', [12, 'AT-TBR']),
  raw(3, 'น้ำยาเคลือบยาง 500ml', [21, 'PD'], [7, 'ขวด']),
  raw(4, 'จุ๊บลมยาง', [21, 'PD'], [8, 'กล่อง']),
  raw(5, 'ค่าบริการ', [22, 'Goods']),
];

/** Loads a fresh catalog with the given admin choices. */
async function load(categoryTypes: CategoryTypes) {
  clearCatalogCache();
  settings.getCategoryTypes.mockResolvedValue(categoryTypes);
  return getCatalog();
}

beforeEach(() => {
  vi.resetAllMocks();
  rpc.odooBaseUrl.mockResolvedValue('https://odoo.test');
  rpc.odooSearchRead.mockImplementation(async (model: string) => (model === 'product.product' ? PRODUCTS : []));
});

describe('catalog with product-group settings', () => {
  it('drops categories outside the naming rule until an admin picks a group', async () => {
    const catalog = await load({});
    expect(catalog.products.map((p) => p.id)).toEqual([1, 2]);
  });

  it('shows a category put under "อื่นๆ", with the Odoo unit of each product', async () => {
    const catalog = await load({ 21: 'OTHER' });
    const other = catalog.products.filter((p) => p.dealerType === 'OTHER');
    expect(other.map((p) => [p.id, p.brand, p.categoryName, p.baseUnit])).toEqual([[3, 'PD', 'PD', 'ขวด'], [4, 'PD', 'PD', 'กล่อง']]);
    expect(other[0].units).toEqual([{ id: 7, name: 'ขวด', factor: 1 }]);
    expect(catalog.products.find((p) => p.id === 1)?.baseUnit).toBe('เส้น');
  });

  it('moves or hides a category the name would have grouped', async () => {
    const catalog = await load({ 11: 'HIDDEN', 12: 'CAR' });
    expect(catalog.products.map((p) => [p.id, p.dealerType])).toEqual([[2, 'CAR']]);
  });

  it('lists every category with web products for the admin page, grouped or not', async () => {
    const catalog = await load({ 21: 'OTHER' });
    expect(catalog.categories).toEqual([
      { id: 12, name: 'AT-TBR', productCount: 1, autoType: 'TRUCK' },
      { id: 22, name: 'Goods', productCount: 1, autoType: null },
      { id: 21, name: 'PD', productCount: 2, autoType: null },
      { id: 11, name: 'YK-PCR', productCount: 1, autoType: 'CAR' },
    ]);
  });

  it('still loads tyres and wheels when the settings cannot be read', async () => {
    clearCatalogCache();
    settings.getCategoryTypes.mockRejectedValue(new Error('db down'));
    const catalog = await getCatalog();
    expect(catalog.products.map((p) => p.id)).toEqual([1, 2]);
  });

  it('only shows "อื่นๆ" to dealers allowed to buy it', async () => {
    const catalog = await load({ 21: 'OTHER' });
    expect(searchProducts(catalog, { types: ['CAR', 'TRUCK', 'WHEEL'] }).map((p) => p.id)).toEqual([1, 2]);
    expect(searchProducts(catalog, { types: ['CAR', 'OTHER'] }).map((p) => p.id)).toEqual([1, 3, 4]);
    expect(searchProducts(catalog, { types: ['CAR', 'OTHER'], type: 'OTHER' }).map((p) => p.id)).toEqual([3, 4]);
  });
});

describe('public pages never show "อื่นๆ"', () => {
  it('filters search, brands and product lookups', async () => {
    const catalog = await load({ 21: 'OTHER' });
    expect(publicProducts(catalog).map((p) => p.id)).toEqual([1, 2]);
    expect(publicSearch(catalog, {}).map((p) => p.id).sort()).toEqual([1, 2]);
    expect(publicSearch(catalog, { type: 'OTHER' }).map((p) => p.id).sort()).toEqual([1, 2]);
    expect(listBrands(catalog).map((b) => b.brand).sort()).toEqual(['AT', 'YK']);
    expect(findPublicProduct(catalog, 3)).toBeUndefined();
    expect(findPublicProduct(catalog, 1)?.id).toBe(1);
    expect(parseDealerType('OTHER')).toBeUndefined();
    expect(parseDealerType('CAR')).toBe('CAR');
  });
});

describe('units, quantity and freight of "อื่นๆ"', () => {
  it('uses the Odoo unit name, falling back to ชิ้น', () => {
    expect(baseUnitLabel('OTHER')).toBe('ชิ้น');
    expect(productBaseUnit('OTHER', 'ลิตร')).toBe('ลิตร');
    expect(productBaseUnit('OTHER', '  ')).toBe('ชิ้น');
    expect(productBaseUnit('OTHER', null)).toBe('ชิ้น');
  });

  it('keeps the family label for tyres and wheels whatever Odoo calls the unit', () => {
    expect(productBaseUnit('CAR', 'Units')).toBe('เส้น');
    expect(productBaseUnit('WHEEL', 'Units')).toBe('วง');
    expect(unitsForProduct('TRUCK', 1, [], new Map())).toEqual([{ id: 1, name: 'เส้น', factor: 1 }]);
    expect(unitsForProduct('OTHER', 7, [], new Map(), 'ขวด')).toEqual([{ id: 7, name: 'ขวด', factor: 1 }]);
  });

  it('starts at one unit and gets no freight discount', () => {
    expect(defaultQty('OTHER')).toBe(1);
    expect(freightDiscountOf({ CAR: 80, TRUCK: 150, WHEEL: 100 }, { dealerType: 'OTHER', units: [] }, 5, null, 10_000)).toBe(0);
  });
});
