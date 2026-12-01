'use client';

import { useState } from 'react';
import { useFormStatus } from 'react-dom';
import { AlertTriangle, Check, Loader2, Minus, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { EmptyRow, TableCard } from '@/components/admin/list-kit';
import type { CategoryTypeSetting } from '@/lib/admin/types';
import type { CategoryRow } from '@/lib/shop/category-types';
import { DEALER_TYPE_LABELS, DEALER_TYPES } from '@/lib/shop/types';
import { cn } from '@/lib/utils';

/** Filter chips above the table: everything, categories without a group, one family, or hidden ones. */
type Filter = 'ALL' | 'UNSET' | CategoryTypeSetting;

const HIDDEN_LABEL = 'ไม่แสดงในร้าน';
const FILTERS: { key: Filter; label: string }[] = [
  { key: 'ALL', label: 'ทั้งหมด' },
  { key: 'UNSET', label: 'ยังไม่ตั้งกลุ่ม' },
  ...DEALER_TYPES.map((type) => ({ key: type as Filter, label: DEALER_TYPE_LABELS[type] })),
  { key: 'HIDDEN', label: HIDDEN_LABEL },
];

/** True when a category with this value belongs under the filter chip. */
function matchesFilter(value: string, filter: Filter): boolean {
  if (filter === 'ALL') return true;
  return filter === 'UNSET' ? value === '' : value === filter;
}

/**
 * Table of Odoo categories with a "กลุ่มบนเว็บ" select per row. Edits stay in the browser until
 * "บันทึก": only the changed categories are posted (as `type_<categoryId>`), so filtering or searching
 * never drops an unsaved choice. The parent re-mounts it (via `key`) after a save.
 */
export function ProductGroupForm({ rows, action }: { rows: CategoryRow[]; action: (formData: FormData) => Promise<void> }) {
  const [values, setValues] = useState<Record<number, string>>(() => Object.fromEntries(rows.map((r) => [r.id, r.value])));
  const [filter, setFilter] = useState<Filter>('ALL');
  const [query, setQuery] = useState('');

  const current = rows.map((row) => ({ ...row, selected: values[row.id] ?? row.value, dirty: (values[row.id] ?? row.value) !== row.value }));
  const dirty = current.filter((r) => r.dirty);
  const unset = current.filter((r) => r.selected === '');
  const needle = query.trim().toLowerCase();
  const visible = current.filter((r) => matchesFilter(r.selected, filter) && (!needle || r.name.toLowerCase().includes(needle)));

  return (
    <form action={action} className="space-y-4">
      {dirty.map((r) => <input key={r.id} type="hidden" name={`type_${r.id}`} value={r.selected} />)}

      {unset.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg bg-amber-500/15 px-3 py-2 text-sm text-amber-900 dark:text-amber-200">
          <AlertTriangle className="size-4 shrink-0" aria-hidden />
          <span className="min-w-0 flex-1 basis-64">
            มี {unset.length} หมวดจาก Odoo ที่ยังไม่ได้ตั้งกลุ่ม · สินค้า {unset.reduce((sum, r) => sum + r.productCount, 0).toLocaleString('th-TH')} รายการยังไม่แสดงในร้าน
          </span>
          <Button type="button" size="sm" variant="outline" onClick={() => setFilter('UNSET')}>ดูหมวดที่ยังไม่ตั้ง</Button>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {FILTERS.map(({ key, label }) => (
          <button key={key} type="button" aria-pressed={filter === key} onClick={() => setFilter(key)}
            className={cn('rounded-full border px-3 py-1 text-xs font-medium', filter === key ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-card hover:bg-muted')}>
            {label} <span className="tabular-nums opacity-70">{current.filter((r) => matchesFilter(r.selected, key)).length}</span>
          </button>
        ))}
        <div className="relative w-full sm:ml-auto sm:w-64">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="ค้นชื่อหมวด" aria-label="ค้นชื่อหมวด" className="h-9 w-full pl-8" />
        </div>
      </div>

      <TableCard>
        <Table>
          <TableHeader className="bg-muted/50">
            <TableRow>
              <TableHead>หมวดใน Odoo</TableHead>
              <TableHead className="text-right">สินค้า</TableHead>
              <TableHead>กลุ่มบนเว็บ</TableHead>
              <TableHead>ที่มา</TableHead>
              <TableHead>สถานะในร้าน</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {visible.length === 0 && <EmptyRow colSpan={5}>{rows.length === 0 ? 'ยังไม่มีสินค้าที่เผยแพร่บนเว็บใน Odoo' : 'ไม่พบหมวดตามตัวกรอง'}</EmptyRow>}
            {visible.map((r) => {
              const isUnset = r.selected === '';
              const isHidden = r.selected === 'HIDDEN';
              return (
                <TableRow key={r.id} className={cn(isUnset && 'bg-amber-500/5')}>
                  <TableCell data-label="หมวดใน Odoo" className="whitespace-normal">
                    <span className="font-mono font-semibold">{r.name}</span>
                    {r.dirty && <span className="ml-2 rounded-full bg-primary/25 px-2 py-0.5 text-[11px] font-semibold">ยังไม่บันทึก</span>}
                  </TableCell>
                  <TableCell data-label="สินค้า" className="text-right tabular-nums">{r.productCount.toLocaleString('th-TH')}</TableCell>
                  <TableCell data-label="กลุ่มบนเว็บ">
                    <select value={r.selected} aria-label={`กลุ่มบนเว็บของหมวด ${r.name}`}
                      onChange={(e) => setValues((prev) => ({ ...prev, [r.id]: e.target.value }))}
                      className={cn('h-9 w-full min-w-40 rounded-lg border bg-background px-2 text-sm', isUnset ? 'border-amber-600' : 'border-border')}>
                      <option value="">— เลือกกลุ่ม —</option>
                      {DEALER_TYPES.map((type) => <option key={type} value={type}>{DEALER_TYPE_LABELS[type]}</option>)}
                      <option value="HIDDEN">{HIDDEN_LABEL}</option>
                    </select>
                  </TableCell>
                  <TableCell data-label="ที่มา" className="text-xs">
                    {isUnset ? <span className="text-muted-foreground">ระบบจัดกลุ่มไม่ได้</span>
                      : r.selected === r.autoType ? <span className="rounded-full bg-muted px-2 py-0.5 text-muted-foreground">อัตโนมัติจากชื่อหมวด</span>
                        : <span className="rounded-full bg-primary/25 px-2 py-0.5 font-semibold">ตั้งเอง</span>}
                  </TableCell>
                  <TableCell data-label="สถานะในร้าน" className="text-sm">
                    {isUnset ? <span className="inline-flex items-center gap-1.5 font-semibold text-amber-800 dark:text-amber-300"><AlertTriangle className="size-4" aria-hidden />ยังไม่ตั้งกลุ่ม · ไม่แสดง</span>
                      : isHidden ? <span className="inline-flex items-center gap-1.5 text-muted-foreground"><Minus className="size-4" aria-hidden />{HIDDEN_LABEL}</span>
                        : <span className="inline-flex items-center gap-1.5 font-medium text-emerald-700 dark:text-emerald-400"><Check className="size-4" aria-hidden />แสดงในร้าน</span>}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </TableCard>

      {dirty.length > 0 && (
        <div className="sticky bottom-4 z-10 flex flex-wrap items-center justify-between gap-3 rounded-xl bg-foreground px-4 py-3 text-sm text-background shadow-lg">
          <span>มีการเปลี่ยนแปลง {dirty.length} หมวด ยังไม่ได้บันทึก</span>
          <span className="flex gap-2">
            <button type="button" onClick={() => setValues(Object.fromEntries(rows.map((r) => [r.id, r.value])))}
              className="h-9 rounded-lg border border-background/40 px-3 font-medium hover:bg-background/10">ยกเลิก</button>
            <SaveButton />
          </span>
        </div>
      )}
    </form>
  );
}

/** Submit button of the save bar; shows a spinner while the server action runs. */
function SaveButton() {
  const { pending } = useFormStatus();
  return (
    <button type="submit" disabled={pending} aria-busy={pending}
      className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-primary px-4 font-semibold text-primary-foreground disabled:opacity-70">
      {pending && <Loader2 className="size-4 animate-spin" aria-hidden />}
      {pending ? 'กำลังบันทึก' : 'บันทึก'}
    </button>
  );
}
