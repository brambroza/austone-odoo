import { Fragment, type ReactNode } from 'react';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { AlertTriangle, CalendarDays, Calculator, CheckCircle2, Download, FileText, RefreshCw, Send, Trash2, Undo2, Wallet } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { CommissionHeader, NoSource, Notice } from '@/components/admin/commission-header';
import { StepTable } from '@/components/admin/commission-statement';
import { IconSubmit } from '@/components/admin/icon-submit';
import { PendingSubmit } from '@/components/admin/pending-submit';
import { EmptyRow, TableCard } from '@/components/admin/list-kit';
import { UrlDrawer } from '@/components/admin/url-drawer';
import { can } from '@/lib/auth/permissions';
import type { Role } from '@/lib/auth/roles';
import { requirePermission } from '@/lib/auth/session';
import { findUserById } from '@/lib/auth/users';
import { blockingIssues, excludedReasonOf, rateLabel } from '@/lib/commission/calc';
import { commissionContext, ctxQuery } from '@/lib/commission/context';
import { isPeriod, periodDates, periodLabel, shiftPeriod, thaiDay, type PeriodCalendar } from '@/lib/commission/period';
import { lineFormula, rateChoices, type LineFormula, type RateChoice } from '@/lib/commission/explain';
import { commissionByInvoice, insertLinkedDocs, invoiceKeyOf, receiptsPaying, type InvoiceCommissionRow, type LinkedRow } from '@/lib/commission/report';
import { targetNote } from '@/lib/commission/target-mode';
import { getRun, listAdjustments, listLedger, listLinkedDocs, listRates, listReps, listSaleOrders } from '@/lib/commission/repo';
import { BONUS_BASE_LABELS, BONUS_DOC_LABELS, EXCLUDED_LABELS, isSalesBase, OWNER_FROM_LABELS, PAYMENT_KIND_LABELS, RUN_STATUS_LABELS, RUN_STATUS_TONE, type CommissionRate, type RepResult, type RunResults } from '@/lib/commission/types';
import { baht } from '@/lib/shop/catalog';
import { cn } from '@/lib/utils';
import { addAdjustmentAction, calculateAction, deleteAdjustmentAction, deleteInvoiceRateAction, runStepAction, saveInvoiceRateAction, savePeriodDatesAction, syncPeriodAction } from '../../actions';
import { DatePicker } from '@/components/ui/date-picker';

