import Link from 'next/link';
import { ProductGroupForm } from '@/components/admin/product-group-form';
import * as admin from '@/lib/admin/store';
import { requireAdmin } from '@/lib/auth/session';
import { getCatalog } from '@/lib/shop/catalog';
import { categoryRows } from '@/lib/shop/category-types';
import { DEALER_TYPE_LABELS } from '@/lib/shop/types';
import { saveProductGroupsAction } from '../product-group-actions';

/**
 * Product groups: which web family (ยางรถยนต์ / ยางรถบรรทุก / กระทะล้อ / อื่นๆ) each Odoo product
 * category belongs to. Categories named `BRAND-PCR|TBR|WH` are grouped by their name; any other
 * category stays off the web until an admin picks a group here.
 */
export default async function ProductGroupsPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  await requireAdmin();
  const params = await searchParams;
  // Settings are read fresh (not from the cached catalog) so the page always shows what was just saved.
  const [catalog, settings] = await Promise.all([getCatalog(), admin.getCategoryTypes()]);
  const rows = categoryRows(catalog.categories ?? [], settings);
  const formKey = rows.map((r) => `${r.id}:${r.value}`).join(',');

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-2xl font-bold">กลุ่มสินค้า</h1>
        <p className="text-sm text-muted-foreground">เลือกว่าหมวดสินค้าใน Odoo แต่ละหมวดอยู่กลุ่มไหนบนเว็บ · หมวดที่ยังไม่ได้ตั้งกลุ่มจะไม่แสดงในร้าน</p>
      </div>
      {params.error && <p className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">{params.error}</p>}

      <ProductGroupForm key={formKey} rows={rows} action={saveProductGroupsAction} />

      <div className="space-y-1 text-xs text-muted-foreground">
        <p>หมวดที่ตั้งชื่อแบบ <code>ยี่ห้อ-PCR</code>, <code>ยี่ห้อ-TBR</code> หรือ <code>ยี่ห้อ-WH</code> ระบบจัดกลุ่มให้อัตโนมัติ · หมวดชื่ออื่น เช่น PD ต้องเลือกกลุ่มที่นี่ก่อน สินค้าจึงจะแสดงในร้าน · แสดงเฉพาะหมวดที่มีสินค้าเผยแพร่บนเว็บ</p>
        <p>
          กลุ่ม “{DEALER_TYPE_LABELS.OTHER}” ร้านจะเห็นเมื่อติ๊ก “{DEALER_TYPE_LABELS.OTHER}” ในประเภทสินค้าของร้านที่หน้า{' '}
          <Link href="/admin/dealers" className="text-primary-ink underline">ดีลเลอร์</Link>
          {' '}· ใช้กลุ่มราคาหลักของร้านและหน่วยนับตาม Odoo · ไม่แสดงบนหน้าเว็บสาธารณะ
        </p>
      </div>
    </div>
  );
}
