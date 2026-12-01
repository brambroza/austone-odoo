'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import * as admin from '@/lib/admin/store';
import type { CategoryTypeSetting } from '@/lib/admin/types';
import { audit } from '@/lib/auth/audit';
import { requireAdmin } from '@/lib/auth/session';
import { flash } from '@/lib/flash';
import { clearCatalogCache, getCatalog } from '@/lib/shop/catalog';
import { settingToStore } from '@/lib/shop/category-types';

const PAGE = '/admin/product-groups';
/** `type_<Odoo category id>` fields of the form; anything else in the form data is ignored. */
const FIELD = /^type_(\d{1,12})$/;

/** The page with an error message shown above the table. */
const errorUrl = (message: string) => `${PAGE}?error=${encodeURIComponent(message)}`;

/**
 * Saves the web product group of the categories the admin changed: each `type_<categoryId>` field
 * holds a family, `HIDDEN`, or '' (back to the family the category name gives). Only categories that
 * hold web-sellable products in Odoo are accepted. The catalog cache is dropped so the shop follows.
 */
export async function saveProductGroupsAction(formData: FormData) {
  const actor = await requireAdmin();
  const { categories = [] } = await getCatalog();
  const known = new Map(categories.map((c) => [String(c.id), c]));
  const changes: Record<string, CategoryTypeSetting | null> = {};
  const names: Record<string, string> = {};
  for (const [key, raw] of formData.entries()) {
    const id = FIELD.exec(key)?.[1];
    if (!id) continue;
    const category = known.get(id);
    if (!category) redirect(errorUrl('ไม่พบหมวดสินค้านี้ใน Odoo แล้ว กรุณาโหลดหน้าใหม่แล้วลองอีกครั้ง'));
    const value = settingToStore(typeof raw === 'string' ? raw : '', category.autoType);
    if (value === undefined) redirect(errorUrl(`หมวด ${category.name}: เลือกกลุ่มสินค้าไม่ถูกต้อง`));
    changes[id] = value;
    names[id] = category.name;
  }
  const count = Object.keys(changes).length;
  if (!count) {
    await flash('ไม่มีการเปลี่ยนแปลง', { type: 'info', icon: 'save' });
    redirect(PAGE);
  }
  await admin.setCategoryTypes(changes);
  clearCatalogCache();
  await audit(actor.id, 'productGroup.save', 'AdminState', 'main', { changes, names });
  revalidatePath('/admin', 'layout');
  revalidatePath('/shop', 'layout');
  revalidatePath('/tires', 'layout');
  revalidatePath('/');
  await flash('บันทึกกลุ่มสินค้าแล้ว', { icon: 'save', description: `${count} หมวด · ร้านเห็นการเปลี่ยนแปลงภายใน 5 นาที` });
  redirect(PAGE);
}