type Search = { source?: string; rep?: string; show?: string; view?: string; inv?: string; fx?: string; so?: string; saved?: string; error?: string };
const fmt = new Intl.DateTimeFormat('th-TH', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Bangkok' });

/**
 * One period's commission run: pull from Odoo, calculate, review per rep (drill down to every
 * invoice line with the rate, special-price % and overdue step used), adjust with a reason,
 * submit, approve by another person (locks the run), mark paid, export.
 */
export default async function CommissionRunPage({ params, searchParams }: { params: Promise<{ period: string }>; searchParams: Promise<Search> }) {
  const user = await requirePermission('commission.view');
  const [{ period }, sp] = await Promise.all([params, searchParams]);
  if (!isPeriod(period)) notFound();
  const ctx = await commissionContext({ source: sp.source, period });
  const source = ctx.source;
  const path = `/admin/commission/runs/${period}`;
  if (!source) return <div className="space-y-4"><CommissionHeader ctx={ctx} path={path} title="รอบค่าคอม" /><NoSource /></div>;

  const role = user.role as Role;
  const [run, reps] = await Promise.all([getRun(source.id, period), listReps(source.id)]);
  const [adjustments, ledger, submittedBy, approvedBy, liveRates, linkedDocs] = await Promise.all([
    run ? listAdjustments(run.id) : Promise.resolve([]),
    sp.rep ? listLedger(source.id, period) : Promise.resolve([]),
    run?.submittedById ? findUserById(run.submittedById) : null,
    run?.approvedById ? findUserById(run.approvedById) : null,
    sp.rep && (!run?.snapshot?.rates || sp.inv) ? listRates(source.id) : Promise.resolve([]),
    sp.rep ? listLinkedDocs(source.id, period) : Promise.resolve([]),
  ]);
  // Sale orders behind a rep's incentive: those the run was calculated with, else the last pull.
  const repOrders = sp.rep && (run?.snapshot?.saleOrders || isSalesBase(source.bonusBase)) ? (run?.snapshot?.saleOrders ?? await listSaleOrders(source.id, period)).filter((o) => o.odooUserId === Number(sp.rep)) : [];
  const results = run?.results ?? null;
  const status = run?.status ?? 'DRAFT';
  const hidden = (<><input type="hidden" name="source" value={source.id} /><input type="hidden" name="period" value={period} /></>);
  const blocking = results ? blockingIssues(results) : [];
  const issueCounts = new Map<string, number>();
  for (const i of results?.issues ?? []) issueCounts.set(i.message, (issueCounts.get(i.message) ?? 0) + 1);
  const repName = new Map(reps.map((r) => [r.odooUserId, r.name]));
  const drillRep = sp.rep ? Number(sp.rep) : null;
  const lineResults = new Map((results?.lines ?? []).map((l) => [l.lineKey, l]));
  const repLines = drillRep !== null ? ledger.filter((l) => l.odooUserId === drillRep) : [];
  const show = sp.show === 'counted' || sp.show === 'excluded' ? sp.show : 'all';
  const view = sp.view === 'line' ? 'line' : 'invoice';
  // Formula of each line: hidden unless asked for (`fx=1`).
  const showFormula = sp.fx === '1';
  const shownLines = repLines.filter((l) => show === 'all' || (excludedReasonOf(l, lineResults.get(l.lineKey)) === null) === (show === 'counted'));
  const drillLines = sp.inv ? shownLines.filter((l) => String(l.invoiceId) === sp.inv) : shownLines;
  const drillInvoices = view === 'invoice' ? commissionByInvoice(shownLines, lineResults) : [];
  // Invoices Odoo shows on the rep's receipts that the cash did not pay (closed by credit notes): reference
  // rows, no commission. Credit notes stay in their own section below, with the receipt they went through.
  const linkedInvoices = linkedDocs.filter((d) => d.moveType === 'out_invoice');
  const drillRows = view === 'invoice' && show === 'all' ? insertLinkedDocs(drillInvoices, (r) => r.receipts, linkedInvoices, (doc) => receiptsPaying(ledger, doc)) : drillInvoices;
  const receiptsOfCredit = new Map<number, string[]>();
  for (const d of linkedDocs) {
    if (d.moveType !== 'out_refund') continue;
    const list = receiptsOfCredit.get(d.moveId) ?? [];
    if (!list.includes(d.receiptName)) list.push(d.receiptName);
    receiptsOfCredit.set(d.moveId, list);
  }
  // How each line's commission was worked out, with the rates the run was calculated with.
  const rates = run?.snapshot?.rates ?? liveRates;
  const formulaOf = (l: (typeof repLines)[number]) => lineFormula(l, lineResults.get(l.lineKey), rates);
  const formulasByInvoice = new Map<string, { product: string; formula: LineFormula }[]>();
  if (view === 'invoice' && showFormula) for (const l of shownLines) {
    const list = formulasByInvoice.get(invoiceKeyOf(l)) ?? [];
    list.push({ product: l.productName ?? 'ไม่ใช่บรรทัดสินค้า', formula: formulaOf(l) });
    formulasByInvoice.set(invoiceKeyOf(l), list);
  }
  const drillHref = (extra: Record<string, string | undefined>) => `${path}?${ctxQuery(ctx, { rep: String(drillRep), show: show === 'all' ? undefined : show, view: view === 'invoice' ? undefined : view, fx: showFormula ? '1' : undefined, inv: sp.inv, ...extra })}`;
  const drillCredits = drillRep !== null ? (results?.credits ?? []).filter((c) => c.odooUserId === drillRep) : [];
  const drillResult = drillRep !== null ? results?.reps.find((r) => r.odooUserId === drillRep) : undefined;
  const close = `${path}?${ctxQuery(ctx)}`;
  const dates = periodDates(ctx.calendar, period);
  const step = (name: string, label: string, icon: ReactNode, variant: 'default' | 'outline' = 'default') => (
    <form action={runStepAction}>{hidden}<input type="hidden" name="step" value={name} />
      <Button type="submit" size="sm" variant={variant}>{icon} {label}</Button>
    </form>
  );

  return (
    <div className="space-y-4">
      <CommissionHeader ctx={ctx} path={path} title={`รอบค่าคอม ${periodLabel(period, ctx.calendar)}`}
        description={<>จ่าย {thaiDay(dates.payDate)} · <Badge variant="outline" className={`border-transparent ${RUN_STATUS_TONE[status]}`}>{RUN_STATUS_LABELS[status]}</Badge></>}
        actions={results && (
          <>
            <Button size="sm" variant="outline" nativeButton={false} render={<Link href={`${path}/statement?${ctxQuery(ctx)}`} />}><FileText /> ใบสรุปรายคน</Button>
            <Button size="sm" variant="outline" nativeButton={false} render={<a href={`/api/admin/commission/export?${ctxQuery(ctx, { kind: 'statement' })}`} />}><Download /> ใบสรุป Excel</Button>
            <Button size="sm" variant="outline" nativeButton={false} render={<a href={`/api/admin/commission/export?${ctxQuery(ctx, { kind: 'run' })}`} />}><Download /> สรุปต่อคน</Button>
            <Button size="sm" variant="outline" nativeButton={false} render={<a href={`/api/admin/commission/export?${ctxQuery(ctx, { kind: 'run-invoices' })}`} />}><Download /> รายใบแจ้งหนี้</Button>
            <Button size="sm" variant="outline" nativeButton={false} render={<a href={`/api/admin/commission/export?${ctxQuery(ctx, { kind: 'run-lines' })}`} />}><Download /> รายบรรทัด</Button>
          </>
        )} />
      <Notice saved={sp.saved} error={sp.error} />

      <section className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-card p-3 text-sm">
        {status === 'DRAFT' && can(role, 'commission.run') && (
          <>
            <form action={syncPeriodAction}>{hidden}<PendingSubmit progress={{ source: source.id, period }} icon={<RefreshCw />} label="1. ดึงข้อมูลจาก Odoo" pendingLabel="กำลังดึงข้อมูลจาก Odoo…" hint="ดึงข้อมูลจาก Odoo อาจใช้เวลาหลายนาที กรุณาอย่าปิดหรือรีเฟรชหน้านี้" /></form>
            <form action={calculateAction}>{hidden}<PendingSubmit progress={{ source: source.id, period }} icon={<Calculator />} label="2. คำนวณ" pendingLabel="กำลังคำนวณค่าคอม…" disabled={!run?.syncedAt} hint="กำลังคำนวณค่าคอมทุกคนในรอบนี้ กรุณาอย่าปิดหรือรีเฟรชหน้านี้" /></form>
            {step('submit', '3. ส่งอนุมัติ', <Send />)}
          </>
        )}
        {status === 'PENDING_APPROVAL' && can(role, 'commission.approve') && (
          <>
            {run?.submittedById === user.id
              ? <span className="text-amber-700">คุณเป็นผู้ส่ง ให้ผู้อนุมัติคนอื่นเข้าสู่ระบบเพื่ออนุมัติ</span>
              : step('approve', 'อนุมัติ (ล็อกรอบ)', <CheckCircle2 />)}
            {step('reject', 'ตีกลับเป็นร่าง', <Undo2 />, 'outline')}
          </>
        )}
        {status === 'APPROVED' && can(role, 'commission.approve') && step('paid', 'บันทึกว่าจ่ายแล้ว', <Wallet />)}
        <span className="ml-auto text-xs text-muted-foreground">
          {run?.syncedAt ? `ดึงข้อมูล ${fmt.format(run.syncedAt)}` : 'ยังไม่ได้ดึงข้อมูล'}{run?.calculatedAt ? ` · คำนวณ ${fmt.format(run.calculatedAt)}` : ''}
          {submittedBy ? ` · ส่งโดย ${submittedBy.name}` : ''}{approvedBy ? ` · อนุมัติโดย ${approvedBy.name} ${run?.approvedAt ? fmt.format(run.approvedAt) : ''}` : ''}
        </span>
      </section>
      {run?.syncedAt && run.calculatedAt === null && status === 'DRAFT' && <p className="text-sm text-amber-700">ข้อมูลเปลี่ยนหลังคำนวณครั้งก่อน กด “คำนวณ” ใหม่</p>}
      {run?.syncedAt && datesChangedSince(ctx.calendar, period, run.syncedAt) && status !== 'APPROVED' && status !== 'PAID' && (
        <p className="text-sm text-amber-700">ช่วงวันของรอบเปลี่ยนหลังดึงข้อมูลครั้งก่อน กด “1. ดึงข้อมูลจาก Odoo” ใหม่</p>
      )}
      <PeriodDatesCard calendar={ctx.calendar} period={period} hidden={hidden} canEdit={can(role, 'commission.run') && status !== 'PAID'} endLocked={status === 'APPROVED' || status === 'PAID'} />

      {results && (
        <>
          <RunSummary results={results} />

          {issueCounts.size > 0 && (
            <details className="rounded-xl border border-amber-300 bg-amber-500/5 p-3 text-sm" open={blocking.length > 0}>
              <summary className="flex cursor-pointer items-center gap-2 font-medium text-amber-800"><AlertTriangle className="size-4" /> รายการตรวจสอบ ({results.issues.length})</summary>
              <ul className="mt-2 space-y-1">
                {[...issueCounts.entries()].map(([message, count]) => <li key={message} className={cn(message.startsWith('ยังไม่ได้ตั้งเงินเดือน') && 'font-semibold text-destructive')}>{message}{count > 1 ? ` × ${count}` : ''}</li>)}
              </ul>
              <Link href={`/admin/commission/collections?${ctxQuery(ctx, { issues: '1' })}`} className="mt-2 inline-block text-xs text-primary-ink underline">ดูรายการเงินเข้าที่ต้องตรวจ</Link>
            </details>
          )}

          <TableCard>
            <Table>
              <TableHeader className="bg-muted/50">
                <TableRow>
                  <TableHead>พนักงานขาย</TableHead>
                  <TableHead className="text-right">ยอดเก็บ ก่อน VAT</TableHead>
                  <TableHead>ไม่นำมาคิด เพราะ</TableHead>
                  <TableHead className="text-right">เป้า</TableHead>
                  <TableHead className="text-right">ค่าคอม</TableHead>
                  <TableHead className="text-right">หัก / ปรับ</TableHead>
                  <TableHead className="text-right">จ่ายจริง</TableHead>
                  <TableHead className="text-right">CN รอบนี้ (ไม่หัก)</TableHead>
                  <TableHead className="w-10" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {results.reps.length === 0 && <EmptyRow colSpan={9}>ไม่มีพนักงานที่มียอดในรอบนี้</EmptyRow>}
                {results.reps.map((r) => {
                  const drill = (extra: Record<string, string> = {}) => `${path}?${ctxQuery(ctx, { rep: String(r.odooUserId), ...extra })}`;
                  const excludedBase = (r.excluded ?? []).reduce((sum, e) => sum + e.base, 0);
                  return (
                    <TableRow key={r.odooUserId}>
                      <TableCell data-label="พนักงานขาย"><Link href={drill()} scroll={false} className="font-medium text-primary-ink hover:underline">{r.repName}</Link><span className="block text-xs text-muted-foreground">{r.lines} บรรทัด · กดเพื่อดูรายใบแจ้งหนี้</span></TableCell>
                      <TableCell data-label="ยอดเก็บ" className="text-right tabular-nums">
                        <Link href={drill()} scroll={false} title="ดูว่ามาจากใบแจ้งหนี้ใบไหน" className="hover:underline">{baht(r.base)}</Link>
                        {r.counted !== undefined && <span className="block text-xs text-emerald-700">นำมาคิด {baht(r.counted)}</span>}
                        {r.creditNoteDeductedBase ? <span className="block text-xs text-destructive">หัก CN {baht(-r.creditNoteDeductedBase)}</span> : null}
                      </TableCell>
                      <TableCell data-label="ไม่นำมาคิด" className="text-xs whitespace-normal">
                        {!r.excluded?.length ? <span className="text-muted-foreground">—</span> : (
                          <Link href={drill({ show: 'excluded' })} scroll={false} className="block hover:underline">
                            <span className="font-medium text-amber-800">{baht(excludedBase)}</span>
                            {r.excluded.map((e) => <span key={e.reason} className="block text-muted-foreground">{EXCLUDED_LABELS[e.reason]} {baht(e.base)} ({e.lines} บรรทัด)</span>)}
                          </Link>
                        )}
                      </TableCell>
                      <TableCell data-label="เป้า" className="text-right text-xs tabular-nums">
                        {!r.target ? <span className="text-muted-foreground">ไม่ใช้เป้า</span> : <>{baht(r.target)}<span className={cn('block', r.targetMet ? 'text-emerald-700' : 'text-destructive')}>{r.targetMet ? 'ถึงเป้า' : `ไม่ถึงเป้า ขาด ${baht(r.target - (r.targetBase ?? r.base))}`}</span>{r.targetPayPercent !== undefined && <span className="block text-muted-foreground">{r.targetPercent != null ? `${Math.round(r.targetPercent)}% · ` : ''}ได้ค่าคอม {Math.round(r.targetPayPercent * 100) / 100}%</span>}</>}
                      </TableCell>
                      <TableCell data-label="ค่าคอม" className="text-right tabular-nums">
                        {baht(r.commission)}
                        {r.commissionBeforeTarget !== undefined && r.commissionBeforeTarget !== r.commission && <span className="block text-xs text-destructive">ค่าคอมเต็มตามอัตรา {baht(r.commissionBeforeTarget)}</span>}
                        {r.debtRelease ? <span className="block text-xs text-emerald-700">คืนลูกหนี้ +{baht(r.debtRelease)}</span> : null}
                        {isSalesBase(r.bonusBase) && <Link href={drill({ so: '1' })} scroll={false} className="block text-xs text-sky-700 hover:underline">{BONUS_BASE_LABELS[r.bonusBase!]} {baht(r.saleOrderBase ?? 0)} ({r.saleOrderCount ?? 0} ใบ)</Link>}
                        {r.tierBonus ? <span className="block text-xs text-emerald-700">Incentive ขั้น {r.tier?.index} +{baht(r.tierBonus)}{r.tier?.salary !== undefined && r.salary != null ? ` (${baht(r.tier.salary)} − ${baht(r.salary)})` : ''}</span> : null}
                        {r.newCustomers?.length ? <span className={cn('block text-xs', r.newCustomerBonus ? 'text-emerald-700' : 'text-muted-foreground')}>ลูกค้าใหม่ {r.newCustomers.length} ราย +{baht(r.newCustomerBonus ?? 0)}</span> : null}
                      </TableCell>
                      <TableCell data-label="หัก / ปรับ" className="text-right text-xs tabular-nums">
                        {r.creditNoteDeduction ? <span className="block text-destructive">CN {baht(-r.creditNoteDeduction)}</span> : null}
                        {r.central ? <span className="block text-destructive">ส่วนกลาง {r.centralPercent}% {baht(-r.central)}</span> : null}
                        {r.debtHold ? <span className="block text-destructive">ลูกหนี้ค้าง {baht(-r.debtHold)}</span> : null}
                        {r.adjustments ? <span className="block">ปรับ {baht(r.adjustments)}</span> : null}
                        {r.carryIn ? <span className="block text-destructive">ยกมา {baht(r.carryIn)}</span> : null}
                        {!r.creditNoteDeduction && !r.central && !r.debtHold && !r.adjustments && !r.carryIn && '—'}
                      </TableCell>
                      <TableCell data-label="จ่ายจริง" className="text-right font-semibold tabular-nums">{baht(r.payable)}{r.carryOut < 0 && <span className="block text-xs font-normal text-destructive">ยกไปหัก {baht(r.carryOut)}</span>}</TableCell>
                      <TableCell data-label="CN" className="text-right text-xs tabular-nums">{r.creditNoteCount ? <Link href={drill()} scroll={false} className="hover:underline">{baht(r.creditNoteBase ?? 0)}<span className="block text-muted-foreground">{r.creditNoteCount} ใบ</span></Link> : '—'}</TableCell>
                      <TableCell>
                        <Link href={`${path}/statement?${ctxQuery(ctx, { rep: String(r.odooUserId) })}`} title="ใบสรุปค่าคอม" aria-label={`ใบสรุปค่าคอมของ ${r.repName}`} className="inline-flex size-8 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground"><FileText className="size-4" /></Link>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </TableCard>
          <p className="text-xs text-muted-foreground">
            ยอดเก็บ = เงินลูกค้าเข้าบัญชีในรอบนี้ (ก่อน VAT) · ค่าคอม = ยอดที่นำมาคิด × อัตรา × % ราคาพิเศษ × % ขั้นบันไดเกินดิว ·
            CN ไม่หักค่าคอมซ้ำ เพราะบิลที่ถูกลดหนี้จะเก็บเงินได้น้อยลงเองอยู่แล้ว
          </p>
        </>
      )}

      <section className="space-y-2 rounded-xl border border-border bg-card p-4">
        <h2 className="text-sm font-semibold">รายการปรับยอด (มีผลเมื่อคำนวณใหม่)</h2>
        {adjustments.length === 0 && <p className="text-sm text-muted-foreground">ไม่มี</p>}
        <ul className="divide-y divide-border text-sm">
          {adjustments.map((a) => (
            <li key={a.id} className="flex items-center gap-2 py-1.5">
              <span className="flex-1">{repName.get(a.odooUserId) ?? `#${a.odooUserId}`} · <span className={cn('tabular-nums', a.amount < 0 && 'text-destructive')}>{baht(a.amount)}</span> · <span className="text-muted-foreground">{a.reason}</span></span>
              {status === 'DRAFT' && can(role, 'commission.run') && (
                <form action={deleteAdjustmentAction}>{hidden}<input type="hidden" name="id" value={a.id} /><IconSubmit label="ลบรายการปรับ" tone="danger" confirm="ลบรายการปรับนี้?"><Trash2 /></IconSubmit></form>
              )}
            </li>
          ))}
        </ul>
        {status === 'DRAFT' && can(role, 'commission.run') && reps.length > 0 && (
          <form action={addAdjustmentAction} className="flex flex-wrap items-end gap-2 text-sm">
            {hidden}
            <select name="odooUserId" required aria-label="พนักงานขาย" className="h-9 rounded-lg border border-border bg-background px-2">
              <option value="">— พนักงานขาย —</option>
              {reps.map((r) => <option key={r.id} value={r.odooUserId}>{r.name}</option>)}
            </select>
            <input name="amount" type="number" step="0.01" required placeholder="+500 หรือ -200" aria-label="จำนวนเงิน" className="h-9 w-36 rounded-lg border border-border bg-background px-2 text-right" />
            <input name="reason" required maxLength={300} placeholder="เหตุผล (บังคับ)" aria-label="เหตุผล" className="h-9 min-w-56 flex-1 rounded-lg border border-border bg-background px-2" />
            <Button type="submit" size="sm" variant="outline">เพิ่มรายการปรับ</Button>
          </form>
        )}
      </section>

      {drillRep !== null && (
        <UrlDrawer title={`${repName.get(drillRep) ?? drillResult?.repName ?? `#${drillRep}`} · รายละเอียดรอบ ${period}`} closeHref={close} size="xl">
          {drillResult && <RepExplain rep={drillResult} />}
          {drillResult && <StepTable rep={drillResult} />}
          <nav className="flex flex-wrap items-center gap-1 text-xs" aria-label="กรองรายการ">
            {([['all', `ทั้งหมด (${repLines.length})`], ['counted', 'นำมาคิดค่าคอม'], ['excluded', 'ไม่นำมาคิด']] as const).map(([key, text]) => (
              <Link key={key} href={drillHref({ show: key === 'all' ? undefined : key })} scroll={false}
                className={cn('rounded-full border px-3 py-1', show === key ? 'border-primary bg-primary text-primary-foreground' : 'border-border hover:bg-muted')}>{text}</Link>
            ))}
            <span className="mx-1 h-5 w-px bg-border" aria-hidden />
            {([['invoice', 'รายใบแจ้งหนี้'], ['line', 'รายบรรทัดสินค้า']] as const).map(([key, text]) => (
              <Link key={key} href={drillHref({ view: key === 'invoice' ? undefined : key, inv: undefined })} scroll={false}
                className={cn('rounded-full border px-3 py-1', view === key && !sp.inv ? 'border-primary bg-primary text-primary-foreground' : 'border-border hover:bg-muted')}>{text}</Link>
            ))}
            <span className="mx-1 h-5 w-px bg-border" aria-hidden />
            <Link href={drillHref({ fx: showFormula ? undefined : '1' })} scroll={false} aria-pressed={showFormula}
              className={cn('rounded-full border px-3 py-1', showFormula ? 'border-primary bg-primary text-primary-foreground' : 'border-border hover:bg-muted')}>
              {showFormula ? 'ซ่อนสูตรคิดค่าคอม' : 'แสดงสูตรคิดค่าคอม'}
            </Link>
            <span className="mx-1 h-5 w-px bg-border" aria-hidden />
            {([['run-invoices', 'Excel รายใบแจ้งหนี้'], ['run-lines', 'Excel รายบรรทัด + สูตร']] as const).map(([kind, text]) => (
              <a key={kind} href={`/api/admin/commission/export?${ctxQuery(ctx, { kind, rep: String(drillRep), ...(show !== 'all' ? { show } : {}) })}`}
                className="inline-flex items-center gap-1 rounded-full border border-border px-3 py-1 hover:bg-muted"><Download className="size-3.5" />{text}</a>
            ))}
            {sp.inv && view === 'line' && (
              <Link href={drillHref({ view: undefined, inv: undefined })} scroll={false} className="rounded-full border border-primary bg-primary/10 px-3 py-1 text-primary-ink">
                เฉพาะ {drillLines[0]?.invoiceName ?? `#${sp.inv}`} · ✕ กลับไปรายใบแจ้งหนี้
              </Link>
            )}
          </nav>
          {view === 'line' && sp.inv && (
            <InvoiceRateCard invoiceId={Number(sp.inv)} invoiceName={repLines.find((l) => String(l.invoiceId) === sp.inv)?.invoiceName ?? `#${sp.inv}`}
              products={[...new Map(repLines.filter((l) => String(l.invoiceId) === sp.inv && l.productId !== null).map((l) => [l.productId!, l.productName ?? `#${l.productId}`])).entries()]}
              rates={liveRates.filter((r) => String(r.odooInvoiceId ?? '') === sp.inv)}
              choices={rateChoices(liveRates)}
              canEdit={status === 'DRAFT' && can(role, 'commission.manage')}
              hidden={<>{hidden}<input type="hidden" name="rep" value={String(drillRep)} /><input type="hidden" name="inv" value={sp.inv} /></>} />
          )}
          {view === 'invoice' ? <InvoiceTable rows={drillRows} formulas={showFormula ? formulasByInvoice : null} lineHref={(id) => drillHref({ view: 'line', inv: String(id) })} /> : (
          <TableCard>
            <Table>
              <TableHeader className="bg-muted/50">
                <TableRow>
                  <TableHead>เงินเข้า / ใบแจ้งหนี้</TableHead>
                  <TableHead>สินค้า</TableHead>
                  <TableHead>Pricelist</TableHead>
                  <TableHead className="text-right">หน่วย</TableHead>
                  <TableHead className="text-right">ก่อน VAT</TableHead>
                  {showFormula && <TableHead>สูตรที่ใช้คิด</TableHead>}
                  <TableHead className="text-right">ค่าคอม</TableHead>
                  <TableHead>ผล</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {drillLines.length === 0 && <EmptyRow colSpan={showFormula ? 8 : 7}>ไม่มีรายการ</EmptyRow>}
                {drillLines.map((l) => {
                  const r = lineResults.get(l.lineKey);
                  return (
                    <TableRow key={l.id} className={cn(l.kind === 'RETRO' && 'bg-amber-500/5')}>
                      <TableCell data-label="เงินเข้า" className="text-xs whitespace-normal">{thaiDay(l.cashDate)} · {l.receiptName}<span className="block text-muted-foreground">{l.invoiceName} · ดิว {thaiDay(l.dueDate)} · เกิน {l.overdueDays ?? 0} วัน · {PAYMENT_KIND_LABELS[l.paymentKind] ?? ''} · เจ้าของจาก{OWNER_FROM_LABELS[l.ownerFrom]}</span></TableCell>
                      <TableCell data-label="สินค้า" className="text-xs whitespace-normal">{l.productName}<span className="block text-muted-foreground">{[l.brand, l.family].filter(Boolean).join('-')}</span></TableCell>
                      <TableCell data-label="Pricelist" className="text-xs">{l.pricelistName ?? '—'}</TableCell>
                      <TableCell data-label="หน่วย" className="text-right text-xs tabular-nums">{l.qty}</TableCell>
                      <TableCell data-label="ก่อน VAT" className="text-right tabular-nums">{baht(l.base)}</TableCell>
                      {showFormula && <TableCell data-label="สูตร" className="min-w-[26rem] whitespace-normal"><Formula formula={formulaOf(l)} /></TableCell>}
                      <TableCell data-label="ค่าคอม" className="text-right font-semibold tabular-nums">{r ? baht(r.commission) : '—'}</TableCell>
                      <TableCell data-label="ผล" className="text-xs whitespace-normal">
                        {(() => {
                          if (!r) return '—';
                          const reason = excludedReasonOf(l, r);
                          return reason ? <Badge variant="outline" className="border-transparent bg-amber-500/15 text-amber-800">ไม่คิด: {EXCLUDED_LABELS[reason]}</Badge> : <Badge variant="outline" className="border-transparent bg-emerald-500/15 text-emerald-800">นำมาคิด</Badge>;
                        })()}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </TableCard>
          )}
          {repOrders.length > 0 && (
            <details className="rounded-xl border border-sky-200 bg-sky-500/5 p-3 text-sm" open={sp.so === '1'}>
              <summary className="cursor-pointer font-semibold">{BONUS_DOC_LABELS[drillResult?.bonusBase ?? source.bonusBase]}ที่ใช้คิด incentive · {repOrders.length} ใบ · ก่อน VAT {baht(repOrders.reduce((t, o) => t + o.amountUntaxed, 0))}</summary>
              <ul className="mt-2 divide-y divide-border rounded-lg border border-border bg-background">
                {[...repOrders].sort((a, b) => b.amountUntaxed - a.amountUntaxed).map((o) => (
                  <li key={o.orderId} className="flex flex-wrap items-center gap-x-3 px-3 py-1.5 text-xs">
                    <span className="font-medium">{o.orderName}</span><span>{thaiDay(o.orderDate)}</span><span className="flex-1 text-muted-foreground">{o.partnerName}</span>
                    <span className="tabular-nums">รวม VAT {baht(o.amountTotal)}</span><span className="font-semibold tabular-nums">ก่อน VAT {baht(o.amountUntaxed)}</span>
                  </li>
                ))}
              </ul>
            </details>
          )}
          {drillCredits.length > 0 && (
            <section className="space-y-1 text-sm">
              <h3 className="font-semibold">ใบลดหนี้ (CN) ที่ออกรอบนี้</h3>
              <p className="text-xs text-muted-foreground">ส่วนที่ไม่ได้ตัดกับใบแจ้งหนี้ภายในรอบ (ค้างเป็นเครดิต / คืนเงิน) หักออกจากยอดเก็บและค่าคอมตามอัตราสินค้า ส่วนที่ตัดกับบิลแล้วไม่หักซ้ำ เพราะบิลนั้นเก็บเงินได้น้อยลงเอง</p>
              <ul className="divide-y divide-border rounded-xl border border-border">
                {drillCredits.map((c) => (
                  <li key={c.id} className="flex flex-wrap items-center gap-x-3 px-3 py-1.5 text-xs">
                    <span className="font-medium">{c.name}</span><span>{thaiDay(c.date)}</span><span className="flex-1 text-muted-foreground">{c.partnerName}{c.originName ? ` · ลดหนี้บิล ${c.originName}` : ''}</span>
                    <span className="tabular-nums">ก่อน VAT {baht(c.base)}</span>
                    {c.deductedBase !== undefined && <span className={cn('tabular-nums', c.deductedBase ? 'font-semibold text-destructive' : 'text-muted-foreground')}>{c.deductedBase ? `หัก ${baht(c.deductedBase)}` : receiptsOfCredit.has(c.id) ? `ตัดกับบิล ${receiptsOfCredit.get(c.id)!.join(', ')} แล้ว ไม่หัก` : 'ตัดกับบิลแล้ว ไม่หัก'}</span>}
                  </li>
                ))}
              </ul>
            </section>
          )}
        </UrlDrawer>
      )}
    </div>
  );
}

const sumOf = (reps: RepResult[], pick: (r: RepResult) => number) => reps.reduce((sum, r) => sum + pick(r), 0);

/**
 * A rep's collected total broken down per invoice (largest first) with the part counted and the
 * commission it earned; the totals match the rep row. Each row opens that invoice's product lines.
 */
/** A document Odoo shows on the receipt that its cash did not pay (e.g. closed by credit notes): for reference, no commission. */
function LinkedInvoiceRow({ row: { doc, countedIn } }: { row: LinkedRow }) {
  const refund = doc.moveType === 'out_refund';
  return (
    <TableRow className="bg-muted/30 text-muted-foreground">
      <TableCell data-label="ใบแจ้งหนี้" className="whitespace-normal">
        <span className="font-medium text-foreground">{doc.name}</span>
        {refund && <Badge variant="outline" className="ml-1 border-transparent bg-sky-500/15 text-sky-800">ใบลดหนี้</Badge>}
        <Badge variant="outline" className="ml-1 border-transparent bg-muted text-muted-foreground">อ้างอิง</Badge>
        <span className="block text-xs">{doc.partnerName}{doc.invoiceDate ? ` · ออก ${thaiDay(doc.invoiceDate)}` : ''} · ยอด {baht(doc.amountTotal)}</span>
      </TableCell>
      <TableCell data-label="เงินเข้า" className="text-xs whitespace-normal">{thaiDay(doc.cashDate)} · {doc.receiptName}<span className="block">อ้างอิงในใบเสร็จ Odoo</span></TableCell>
      <TableCell data-label="สินค้า" className="text-xs whitespace-normal">{refund ? 'ตัดกับ ' : 'ปิดด้วย '}{doc.settledBy.map((x) => `${x.name} ${baht(x.amount)}`).join(', ') || '—'}</TableCell>
      <TableCell data-label="ก่อน VAT" className="text-right tabular-nums">{baht(0)}</TableCell>
      <TableCell data-label="นำมาคิด" className="text-right tabular-nums">{baht(0)}</TableCell>
      <TableCell data-label="ค่าคอม" className="text-right tabular-nums">
        {baht(0)}
        <span className="mt-1 block text-[11px] font-normal whitespace-normal">{countedIn.length ? `นับในใบเสร็จ ${countedIn.join(', ')}` : refund ? 'ใบลดหนี้ ไม่ใช่เงินสด' : 'ไม่มีเงินสด ไม่คิดค่าคอม'}</span>
      </TableCell>
    </TableRow>
  );
}

/**
 * Rate fixed by hand on the invoice being viewed (all its lines, or one product), with the reason:
 * replaces the matched rate; special-price % and the overdue step still apply. Saving recalculates.
 */
function InvoiceRateCard({ invoiceId, invoiceName, products, rates, choices, canEdit, hidden }: {
  invoiceId: number; invoiceName: string; products: [number, string][]; rates: CommissionRate[]; choices: RateChoice[]; canEdit: boolean; hidden: ReactNode;
}) {
  const field = 'h-9 rounded-lg border border-border bg-background px-2 text-sm';
  return (
    <section className="space-y-2 rounded-xl border border-amber-300 bg-amber-500/5 p-3 text-sm" aria-label={`อัตราเฉพาะบิล ${invoiceName}`}>
      <h3 className="font-semibold">อัตราเฉพาะบิล {invoiceName}</h3>
      <p className="text-xs text-muted-foreground">ใช้เมื่ออัตราตามกติกาไม่ตรงกับบิลนี้ · แทนที่อัตราปกติ (ยังคูณ % ราคาพิเศษ และ % ขั้นเกินดิวตามเดิม) · มีผลทุกงวดที่บิลนี้ถูกนับ รวมถึงปรับย้อนหลัง · บันทึกแล้วระบบคำนวณใหม่ให้</p>
      {rates.length === 0
        ? <p className="text-muted-foreground">ยังไม่มี · ใช้อัตราปกติ</p>
        : (
          <ul className="divide-y divide-border rounded-lg border border-border bg-background">
            {rates.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-x-3 px-3 py-1.5">
                <span className="font-medium">{r.odooProductId !== null ? r.productName ?? `สินค้า #${r.odooProductId}` : 'ทุกสินค้าในบิล'}</span>
                <span className="tabular-nums">{rateLabel(r)}</span>
                <span className="flex-1 text-muted-foreground">เหตุผล: {r.note ?? '—'}</span>
                {canEdit && <form action={deleteInvoiceRateAction}>{hidden}<input type="hidden" name="id" value={r.id} /><IconSubmit label="ลบอัตราเฉพาะบิล" tone="danger" confirm="ลบอัตราเฉพาะบิลนี้ แล้วกลับไปใช้อัตราปกติ?"><Trash2 /></IconSubmit></form>}
              </li>
            ))}
          </ul>
        )}
      {canEdit && (
        <form action={saveInvoiceRateAction} className="group flex flex-wrap items-end gap-2" key={invoiceId}>
          {hidden}
          <select name="productId" aria-label="ใช้กับ" className={field} defaultValue="">
            <option value="">ทุกสินค้าในบิล</option>
            {products.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select>
          <select name="preset" required aria-label="อัตราที่จะใช้" className={cn(field, 'max-w-full')} defaultValue={choices.length ? '' : 'custom'}>
            <option value="" disabled>— เลือกอัตราที่กำหนดไว้ —</option>
            {choices.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
            <option value="custom">กำหนดเอง (คีย์ตัวเลข)</option>
          </select>
          {/* Shown only while "กำหนดเอง" is picked; the action ignores these otherwise. */}
          <span className="hidden flex-wrap items-end gap-2 group-has-[option[value=custom]:checked]:flex">
            <select name="kind" aria-label="ชนิดอัตรา" className={field} defaultValue="PERCENT">
              <option value="PERCENT">% ของยอดก่อน VAT</option>
              <option value="PERCENT_GROSS">% ของยอดรวม VAT</option>
              <option value="PER_UNIT">บาท / หน่วย</option>
            </select>
            <input name="value" type="number" step="0.0001" min="0" placeholder="เช่น 0.9" aria-label="อัตรา" className={cn(field, 'w-28 text-right')} />
          </span>
          <input name="reason" required maxLength={200} placeholder="เหตุผล (บังคับ)" aria-label="เหตุผล" className={cn(field, 'min-w-56 flex-1')} />
          <Button type="submit" size="sm">บันทึกและคำนวณใหม่</Button>
        </form>
      )}
      {!canEdit && <p className="text-xs text-muted-foreground">แก้ได้เฉพาะรอบที่เป็นร่าง และผู้มีสิทธิ์จัดการค่าคอม</p>}
    </section>
  );
}

function InvoiceTable({ rows: allRows, formulas, lineHref }: { rows: (InvoiceCommissionRow | LinkedRow)[]; formulas: ReadonlyMap<string, { product: string; formula: LineFormula }[]> | null; lineHref: (invoiceId: number) => string }) {
  const rows = allRows.filter((r): r is InvoiceCommissionRow => !('linked' in r));
  const linkedCount = allRows.length - rows.length;
  const total = rows.reduce((t, r) => ({ base: t.base + r.base, counted: t.counted + r.counted, commission: t.commission + r.commission }), { base: 0, counted: 0, commission: 0 });
  return (
    <TableCard>
      <Table>
        <TableHeader className="bg-muted/50">
          <TableRow>
            <TableHead>ใบแจ้งหนี้ / ลูกค้า</TableHead>
            <TableHead>เงินเข้า</TableHead>
            <TableHead>สินค้า</TableHead>
            <TableHead className="text-right">ก่อน VAT</TableHead>
            <TableHead className="text-right">นำมาคิด</TableHead>
            <TableHead className="text-right">ค่าคอม</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {allRows.length === 0 && <EmptyRow colSpan={6}>ไม่มีรายการ</EmptyRow>}
          {allRows.map((r) => ('linked' in r ? <LinkedInvoiceRow key={r.key} row={r} /> : (
            <Fragment key={r.key}>
            <TableRow className={cn(formulas && 'border-b-0', r.kind === 'RETRO' && 'bg-amber-500/5')}>
              <TableCell data-label="ใบแจ้งหนี้" className="whitespace-normal">
                {r.invoiceId !== null ? <Link href={lineHref(r.invoiceId)} scroll={false} className="font-medium text-primary-ink hover:underline">{r.invoiceName}</Link> : <span className="text-muted-foreground">ไม่ใช่ใบแจ้งหนี้</span>}
                {r.kind === 'RETRO' && <Badge variant="outline" className="ml-1 border-transparent bg-amber-500/15 text-amber-800">ปรับย้อนหลัง</Badge>}
                <span className="block text-xs text-muted-foreground">{r.partnerName}{r.invoiceDate ? ` · ออก ${thaiDay(r.invoiceDate)}` : ''}</span>
              </TableCell>
              <TableCell data-label="เงินเข้า" className="text-xs whitespace-normal">{thaiDay(r.cashDate)} · {r.receipts.join(', ')}<span className="block text-muted-foreground">{r.dueDate ? `ดิว ${thaiDay(r.dueDate)} · เกิน ${r.overdueDays ?? 0} วัน` : ''}</span></TableCell>
              <TableCell data-label="สินค้า" className="text-xs whitespace-normal">{r.families.join(', ') || '—'}<span className="block text-muted-foreground">{r.qty ? `${r.qty.toLocaleString('th-TH')} หน่วย · ` : ''}{r.lines} บรรทัด</span></TableCell>
              <TableCell data-label="ก่อน VAT" className="text-right tabular-nums">{baht(r.base)}</TableCell>
              <TableCell data-label="นำมาคิด" className={cn('text-right tabular-nums', r.counted < r.base && 'text-amber-800')}>{baht(r.counted)}</TableCell>
              <TableCell data-label="ค่าคอม" className="text-right font-semibold tabular-nums">{baht(r.commission)}</TableCell>
            </TableRow>
            {formulas && <TableRow className={cn('border-b-2', r.kind === 'RETRO' && 'bg-amber-500/5')}>
              <TableCell colSpan={6} className="pt-0 pb-2 whitespace-normal">
                <ul className="divide-y divide-border/60 rounded-lg border border-border/70 bg-muted/30">
                  {(formulas.get(r.key) ?? []).map((f, i) => <FormulaLine key={i} product={f.product} formula={f.formula} />)}
                </ul>
              </TableCell>
            </TableRow>}
            </Fragment>
          )))}
        </TableBody>
        {rows.length > 0 && (
          <tfoot>
            <TableRow className="bg-muted/40 font-semibold">
              <TableCell colSpan={3} className="text-right text-xs">รวม {rows.length} รายการ{linkedCount ? ` (ไม่รวมเอกสารอ้างอิง ${linkedCount} ใบ)` : ''}</TableCell>
              <TableCell className="text-right tabular-nums">{baht(total.base)}</TableCell>
              <TableCell className="text-right tabular-nums">{baht(total.counted)}</TableCell>
              <TableCell className="text-right tabular-nums">{baht(total.commission)}</TableCell>
            </TableRow>
          </tfoot>
        )}
      </Table>
      <p className="px-3 py-2 text-xs text-muted-foreground">ค่าคอมต่อใบ = ผลรวมของสูตรแต่ละบรรทัด (ยอดก่อน VAT × % หรือ หน่วย × บาท, × % ราคาพิเศษ, × % ขั้นเกินดิว) ก่อนเงื่อนไขเป้าและก่อนหักส่วนกลาง · กดเลขใบแจ้งหนี้เพื่อดูรายบรรทัดสินค้า</p>
    </TableCard>
  );
}

/**
 * The period in plain words, top to bottom: cash in, what was counted and what was not (and why),
 * commission, deductions, what is paid, and the credit notes shown for reference.
 */
function RunSummary({ results }: { results: RunResults }) {
  const reps = results.reps;
  const collected = sumOf(reps, (r) => r.base) + results.unassignedBase;
  const counted = sumOf(reps, (r) => r.counted ?? r.base);
  const excluded = new Map<string, number>();
  for (const r of reps) for (const e of r.excluded ?? []) excluded.set(EXCLUDED_LABELS[e.reason], (excluded.get(EXCLUDED_LABELS[e.reason]) ?? 0) + e.base);
  if (results.unassignedBase) excluded.set('ไม่มีพนักงานขายเจ้าของบิล', results.unassignedBase);
  const before = sumOf(reps, (r) => r.commissionBeforeTarget ?? r.commission);
  const commission = sumOf(reps, (r) => r.commission);
  const deducted = sumOf(reps, (r) => r.central + r.debtHold);
  const creditDeduction = sumOf(reps, (r) => r.creditNoteDeduction ?? 0);
  const other = sumOf(reps, (r) => r.adjustments + r.carryIn + r.debtRelease);
  const bonus = sumOf(reps, (r) => (r.tierBonus ?? 0) + (r.newCustomerBonus ?? 0));
  const credits = results.credits ?? [];
  const row = (label: string, value: number, tone?: 'muted' | 'bad' | 'good' | 'strong', note?: string) => (
    <li className={cn('flex items-baseline gap-2 py-1', tone === 'strong' && 'border-t border-border pt-2 font-bold')}>
      <span className={cn('flex-1', tone === 'muted' && 'pl-4 text-muted-foreground')}>{label}{note && <span className="block text-xs font-normal text-muted-foreground">{note}</span>}</span>
      <span className={cn('tabular-nums', tone === 'bad' && 'text-destructive', tone === 'good' && 'text-emerald-700')}>{baht(value)}</span>
    </li>
  );
  return (
    <section className="grid gap-3 lg:grid-cols-2">
      <div className="rounded-xl border border-border bg-card p-4 text-sm">
        <h2 className="mb-1 font-semibold">สรุปรอบนี้ (ก่อน VAT)</h2>
        <ul>
          {row('เงินลูกค้าเข้าบัญชีในรอบนี้', collected)}
          {row('นำมาคิดค่าคอม', counted, 'good')}
          {[...excluded].map(([label, value]) => row(`ไม่นำมาคิด: ${label}`, value, 'muted'))}
          {results.notInvoiceGross ? row('เงินเข้าที่ไม่ใช่ค่าบิล (มัดจำ/ปรับปรุง) รวม VAT', results.notInvoiceGross, 'muted', 'ไม่คิดค่าคอม') : null}
          {row('ค่าคอมตามอัตรา', before)}
          {before !== commission && row('ไม่ได้เพราะไม่ถึงเป้า', commission - before, 'bad')}
          {creditDeduction ? row('หัก ค่าคอมของใบลดหนี้ (CN)', -creditDeduction, 'bad') : null}
          {deducted ? row('หัก ส่วนกลาง / ลูกหนี้ค้างชำระ', -deducted, 'bad') : null}
          {bonus ? row(results.reps.some((r) => isSalesBase(r.bonusBase)) ? `บวก incentive (${BONUS_BASE_LABELS[results.reps.find((r) => isSalesBase(r.bonusBase))!.bonusBase!]}) / ลูกค้าใหม่` : 'บวก incentive (ยอดเก็บ) / ลูกค้าใหม่', bonus, 'good') : null}
          {other ? row('ปรับปรุง / คืนลูกหนี้ / ยกมา', other) : null}
          {row('ค่าคอมที่ต้องจ่าย', results.totalPayable, 'strong', `${reps.filter((r) => r.payable > 0).length} คน`)}
        </ul>
      </div>
      <div className="rounded-xl border border-border bg-card p-4 text-sm">
        <h2 className="mb-1 font-semibold">ใบลดหนี้ (CN) และเงินคืนลูกค้า</h2>
        <ul>
          {row(`CN ที่ออกในรอบนี้ ${credits.length} ใบ`, credits.reduce((sum, c) => sum + c.base, 0))}
          {row('หักออกจากยอดเก็บก่อนคิดค่าคอม', -credits.reduce((sum, c) => sum + (c.deductedBase ?? 0), 0), 'bad')}
          {credits.some((c) => c.odooUserId === null) && row('CN ที่ไม่มีพนักงานขาย', credits.filter((c) => c.odooUserId === null).reduce((sum, c) => sum + c.base, 0), 'muted')}
          {row(`เงินคืนลูกค้า ${results.refunds?.count ?? 0} รายการ (รวม VAT)`, results.refunds?.amount ?? 0)}
        </ul>
        <p className="mt-2 text-xs text-muted-foreground">
          {results.credits === undefined ? 'ยังไม่มีข้อมูล CN กด “คำนวณ” ใหม่เพื่อดึงจาก Odoo · ' : ''}
          CN ส่วนที่ไม่ได้ตัดกับใบแจ้งหนี้ภายในรอบ (ค้างเป็นเครดิต / คืนเงินลูกค้า) หักออกจากยอดเก็บ (ก่อนเทียบเป้า) และหักค่าคอมตามอัตราของสินค้าใน CN ไม่ทำให้ค่าคอมต่ำกว่า 0 · ส่วนที่ตัดกับบิลแล้วไม่หักซ้ำ เพราะบิลนั้นเก็บเงินได้น้อยลงเอง · เครดิตที่หักไปแล้วถ้านำไปตัดบิลในรอบหลัง นับเป็นเงินเข้าของบิลนั้น
        </p>
      </div>
    </section>
  );
}

/** One rep's figures as a sentence chain, at the top of the per-invoice view. */
function RepExplain({ rep }: { rep: RepResult }) {
  const excludedBase = (rep.excluded ?? []).reduce((sum, e) => sum + e.base, 0);
  return (
    <p className="rounded-xl bg-muted/60 p-3 text-sm leading-relaxed">
      เก็บเงินได้ <b>{baht(rep.base)}</b> นำมาคิด <b className="text-emerald-700">{baht(rep.counted ?? rep.base)}</b>
      {excludedBase > 0 && <> ไม่คิด <b className="text-amber-800">{baht(excludedBase)}</b> ({(rep.excluded ?? []).map((e) => `${EXCLUDED_LABELS[e.reason]} ${baht(e.base)}`).join(', ')})</>}
      {' '}ได้ค่าคอมตามอัตรา <b>{baht(rep.commissionBeforeTarget ?? rep.commission)}</b>
      {rep.commissionBeforeTarget !== undefined && rep.commissionBeforeTarget !== rep.commission && <span className="text-destructive"> แต่เป้า {baht(rep.target ?? 0)} ({targetNote(rep) ?? 'ไม่ถึงเป้า'}) จึงได้ {baht(rep.commission)}</span>}
      {rep.creditNoteDeduction ? <> หัก CN (ยอด {baht(rep.creditNoteDeductedBase ?? 0)}) {baht(rep.creditNoteDeduction)}</> : null}
      {rep.central > 0 && <> หักส่วนกลาง {baht(rep.central)}</>}
      {rep.debtHold > 0 && <> หักลูกหนี้ค้าง {baht(rep.debtHold)}</>}
      {rep.tierBonus ? <> บวก incentive ขั้น {rep.tier?.index}{isSalesBase(rep.bonusBase) ? ` จาก${BONUS_BASE_LABELS[rep.bonusBase!]} ${baht(rep.saleOrderBase ?? 0)} (ไม่ต้องถึงเป้า)` : ''} {baht(rep.tierBonus)}{rep.tier?.salary !== undefined && rep.salary != null ? ` (เงินเดือนขั้น ${baht(rep.tier.salary)} − เงินเดือน ${baht(rep.salary)})` : ''}</> : null}
      {rep.newCustomerBonus ? <> บวกลูกค้าใหม่ {rep.newCustomers?.length} ราย {baht(rep.newCustomerBonus)}</> : null}
      {rep.adjustments !== 0 && <> ปรับ {baht(rep.adjustments)}</>}
      {' '}จ่ายจริง <b>{baht(rep.payable)}</b>
      {rep.creditNoteCount ? <span className="text-muted-foreground"> · CN รอบนี้ {rep.creditNoteCount} ใบ {baht(rep.creditNoteBase ?? 0)}</span> : null}
    </p>
  );
}

/** True when this period's dates (its own end / pay date, or the previous period's end) were changed after `since`. */
function datesChangedSince(calendar: PeriodCalendar, period: string, since: Date): boolean {
  const previous = shiftPeriod(period, -1);
  return calendar.overrides.some((o) => (o.period === period || (o.period === previous && o.endDate)) && o.updatedAt && new Date(o.updatedAt) > since);
}

/**
 * The period's start, end and pay date. End and pay date follow the company rule unless set here;
 * the start is always the day after the previous period's end, so periods never overlap.
 */
function PeriodDatesCard({ calendar, period, hidden, canEdit, endLocked }: { calendar: PeriodCalendar; period: string; hidden: ReactNode; canEdit: boolean; endLocked: boolean }) {
  const dates = periodDates(calendar, period);
  const input = 'h-9 rounded-lg border border-border bg-background px-2 text-sm';
  const tag = (custom: boolean) => <span className={cn('ml-1 text-xs font-normal', custom ? 'text-amber-700' : 'text-muted-foreground')}>{custom ? '(กำหนดเอง)' : '(ตามค่าตั้งต้น)'}</span>;
  return (
    <details className="rounded-xl border border-border bg-card p-3 text-sm" open={dates.customEnd || dates.customPay || dates.customStart}>
      <summary className="flex cursor-pointer flex-wrap items-center gap-x-3 gap-y-1">
        <span className="flex items-center gap-1.5 font-medium"><CalendarDays className="size-4" /> วันที่ของรอบ</span>
        <span>เงินเข้า {thaiDay(dates.start)} – {thaiDay(dates.end)}</span>
        <span>จ่าย {thaiDay(dates.payDate)}</span>
        {(dates.customEnd || dates.customPay || dates.customStart) && <Badge variant="outline" className="border-transparent bg-amber-500/15 text-amber-800">กำหนดเอง</Badge>}
      </summary>
      <form action={savePeriodDatesAction} className="mt-3 flex flex-wrap items-end gap-3">
        {hidden}
        <label className="grid gap-1 text-xs font-medium">วันเริ่ม{tag(dates.customStart)}
          <DatePicker value={dates.start} disabled aria-describedby="start-hint" />
        </label>
        <label className="grid gap-1 text-xs font-medium">วันสิ้นสุด{tag(dates.customEnd)}
          <DatePicker name="endDate" defaultValue={dates.end} required disabled={!canEdit || endLocked} className="mt-1" />
          {endLocked && <input type="hidden" name="endDate" value={dates.end} />}
        </label>
        <label className="grid gap-1 text-xs font-medium">วันจ่าย{tag(dates.customPay)}
          <DatePicker name="payDate" defaultValue={dates.payDate} required disabled={!canEdit} className="mt-1" />
        </label>
        <label className="grid min-w-48 flex-1 gap-1 text-xs font-medium">หมายเหตุ
          <input name="note" defaultValue={dates.note ?? ''} maxLength={200} placeholder="เช่น เลื่อนเพราะหยุดปีใหม่" disabled={!canEdit} className={input} />
        </label>
        {canEdit && (
          <>
            <Button type="submit" size="sm">บันทึกวันที่</Button>
            {(dates.customEnd || dates.customPay) && <Button type="submit" size="sm" variant="outline" name="reset" value="1" formNoValidate>ใช้ค่าตั้งต้น</Button>}
          </>
        )}
      </form>
      <p id="start-hint" className="mt-2 text-xs text-muted-foreground">
        วันเริ่ม = วันถัดจากวันสิ้นสุดของรอบก่อน (แก้ที่รอบก่อน) · เลื่อนวันสิ้นสุดรอบนี้ วันเริ่มรอบถัดไปจะเลื่อนตาม · ค่าตั้งต้นตั้งที่หน้า “บริษัท / Odoo”
        {endLocked && ' · รอบอนุมัติแล้ว แก้ได้เฉพาะวันจ่าย'}
      </p>
    </details>
  );
}

/**
 * One product line's commission on a single text line, for the per-invoice view (short when printed):
 * product · rate rule · 451,000.00 (ยอดรวม VAT) × 0.6% × 110% (เกินดิว …) = 2,976.60.
 */
function FormulaLine({ product, formula }: { product: string; formula: LineFormula }) {
  const tone = { up: 'text-emerald-700', down: 'text-red-700' } as const;
  return (
    <li className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 px-3 py-1 text-xs print:py-0.5">
      <span className="font-medium">{product}</span>
      <span className="text-muted-foreground">{formula.rule}</span>
      <span className="ml-auto tabular-nums">
        {formula.terms ? (
          <>
            {formula.terms.map((t, i) => (
              <Fragment key={i}>
                {i > 0 && ' × '}
                <span className={cn(t.tone && tone[t.tone])}>{t.value}</span>
                {t.label !== 'อัตรา' && <span className="text-muted-foreground"> ({t.label})</span>}
              </Fragment>
            ))}
            {' = '}<b>{formula.result}</b>
          </>
        ) : formula.steps}
      </span>
      {formula.excluded && <span className="rounded bg-amber-500/15 px-1 font-medium text-amber-800">ไม่คิด: {formula.excluded}</span>}
    </li>
  );
}

/**
 * One line's commission as labelled boxes: [ยอดก่อน VAT] × [อัตรา] × [ราคาพิเศษ] × [เกินดิว] = [ค่าคอม],
 * with the rate rule that matched above. Steps above 100% show green, below red.
 */
function Formula({ formula }: { formula: LineFormula }) {
  const tone = { up: 'border-emerald-300 bg-emerald-500/10 text-emerald-800', down: 'border-red-300 bg-red-500/10 text-red-800' } as const;
  return (
    <div className="space-y-1.5 text-xs">
      <p className="flex flex-wrap items-center gap-1.5 text-muted-foreground">
        <span className="rounded-md bg-primary/10 px-1.5 py-0.5 text-[11px] font-medium text-primary-ink">อัตราที่ใช้</span>
        <span>{formula.rule}</span>
      </p>
      {formula.terms ? (
        <div className="flex flex-wrap items-stretch gap-1.5">
          {formula.terms.map((t, i) => (
            <Fragment key={i}>
              {i > 0 && <span className="self-center text-base text-muted-foreground" aria-hidden>×</span>}
              <span className={cn('flex min-w-20 flex-col rounded-lg border border-border bg-background px-2 py-1', t.tone && tone[t.tone])}>
                <span className="text-[10px] leading-tight text-muted-foreground">{t.label}</span>
                <span className="font-semibold tabular-nums">{t.value}</span>
              </span>
            </Fragment>
          ))}
          <span className="self-center text-base text-muted-foreground" aria-hidden>=</span>
          <span className="flex min-w-20 flex-col rounded-lg border border-primary bg-primary px-2 py-1 text-primary-foreground">
            <span className="text-[10px] leading-tight opacity-80">ค่าคอม</span>
            <span className="font-bold tabular-nums">{formula.result}</span>
          </span>
        </div>
      ) : <p className="tabular-nums">{formula.steps}</p>}
      {formula.excluded && <p><span className="rounded-md bg-amber-500/15 px-1.5 py-0.5 font-medium text-amber-800">ไม่คิด: {formula.excluded}</span></p>}
    </div>
  );
}
