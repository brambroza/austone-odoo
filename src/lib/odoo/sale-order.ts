/**
 * Pushes a confirmed web order to Odoo as a confirmed `sale.order` plus a draft customer invoice.
 * Prices are sent as `price_unit` (the price the dealer saw), see docs/PLAN.md §3.1.
 */
import type { OdooSync, ProtoOrder } from '@/lib/shop/types';
import { formatAmount } from '@/lib/money';
import { findCarrierByName } from './delivery-carrier';
import { applyCouponToOrder, applyPromotionToOrder } from './loyalty';
import { odooRead, odooSearchRead, odooWrite } from './rpc';

type SaleOrderRead = { id: number; name: string; state: string; amount_total: number; invoice_ids?: number[] };
type InvoiceRead = { id: number; name: string | false; state: string };
type PartnerSalesRead = { id: number; user_id: [number, string] | false; commercial_partner_id: [number, string] | false };

/**
 * Salesperson for a dealer's sale order: the partner's own salesperson, else its company's.
 * Sent explicitly because Odoo otherwise falls back to the API user, who would get the commission.
 * `false` (no salesperson) is sent as-is so the order is visibly unassigned instead of wrong.
 */
export async function salespersonFor(partnerId: number): Promise<number | false> {
  const [partner] = await odooSearchRead<PartnerSalesRead>('res.partner', [['id', '=', partnerId]], ['id', 'user_id', 'commercial_partner_id'], { limit: 1 });
  if (!partner) return false;
  if (partner.user_id) return partner.user_id[0];
  const companyId = partner.commercial_partner_id ? partner.commercial_partner_id[0] : null;
  if (!companyId || companyId === partnerId) return false;
  const [company] = await odooSearchRead<PartnerSalesRead>('res.partner', [['id', '=', companyId]], ['id', 'user_id', 'commercial_partner_id'], { limit: 1 });
  return company?.user_id ? company.user_id[0] : false;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Odoo product used for the end-of-bill cash discount line (`ODOO_CASH_DISCOUNT_PRODUCT_ID`); null = not set up. */
export function cashDiscountProductId(): number | null {
  const id = Number(process.env.ODOO_CASH_DISCOUNT_PRODUCT_ID);
  return Number.isInteger(id) && id > 0 ? id : null;
}

/** Odoo product used for the end-of-bill freight discount line (`ODOO_FREIGHT_DISCOUNT_PRODUCT_ID`); null = not set up. */
export function freightDiscountProductId(): number | null {
  const id = Number(process.env.ODOO_FREIGHT_DISCOUNT_PRODUCT_ID);
  return Number.isInteger(id) && id > 0 ? id : null;
}

/** How the cash discount goes to Odoo: as separate end-of-bill lines (product + tax field name), or folded into prices. */
export type CashDiscountLine = { productId: number; taxField: string } | null;

/** Same choice for the freight discount (its own Odoo product). */
export type FreightDiscountLine = CashDiscountLine;

/** Cash discount of one line in baht (cash payments only). */
const cashOff = (line: ProtoOrder['lines'][number], paymentMethod: ProtoOrder['paymentMethod']) => (paymentMethod === 'CASH' ? line.qty * (line.cashDiscountPerUnit ?? 0) : 0);

/** Freight discount of one line in baht (any payment method). */
const freightOff = (line: ProtoOrder['lines'][number]) => line.freightDiscount ?? 0;

/**
 * The cash discount goes as its own end-of-bill lines only when every discounted line knows its taxes
 * (orders placed before tax ids were stored do not), so the discount lines carry the right VAT.
 * `includeFreight` (default true): the freight discount rides in the same "ส่วนลดเงินสด" line, used only
 * when the freight discount cannot go on its own "ส่วนลดค่าขนส่ง" line (no freight product set up).
 */
export function canSendCashDiscountLine(order: Pick<ProtoOrder, 'lines' | 'paymentMethod'>, includeFreight = true): boolean {
  const discounted = order.lines.filter((l) => cashOff(l, order.paymentMethod) > 0 || (includeFreight && freightOff(l) > 0));
  return discounted.length > 0 && discounted.every((l) => Array.isArray(l.taxIds));
}

/** Like `canSendCashDiscountLine`, for the freight discount (any payment method). */
export function canSendFreightDiscountLine(order: Pick<ProtoOrder, 'lines'>): boolean {
  const discounted = order.lines.filter((l) => (l.freightDiscount ?? 0) > 0);
  return discounted.length > 0 && discounted.every((l) => Array.isArray(l.taxIds));
}

/** One negative line per set of taxes for `amountOf` each line, so VAT drops with the discount as on the web bill. */
function discountLinesByTax(lines: ProtoOrder['lines'], amountOf: (line: ProtoOrder['lines'][number]) => number): { taxIds: number[]; amount: number; lines: ProtoOrder['lines'] }[] {
  const groups = new Map<string, { taxIds: number[]; amount: number; lines: ProtoOrder['lines'] }>();
  for (const line of lines) {
    const off = amountOf(line);
    if (off <= 0) continue;
    const taxIds = [...(line.taxIds ?? [])].sort((a, b) => a - b);
    const key = taxIds.join(',');
    const group = groups.get(key) ?? { taxIds, amount: 0, lines: [] };
    group.amount += off;
    group.lines.push(line);
    groups.set(key, group);
  }
  return [...groups.values()];
}

/**
 * End-of-bill cash discount lines: one negative line per set of taxes holding the cash discount, so VAT
 * drops with the discount exactly as on the web bill. With `includeFreight` the freight discount is added
 * to the same line (only when it has no line of its own). The label shows the % only when the set has no
 * freight discount and every line has the same %.
 */
function cashDiscountLines(order: Pick<ProtoOrder, 'lines' | 'ref' | 'paymentMethod'>, discount: NonNullable<CashDiscountLine>, includeFreight: boolean): Record<string, unknown>[] {
  return discountLinesByTax(order.lines, (line) => cashOff(line, order.paymentMethod) + (includeFreight ? freightOff(line) : 0)).map((g) => {
    const percents = new Set(g.lines.filter((l) => cashOff(l, order.paymentMethod) > 0).map((l) => l.cashDiscountPercent));
    const [percent] = percents;
    const hasFreight = includeFreight && g.lines.some((l) => freightOff(l) > 0);
    const label = !hasFreight && percents.size === 1 && percent !== undefined ? `ส่วนลดเงินสด ${percent}%` : 'ส่วนลดเงินสด';
    return {
      product_id: discount.productId,
      name: `${label} (ออเดอร์เว็บ ${order.ref})`,
      product_uom_qty: 1,
      price_unit: -round2(g.amount),
      [discount.taxField]: [[6, 0, g.taxIds]],
    };
  });
}

/** End-of-bill freight discount lines on their own "ส่วนลดค่าขนส่ง" product, one per set of taxes. */
function freightDiscountLines(order: Pick<ProtoOrder, 'lines' | 'ref'> & { carrier?: string }, freight: NonNullable<FreightDiscountLine>): Record<string, unknown>[] {
  return discountLinesByTax(order.lines, (line) => line.freightDiscount ?? 0).map((g) => ({
    product_id: freight.productId,
    name: `ส่วนลดค่าขนส่ง${order.carrier ? ` ${order.carrier}` : ''} (ออเดอร์เว็บ ${order.ref})`,
    product_uom_qty: 1,
    price_unit: -round2(g.amount),
    [freight.taxField]: [[6, 0, g.taxIds]],
  }));
}

/**
 * Maps web order lines to `sale.order.line` values.
 * A line bought in packs (e.g. "มัด 10 เส้น" × 2) goes out in that pack unit with the
 * pack price, so the warehouse sees packs; otherwise base units. The freight discount goes as its own
 * end-of-bill "ส่วนลดค่าขนส่ง" lines when `freight` is given (else it joins the "ส่วนลดเงินสด" line when
 * `discount` is given, else it is folded into the unit price). The cash discount goes as end-of-bill
 * "ส่วนลดเงินสด" lines when `discount` is given, else it is folded into the unit price.
 * Either way the Odoo total equals what the dealer paid
 * (folding may differ by a few satang from rounding, which then shows as MISMATCH).
 */
export function buildOrderLines(order: Pick<ProtoOrder, 'lines' | 'paymentMethod'> & { ref?: string; carrier?: string }, discount: CashDiscountLine = null, freight: FreightDiscountLine = null): Record<string, unknown>[] {
  const freightAsLines = Boolean(freight) && canSendFreightDiscountLine(order);
  const asLines = Boolean(discount) && canSendCashDiscountLine(order, !freightAsLines);
  const freightInCashLine = asLines && !freightAsLines;
  const products = order.lines.map((line) => {
    const freightPerUnit = !freightInCashLine && !freightAsLines && line.qty > 0 ? (line.freightDiscount ?? 0) / line.qty : 0;
    const net = line.unitPrice - (order.paymentMethod === 'CASH' && !asLines ? line.cashDiscountPerUnit ?? 0 : 0) - freightPerUnit;
    const inPacks = Boolean(line.unitId && line.unitQty && line.qty % line.unitQty === 0);
    const factor = inPacks ? line.qty / line.unitQty! : 1;
    return {
      product_id: line.productId,
      product_uom_qty: inPacks ? line.unitQty : line.qty,
      ...(inPacks ? { product_uom_id: line.unitId } : {}),
      price_unit: round2(net * factor),
    };
  });
  return [
    ...products,
    ...(asLines ? cashDiscountLines({ lines: order.lines, ref: order.ref ?? '', paymentMethod: order.paymentMethod }, discount!, freightInCashLine) : []),
    ...(freightAsLines ? freightDiscountLines({ lines: order.lines, ref: order.ref ?? '', carrier: order.carrier }, freight!) : []),
  ];
}

let taxFieldCache: string | null = null;

/** Name of the taxes field on `sale.order.line`: `tax_ids` on Odoo 19, `tax_id` before. Read once. */
export async function saleLineTaxField(): Promise<string> {
  if (taxFieldCache) return taxFieldCache;
  const fields = await odooRead<Record<string, unknown>>('sale.order.line', 'fields_get', [], { attributes: ['type'] });
  taxFieldCache = 'tax_ids' in fields ? 'tax_ids' : 'tax_id';
  return taxFieldCache;
}

/** Freight discount mode for this order: its own end-of-bill lines when the Odoo product is set up and the order allows it. */
async function freightDiscountLineFor(order: ProtoOrder): Promise<FreightDiscountLine> {
  const productId = freightDiscountProductId();
  if (!productId || !canSendFreightDiscountLine(order)) return null;
  return { productId, taxField: await saleLineTaxField() };
}

/** Cash discount mode for this order: end-of-bill lines when the Odoo product is set up and the order allows it. `freight`: the freight discount has its own line, so the cash line leaves it out. */
async function cashDiscountLineFor(order: ProtoOrder, freight: FreightDiscountLine): Promise<CashDiscountLine> {
  const productId = cashDiscountProductId();
  if (!productId || !canSendCashDiscountLine(order, !freight)) return null;
  return { productId, taxField: await saleLineTaxField() };
}

/** Free-text note on the SO: web order ref, promotion, coupon, dealer PO, delivery method, delivery address and the dealer's remark. */
export function buildOrderNote(order: ProtoOrder): string {
  return [
    `ออเดอร์เว็บ ${order.ref}`,
    order.promotion ? `โปรโมชัน: ${order.promotion.programName} · ${order.promotion.label}${order.promotion.freeProduct ? '' : ` เว็บคำนวณส่วนลด ${formatAmount(order.promotionDiscount ?? 0)} บาท`}` : '',
    order.coupon ? `คูปอง: ${order.coupon.code} (${order.coupon.programName}) เว็บคำนวณส่วนลด ${formatAmount(order.couponDiscount)} บาท` : '',
    order.poRef ? `เลขที่ใบสั่งซื้อของร้าน: ${order.poRef}` : '',
    `การจัดส่ง: ${order.carrier}`,
    (order.freightDiscount ?? 0) > 0 ? `ส่วนลดค่าขนส่ง ${formatAmount(order.freightDiscount!)} บาท (ค่าขนส่งเรียกเก็บแยก)` : '',
    `ส่งที่: ${order.address}`,
    order.note ? `หมายเหตุ: ${order.note}` : '',
  ].filter(Boolean).join('\n');
}

/** Totals within 1 satang count as equal. */
export function totalsMatch(odooTotal: number, webTotal: number): boolean {
  return Math.abs(odooTotal - webTotal) < 0.01;
}

/**
 * Odoo delivery method for the SO: the stored id, else (orders from before the id was stored)
 * the active method with the same name. None found: the SO goes without one and the note keeps the name.
 */
export async function carrierIdFor(order: Pick<ProtoOrder, 'carrier' | 'carrierId'>): Promise<number | null> {
  if (order.carrierId) return order.carrierId;
  if (!order.carrier) return null;
  return (await findCarrierByName(order.carrier))?.id ?? null;
}

const SO_FIELDS = ['id', 'name', 'state', 'amount_total', 'invoice_ids'];

async function findByRef(ref: string): Promise<SaleOrderRead | null> {
  const rows = await odooSearchRead<SaleOrderRead>('sale.order', [['client_order_ref', '=', ref]], SO_FIELDS, { limit: 1 });
  return rows[0] ?? null;
}

async function readById(id: number): Promise<SaleOrderRead> {
  const rows = await odooSearchRead<SaleOrderRead>('sale.order', [['id', '=', id]], SO_FIELDS, { limit: 1 });
  if (!rows[0]) throw new Error(`อ่าน sale.order #${id} ไม่ได้`);
  return rows[0];
}

/**
 * Draft customer invoice of a confirmed SO: the existing one, else one made with Odoo's
 * "Create invoice" wizard (regular invoice; every product is invoiced on ordered qty).
 * Safe to retry: an SO that already has an invoice gets no second one. Accounting posts it in Odoo.
 */
export async function ensureDraftInvoice(saleOrderId: number, invoiceIds: number[] = []): Promise<NonNullable<OdooSync['invoice']>> {
  let ids = invoiceIds;
  if (!ids.length) {
    const context = { active_model: 'sale.order', active_ids: [saleOrderId], active_id: saleOrderId };
    const created = await odooWrite<number | number[]>('sale.advance.payment.inv', 'create', [[{ advance_payment_method: 'delivered', sale_order_ids: [[6, 0, [saleOrderId]]] }]], { context });
    await odooWrite<unknown>('sale.advance.payment.inv', 'create_invoices', [[Array.isArray(created) ? created[0] : created]], { context });
    ids = (await readById(saleOrderId)).invoice_ids ?? [];
  }
  const [invoice] = ids.length
    ? await odooSearchRead<InvoiceRead>('account.move', [['id', 'in', ids], ['move_type', '=', 'out_invoice']], ['id', 'name', 'state'], { order: 'id desc', limit: 1 })
    : [];
  if (!invoice) throw new Error('Odoo ไม่ได้สร้างใบแจ้งหนี้ให้ใบสั่งขายนี้');
  // A draft has no number yet ("/" or empty) until accounting posts it.
  return { id: invoice.id, name: invoice.name && invoice.name !== '/' ? invoice.name : null, state: invoice.state };
}

/**
 * Creates and confirms the SO for `order`, or returns the existing one with the same
 * `client_order_ref` (safe to retry). The promotion and the coupon are applied through Odoo's wizards while the
 * SO is still a draft. Then a draft invoice is made; if that fails the SO still counts as sent and
 * `invoiceError` says why (the admin can retry). The result compares Odoo's total with the web total.
 */
export async function pushOrderToOdoo(order: ProtoOrder, partnerId: number): Promise<OdooSync> {
  let so = await findByRef(order.ref);
  if (!so) {
    const salesperson = await salespersonFor(partnerId);
    const carrierId = await carrierIdFor(order);
    const freight = await freightDiscountLineFor(order);
    const discount = await cashDiscountLineFor(order, freight);
    const created = await odooWrite<number | number[]>('sale.order', 'create', [[{
      partner_id: partnerId,
      user_id: salesperson,
      client_order_ref: order.ref,
      origin: 'Web',
      ...(order.odooPricelistId ? { pricelist_id: order.odooPricelistId } : {}),
      ...(carrierId ? { carrier_id: carrierId } : {}),
      note: buildOrderNote(order),
      order_line: buildOrderLines(order, discount, freight).map((values) => [0, 0, values]),
    }]]);
    so = await readById(Array.isArray(created) ? created[0] : created);
  }
  if (so.state === 'draft' || so.state === 'sent') {
    // The promotion first: Odoo's reward wizard picks among automatic rewards, the coupon is a code on top.
    if (order.promotion) await applyPromotionToOrder(so.id, order.promotion.rewardId);
    if (order.coupon) await applyCouponToOrder(so.id, order.coupon.code, order.coupon.programId);
    await odooWrite<boolean>('sale.order', 'action_confirm', [[so.id]]);
    so = await readById(so.id);
  }
  let invoice: OdooSync['invoice'] = null;
  let invoiceError: string | null = null;
  try {
    invoice = await ensureDraftInvoice(so.id, so.invoice_ids);
  } catch (error) {
    invoiceError = error instanceof Error ? error.message : String(error);
  }
  return {
    status: totalsMatch(so.amount_total, order.total) ? 'SYNCED' : 'MISMATCH',
    saleOrderId: so.id,
    saleOrderName: so.name,
    amountTotal: so.amount_total,
    error: null,
    invoice,
    invoiceError,
    at: new Date().toISOString(),
  };
}
