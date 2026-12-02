/**
 * Posts internal notes ("log messages") to Odoo's chatter for web events, with the dealer's
 * slip attached, so sales and accounting see the payment on the sale order and on its invoice.
 * Writes go through `odooWrite` (allow-listed; only when ODOO_READ_ONLY=false).
 */
import { createHash } from 'node:crypto';
import { formatAmount } from '@/lib/money';
import type { CreditPayment, ProtoOrder } from '@/lib/shop/types';
import { odooRead, odooSearchRead, odooWrite } from './rpc';

/** Image attached to the note: file name, MIME type and raw bytes. */
export type NoteAttachment = { name: string; mimetype: string; body: Buffer };

/** Escapes text for the HTML body of a chatter note. */
export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] ?? c));
}

const dateTime = (iso: string) => new Date(iso).toLocaleString('th-TH', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Bangkok' });

/** Which credit-payment event the note describes. */
export type CreditPaymentEvent = 'SUBMITTED' | 'VERIFIED' | 'REJECTED';

const EVENT_TITLE: Record<CreditPaymentEvent, string> = {
  SUBMITTED: 'ดีลเลอร์แจ้งโอนชำระ (ออเดอร์เครดิต) จากเว็บ',
  VERIFIED: 'แอดมินตรวจสลิปชำระเครดิตแล้ว ยอดถูกต้อง',
  REJECTED: 'แอดมินปฏิเสธสลิปชำระเครดิต',
};

/**
 * HTML body of the chatter note for a credit payment event: who, how much, when, the dealer's remark,
 * and for a rejection its reason. Pure, so it can be tested without Odoo.
 */
export function buildCreditPaymentNote(order: Pick<ProtoOrder, 'ref' | 'dealerName' | 'total'>, payment: CreditPayment, event: CreditPaymentEvent, extra: { outstanding?: number; reviewer?: string | null } = {}): string {
  const rows: [string, string][] = [
    ['ออเดอร์เว็บ', order.ref],
    ['ร้าน', order.dealerName],
    ['ยอดที่แจ้งโอน', `${formatAmount(payment.amount)} บาท`],
    ['แจ้งเมื่อ', dateTime(payment.uploadedAt)],
  ];
  if (extra.outstanding !== undefined) rows.push(['ยอดค้างก่อนรายการนี้', `${formatAmount(extra.outstanding)} บาท`]);
  if (payment.note) rows.push(['หมายเหตุจากร้าน', payment.note]);
  if (event !== 'SUBMITTED' && payment.reviewedAt) rows.push(['ตรวจเมื่อ', dateTime(payment.reviewedAt)]);
  if (extra.reviewer) rows.push(['ตรวจโดย', extra.reviewer]);
  if (event === 'REJECTED' && payment.rejectReason) rows.push(['เหตุผล', payment.rejectReason]);
  const list = rows.map(([k, v]) => `<li><b>${escapeHtml(k)}:</b> ${escapeHtml(v)}</li>`).join('');
  const footer = event === 'SUBMITTED'
    ? 'สลิปแสดงอยู่ในข้อความนี้ · บัญชีตรวจเงินเข้าแล้วลงรับชำระ (Register Payment) ในใบแจ้งหนี้ · สถานะบนเว็บจะเป็น “ชำระแล้ว” อัตโนมัติ'
    : event === 'VERIFIED' ? 'บัญชีลงรับชำระในใบแจ้งหนี้ได้เลย' : 'ร้านต้องส่งสลิปใหม่จากหน้าออเดอร์บนเว็บ';
  return `<p><b>${escapeHtml(EVENT_TITLE[event])}</b></p><ul>${list}</ul><p>${escapeHtml(footer)}</p>`;
}

/**
 * HTML body of the chatter note that carries the transfer slip of a cash order: order, shop, amount,
 * when the slip was attached and when the admin checked it. Pure, so it can be tested without Odoo.
 */
export function buildCashSlipNote(order: Pick<ProtoOrder, 'ref' | 'dealerName' | 'total'>, slip: { uploadedAt: string | null; verifiedAt: string | null }): string {
  const rows: [string, string][] = [
    ['ออเดอร์เว็บ', order.ref],
    ['ร้าน', order.dealerName],
    ['ยอดชำระ', `${formatAmount(order.total)} บาท`],
  ];
  if (slip.uploadedAt) rows.push(['แนบสลิปเมื่อ', dateTime(slip.uploadedAt)]);
  if (slip.verifiedAt) rows.push(['แอดมินตรวจสลิปเมื่อ', dateTime(slip.verifiedAt)]);
  const list = rows.map(([k, v]) => `<li><b>${escapeHtml(k)}:</b> ${escapeHtml(v)}</li>`).join('');
  const title = slip.verifiedAt ? 'ชำระเงินสด (โอนเงิน) จากเว็บ · แอดมินตรวจสลิปแล้ว' : 'ชำระเงินสด (โอนเงิน) จากเว็บ';
  const footer = 'สลิปแสดงอยู่ในข้อความนี้ · บัญชีตรวจเงินเข้าแล้วลงรับชำระ (Register Payment) ในใบแจ้งหนี้ · สถานะบนเว็บจะเป็น “ชำระแล้ว” อัตโนมัติ';
  return `<p><b>${escapeHtml(title)}</b></p><ul>${list}</ul><p>${escapeHtml(footer)}</p>`;
}

let contentFieldCache: 'datas' | 'raw' | null = null;

/**
 * Field that takes the file content of an `ir.attachment` over RPC (base64 either way):
 * `datas` up to Odoo 18, `raw` on Odoo 19+ where `datas` no longer exists. Read once per process.
 */
export async function attachmentContentField(): Promise<'datas' | 'raw'> {
  if (contentFieldCache) return contentFieldCache;
  const fields = await odooRead<Record<string, unknown>>('ir.attachment', 'fields_get', [], { attributes: ['type'] });
  contentFieldCache = 'datas' in fields ? 'datas' : 'raw';
  return contentFieldCache;
}

/** What Odoo reports about a stored `ir.attachment` (`false` over RPC when a value is empty). */
export type StoredAttachment = { file_size?: number | false; checksum?: string | false };

const sha1 = (data: Buffer | string) => createHash('sha1').update(data).digest('hex');

/**
 * Null when the stored file is usable, otherwise the reason. Sizes are never required to match for
 * pictures: Odoo re-encodes any image with a side over 1920 px, which nearly every phone slip has.
 */
export function storedAttachmentProblem(sent: NoteAttachment, stored: StoredAttachment | undefined): string | null {
  const size = stored?.file_size || 0;
  if (!size) return 'ไฟล์ว่าง 0 ไบต์';
  const checksum = stored?.checksum || null;
  const base64 = sent.body.toString('base64');
  if (checksum ? checksum === sha1(base64) : size === base64.length) return 'Odoo เก็บข้อความ base64 แทนไฟล์จริง';
  if (checksum ? checksum === sha1(sent.body) : size === sent.body.length) return null;
  if (sent.mimetype.startsWith('image/')) return null; // Odoo resized the picture
  return `ได้ ${size} จาก ${sent.body.length} ไบต์`;
}

/** A usable file of the same name already stored on the record (left by an earlier try), oldest first. */
async function existingAttachmentId(model: string, id: number, attachment: NoteAttachment): Promise<number | null> {
  const rows = await odooSearchRead<StoredAttachment & { id: number }>('ir.attachment', [['res_model', '=', model], ['res_id', '=', id], ['name', '=', attachment.name]], ['file_size', 'checksum'], { order: 'id asc' });
  return rows.find((row) => !storedAttachmentProblem(attachment, row))?.id ?? null;
}

/**
 * Stores `attachment` as an `ir.attachment` of `model`/`id` and returns its id; a usable file of that
 * name already on the record is reused, so a resend never leaves a second copy. After creating, the file
 * is read back and checked (Odoo ignores unknown fields silently, which would leave an empty file).
 */
export async function uploadAttachment(model: string, id: number, attachment: NoteAttachment): Promise<number> {
  const existing = await existingAttachmentId(model, id, attachment);
  if (existing) return existing;
  const field = await attachmentContentField();
  const created = await odooWrite<number | number[]>('ir.attachment', 'create', [[{
    name: attachment.name, mimetype: attachment.mimetype, [field]: attachment.body.toString('base64'), res_model: model, res_id: id,
  }]]);
  const attachmentId = Array.isArray(created) ? created[0] : created;
  const [stored] = await odooRead<StoredAttachment[]>('ir.attachment', 'read', [[attachmentId], ['file_size', 'checksum']]);
  const problem = storedAttachmentProblem(attachment, stored);
  if (problem) throw new Error(`Odoo เก็บไฟล์สลิปไม่ถูกต้อง (${problem} · ฟิลด์ ${field})`);
  return attachmentId;
}

/** Picture of an uploaded image attachment for the note body; clicking it opens the full-size image. */
export function attachmentPreviewHtml(attachmentId: number, name: string): string {
  const src = `/web/image/${attachmentId}`;
  return `<p><a href="${src}" target="_blank"><img src="${src}" alt="${escapeHtml(name)}" style="max-width:320px;height:auto"/></a></p>`;
}

/**
 * Posts one internal note (`mail.mt_note`, no e-mail to followers) on `model`/`id`, with `attachment`
 * stored as an `ir.attachment` of that record first; an image attachment is also shown inside the body.
 * `body` is HTML (`body_is_html`, Odoo 17+; without it Odoo escapes the markup and shows the tags as text).
 * Returns the new `mail.message` id.
 */
export async function postNote(model: 'sale.order' | 'account.move', id: number, body: string, attachment?: NoteAttachment | null): Promise<number> {
  const attachmentIds: number[] = attachment ? [await uploadAttachment(model, id, attachment)] : [];
  const html = attachment && attachment.mimetype.startsWith('image/') ? body + attachmentPreviewHtml(attachmentIds[0], attachment.name) : body;
  const message = await odooWrite<number | number[] | { id: number }>(model, 'message_post', [[id]], {
    body: html, body_is_html: true, message_type: 'comment', subtype_xmlid: 'mail.mt_note', ...(attachmentIds.length ? { attachment_ids: attachmentIds } : {}),
  });
  if (typeof message === 'number') return message;
  if (Array.isArray(message)) return message[0];
  return message?.id ?? 0;
}
