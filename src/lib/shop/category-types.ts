/**
 * Which web product group an Odoo product category belongs to.
 * By default the category name decides (`YK-PCR` → car tyres); an admin can override that per
 * category at /admin/product-groups, e.g. put `PD` under "อื่นๆ" or hide a category.
 * A category with neither a recognised name nor a choice stays off the web.
 * Pure functions shared by the catalog loader, the admin page, its action and tests.
 */
import type { CategoryTypeSetting, CategoryTypes } from '@/lib/admin/types';
import { DEALER_TYPES, type DealerType } from './types';

const SUFFIX_TO_TYPE: Record<string, DealerType> = { PCR: 'CAR', TBR: 'TRUCK', WH: 'WHEEL' };

/** Every value the admin can pick for a category, in display order. */
export const CATEGORY_SETTINGS: readonly CategoryTypeSetting[] = [...DEALER_TYPES, 'HIDDEN'];

/** Splits an Odoo category name like `YK-PCR` into brand code and dealer type. */
export function classifyCategory(categoryName: string): { brand: string; dealerType: DealerType } | null {
  const [brand, suffix] = categoryName.toUpperCase().split('-');
  const dealerType = suffix ? SUFFIX_TO_TYPE[suffix] : undefined;
  return dealerType ? { brand, dealerType } : null;
}

/** True when `value` is one of the choices an admin can save for a category. */
export function isCategorySetting(value: unknown): value is CategoryTypeSetting {
  return CATEGORY_SETTINGS.includes(value as CategoryTypeSetting);
}

/** Keeps only `categoryId → choice` pairs with a numeric id and a known choice (stored JSON is untrusted). */
export function sanitizeCategoryTypes(input: unknown): CategoryTypes {
  const out: CategoryTypes = {};
  if (!input || typeof input !== 'object' || Array.isArray(input)) return out;
  for (const [id, value] of Object.entries(input)) {
    if (/^\d{1,12}$/.test(id) && isCategorySetting(value)) out[id] = value;
  }
  return out;
}

/** Brand code of a category that does not follow the naming rule: `All / PD` → `PD`, `ACME-OIL` → `ACME`. */
export function categoryBrand(categoryName: string): string {
  const segment = categoryName.split('/').map((s) => s.trim()).filter(Boolean).at(-1) ?? '';
  return segment.toUpperCase().split('-')[0].trim();
}

/**
 * Brand and family of a category on the web, or null when it is not sold there.
 * The admin's choice wins over the name; `HIDDEN` removes a category the name would have shown.
 */
export function resolveCategory(categoryId: number, categoryName: string, settings: CategoryTypes): { brand: string; dealerType: DealerType } | null {
  const auto = classifyCategory(categoryName);
  const saved = settings[String(categoryId)];
  if (saved === 'HIDDEN') return null;
  if (saved) return { brand: auto?.brand ?? categoryBrand(categoryName), dealerType: saved };
  return auto;
}

/** One Odoo category holding web-sellable products, before the admin's choice is applied. */
export type CatalogCategory = {
  id: number;
  name: string;
  /** Sellable, published products in this category. */
  productCount: number;
  /** Family read from the name suffix, or null when the name does not follow the rule. */
  autoType: DealerType | null;
};

/** Counts web-sellable products per Odoo category, sorted by name. */
export function summarizeCategories(products: readonly { categ_id: [number, string] | false }[]): CatalogCategory[] {
  const byId = new Map<number, CatalogCategory>();
  for (const { categ_id: category } of products) {
    if (!category) continue;
    const existing = byId.get(category[0]);
    if (existing) existing.productCount += 1;
    else byId.set(category[0], { id: category[0], name: category[1], productCount: 1, autoType: classifyCategory(category[1])?.dealerType ?? null });
  }
  return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** A category row of the admin page: `value` is the group in effect, '' when none (not shown on the web). */
export type CategoryRow = CatalogCategory & { value: CategoryTypeSetting | '' };

/** Applies the admin's choices to the categories: saved choice, else the family from the name, else ''. */
export function categoryRows(categories: readonly CatalogCategory[], settings: CategoryTypes): CategoryRow[] {
  return categories.map((c) => ({ ...c, value: settings[String(c.id)] ?? c.autoType ?? '' }));
}

/**
 * What to store for a category when the admin picks `value`: null (drop the entry) for a blank
 * choice or one equal to the family the name already gives, else the choice itself.
 * Returns undefined for a value that is not a valid choice.
 */
export function settingToStore(value: string, autoType: DealerType | null): CategoryTypeSetting | null | undefined {
  if (value === '' || value === autoType) return null;
  return isCategorySetting(value) ? value : undefined;
}
