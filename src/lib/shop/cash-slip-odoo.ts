/**
 * Sends the transfer slip of a cash order to Odoo: one internal chatter note (payment summary, the
 * slip shown in the body and attached) on the sale order and on every invoice of it. The outcome is
 * kept on `payment.odoo`, so a resend posts only what is still missing. Never throws: an Odoo that is
 * down or read-only leaves `error` on the log and the admin resends from the order drawer.
 */
import { buildCashSlipNote, postNote, type NoteAttachment } from '@/lib/odoo/chatter';
import { cashSlip, orderInvoiceIds } from './credit-payment';
import * as store from './store';
import { readSlip } from './uploads';
import type { CashSlipOdooLog, ProtoOrder } from './types';

type SlipOrder = Pick<ProtoOrder, 'paymentMethod' | 'payment' | 'status' | 'odoo'>;

/** A cash order with a slip, not cancelled, whose sale order exists in Odoo. */
export function canLogCashSlip(order: SlipOrder): boolean {
  return Boolean(cashSlip(order)) && order.status !== 'CANCELLED' && Boolean(order.odoo?.saleOrderId);
}

/** Invoices of the order that do not carry the slip note yet. */
export function invoicesMissingCashSlip(order: Pick<ProtoOrder, 'payment' | 'odoo'>): number[] {
  const posted = order.payment.odoo?.invoiceMessages ?? {};
  return orderInvoiceIds(order).filter((id) => !posted[String(id)]);
}

/** Never sent, the last try failed, or an invoice (maybe made later in Odoo) has no note yet. */
export function cashSlipNeedsLog(order: SlipOrder): boolean {
  if (!canLogCashSlip(order)) return false;
  const log = order.payment.odoo;
  return !log || Boolean(log.error) || !log.messageId || invoicesMissingCashSlip(order).length > 0;
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Posts what is still missing, stores the log, never throws. Null when there is nothing to log. */
export async function logCashSlipToOdoo(order: ProtoOrder): Promise<CashSlipOdooLog | null> {
  const slip = cashSlip(order);
  const saleOrderId = order.odoo?.saleOrderId;
  if (!slip || !saleOrderId || !canLogCashSlip(order)) return null;
  const previous = order.payment.odoo ?? null;
  const pendingInvoices = invoicesMissingCashSlip(order);
  if (previous && !previous.error && previous.messageId && pendingInvoices.length === 0) return previous;

  let messageId = previous?.messageId ?? null;
  const invoiceMessages: Record<string, number> = { ...(previous?.invoiceMessages ?? {}) };
  const errors: string[] = [];
  try {
    const attachment = await slipAttachment(order, slip.file);
    const body = buildCashSlipNote(order, slip);
    if (!messageId) {
      try {
        messageId = await postNote('sale.order', saleOrderId, body, attachment);
      } catch (error) {
        errors.push(`ใบสั่งขาย: ${message(error)}`);
      }
    }
    for (const invoiceId of pendingInvoices) {
      try {
        invoiceMessages[String(invoiceId)] = await postNote('account.move', invoiceId, body, attachment);
      } catch (error) {
        errors.push(`ใบแจ้งหนี้ ${invoiceId}: ${message(error)}`);
      }
    }
  } catch (error) {
    errors.push(message(error));
  }
  const log: CashSlipOdooLog = { messageId, invoiceMessages, error: errors.length ? errors.join(' · ') : null, at: new Date().toISOString() };
  try {
    await store.setCashSlipOdooLog(order.id, log);
  } catch (error) {
    console.error('[cash-slip] could not store the Odoo log', message(error));
  }
  return log;
}

/** The stored slip as a chatter attachment named after the order; throws when the file cannot be read. */
async function slipAttachment(order: Pick<ProtoOrder, 'ref'>, file: string): Promise<NoteAttachment> {
  const slip = await readSlip(file);
  if (!slip) throw new Error('อ่านไฟล์สลิปจากที่เก็บไม่ได้');
  const ext = file.split('.').pop() ?? 'jpg';
  return { name: `slip-${order.ref}.${ext}`, mimetype: slip.contentType, body: slip.body };
}
