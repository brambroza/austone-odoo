/**
 * Bank / PromptPay QR picture dealers scan to pay a cash order. An admin uploads it on
 * /admin/settings; the file name and an optional caption live in `AppSetting` (key `payment-qr`).
 * No row, or a broken one, means no QR is shown and checkout keeps the bank account list only.
 */
import { getSetting, putSetting, deleteSetting } from '@/lib/settings/repo';
import { PAYMENT_QR_NAME } from '@/lib/shop/uploads';

export const PAYMENT_QR_KEY = 'payment-qr';
/** Longest caption accepted under the QR (e.g. account name). */
export const MAX_PAYMENT_QR_LABEL = 80;
const CACHE_MS = 30_000;

export type PaymentQr = {
  /** Stored file name (`paymentqr-<time>.<ext>`), or null when no QR is set. */
  file: string | null;
  /** Caption under the picture, e.g. "พร้อมเพย์ บจก. ..." (may be empty). */
  label: string;
  updatedAt: string | null;
  updatedById: string | null;
};

/** What the shop pages need to draw the QR. */
export type PaymentQrView = { src: string; label: string };

type StoredPaymentQr = { file?: unknown; label?: unknown };

let cache: { value: PaymentQr; expiresAt: number } | null = null;

/** File name and caption from a stored value; a name outside the strict pattern is dropped. */
export function parsePaymentQr(raw: unknown): Pick<PaymentQr, 'file' | 'label'> {
  const stored = (raw && typeof raw === 'object' ? raw : {}) as StoredPaymentQr;
  const file = typeof stored.file === 'string' && PAYMENT_QR_NAME.test(stored.file) ? stored.file : null;
  const label = typeof stored.label === 'string' ? stored.label.trim().slice(0, MAX_PAYMENT_QR_LABEL) : '';
  return { file, label };
}

/** URL the app serves a stored QR from (signed-in users only). */
export function paymentQrUrl(file: string): string {
  return `/api/payment-qr/${file}`;
}

/** QR setting in use (cached 30 s). Never throws: storage trouble means "no QR". */
export async function getPaymentQr(): Promise<PaymentQr> {
  if (cache && cache.expiresAt > Date.now()) return cache.value;
  let value: PaymentQr = { file: null, label: '', updatedAt: null, updatedById: null };
  try {
    const row = await getSetting<StoredPaymentQr>(PAYMENT_QR_KEY);
    if (row) value = { ...parsePaymentQr(row.value), updatedAt: row.updatedAt, updatedById: row.updatedById };
  } catch (error) {
    console.warn('[payment-qr] setting unavailable, hiding QR', error instanceof Error ? error.message : error);
  }
  cache = { value, expiresAt: Date.now() + CACHE_MS };
  return value;
}

/** QR for the checkout and order pages, or null when none is set. */
export async function getPaymentQrView(): Promise<PaymentQrView | null> {
  const qr = await getPaymentQr();
  return qr.file ? { src: paymentQrUrl(qr.file), label: qr.label } : null;
}

/** Saves the QR file name and caption, then drops the cache. */
export async function savePaymentQr(input: { file: string; label: string }, updatedById: string): Promise<void> {
  const parsed = parsePaymentQr(input);
  if (!parsed.file) throw new Error('invalid payment QR file name');
  await putSetting(PAYMENT_QR_KEY, parsed, updatedById);
  cache = null;
}

/** Takes the QR down (checkout shows bank accounts only). */
export async function clearPaymentQr(): Promise<void> {
  await deleteSetting(PAYMENT_QR_KEY);
  cache = null;
}

/** Test hook. */
export function invalidatePaymentQr(): void {
  cache = null;
}
