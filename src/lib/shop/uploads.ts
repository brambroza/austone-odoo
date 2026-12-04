/**
 * Dealer-uploaded images in private Supabase Storage buckets (served only via the app's routes):
 * transfer slips (`slips`) and dealer profile pictures (`avatars`).
 */
import { db } from '@/lib/db/client';

const BUCKET = 'slips';
const AVATAR_BUCKET = 'avatars';
const ALLOWED: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
/** Vercel caps a request body at 4.5 MB, so stay under it. */
export const MAX_UPLOAD_BYTES = 4 * 1024 * 1024;
/** The browser shrinks the picture before upload; this only stops oversized raw files. */
export const MAX_AVATAR_BYTES = 2 * 1024 * 1024;
const NAME_PATTERN = /^[a-z0-9]+-[a-z0-9]+\.(jpg|png|webp)$/i;
/** Same shape as slip names: `<dealerId>-<time>.<ext>`. Shared with profile sanitising. */
export const AVATAR_NAME = NAME_PATTERN;

type SaveResult = { ok: true; name: string } | { ok: false; reason: string };

/** Detects the real image type from the first bytes, so a renamed file cannot pass as an image. */
export function sniffImageType(bytes: Uint8Array): string | null {
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
  if (String.fromCharCode(...bytes.slice(0, 4)) === 'RIFF' && String.fromCharCode(...bytes.slice(8, 12)) === 'WEBP') return 'image/webp';
  return null;
}

/** Validates an image upload and stores it as `<ownerId>-<time>.<ext>` in `bucket`. */
async function saveImage(bucket: string, ownerId: string, file: File, maxBytes: number, failMessage: string): Promise<SaveResult> {
  if (file.size === 0) return { ok: false, reason: 'ไฟล์ว่าง' };
  if (file.size > maxBytes) return { ok: false, reason: `ไฟล์ใหญ่เกิน ${maxBytes / 1024 / 1024} MB` };
  const bytes = new Uint8Array(await file.arrayBuffer());
  const type = sniffImageType(bytes);
  const ext = type ? ALLOWED[type] : undefined;
  if (!type || !ext) return { ok: false, reason: 'รองรับเฉพาะรูป JPG, PNG, WebP' };
  const name = `${ownerId.replace(/[^a-z0-9]/gi, '')}-${Date.now().toString(36)}.${ext}`;
  const { error } = await db().storage.from(bucket).upload(name, bytes, { contentType: type, upsert: false });
  if (error) {
    console.error(`[${bucket}] upload failed`, error.message);
    return { ok: false, reason: failMessage };
  }
  return { ok: true, name };
}

async function readImage(bucket: string, name: string): Promise<{ body: Buffer; contentType: string } | null> {
  if (!NAME_PATTERN.test(name)) return null;
  const { data, error } = await db().storage.from(bucket).download(name);
  if (error || !data) return null;
  const ext = name.split('.').pop()!.toLowerCase();
  return { body: Buffer.from(await data.arrayBuffer()), contentType: ext === 'jpg' ? 'image/jpeg' : `image/${ext}` };
}

async function deleteImage(bucket: string, name: string): Promise<void> {
  if (!NAME_PATTERN.test(name)) return;
  const { error } = await db().storage.from(bucket).remove([name]);
  if (error) console.error(`[${bucket}] delete failed`, error.message);
}

/** Validates and stores an uploaded slip. Returns the stored file name or a Thai error message. */
export function saveSlip(orderId: string, file: File): Promise<SaveResult> {
  return saveImage(BUCKET, orderId, file, MAX_UPLOAD_BYTES, 'อัปโหลดสลิปไม่สำเร็จ กรุณาลองใหม่');
}

/** Reads a stored slip by its file name (validated against a strict pattern). */
export function readSlip(name: string) {
  return readImage(BUCKET, name);
}

/** Removes a slip that was replaced by a newer upload. Failures are only logged. */
export function deleteSlip(name: string): Promise<void> {
  return deleteImage(BUCKET, name);
}

/** Validates and stores a dealer profile picture. */
export function saveAvatar(dealerId: string, file: File): Promise<SaveResult> {
  return saveImage(AVATAR_BUCKET, dealerId, file, MAX_AVATAR_BYTES, 'อัปโหลดรูปไม่สำเร็จ กรุณาลองใหม่');
}

/** Reads a stored profile picture by its file name. */
export function readAvatar(name: string) {
  return readImage(AVATAR_BUCKET, name);
}

/** Removes a replaced profile picture. Failures are only logged. */
export function deleteAvatar(name: string): Promise<void> {
  return deleteImage(AVATAR_BUCKET, name);
}

const LANDING_BUCKET = 'landing';
/** Landing artwork can be large (wide banners); stays under the 6 MB server-action body limit. */
export const MAX_LANDING_BYTES = 4 * 1024 * 1024;

/** Validates and stores an image uploaded from `/admin/landing`. Names look like `landing-<time>.webp`. */
export function saveLandingImage(file: File): Promise<SaveResult> {
  return saveImage(LANDING_BUCKET, 'landing', file, MAX_LANDING_BYTES, 'อัปโหลดรูปไม่สำเร็จ กรุณาลองใหม่');
}

/** Reads a stored landing image by its file name. Payment QR files share the bucket but are not public. */
export async function readLandingImage(name: string) {
  if (PAYMENT_QR_NAME.test(name)) return null;
  return readImage(LANDING_BUCKET, name);
}

/** Uploaded landing images, newest first (for the picker in the back office). Empty when storage fails. */
export async function listLandingImages(limit = 60): Promise<string[]> {
  const { data, error } = await db().storage.from(LANDING_BUCKET).list('', { limit, sortBy: { column: 'created_at', order: 'desc' } });
  if (error || !data) return [];
  return data.map((f) => f.name).filter((n) => NAME_PATTERN.test(n) && !PAYMENT_QR_NAME.test(n));
}

const PAYMENT_QR_OWNER = 'paymentqr';
/** Bank / PromptPay QR shown at checkout: `paymentqr-<time>.<ext>`, kept in the landing bucket (no extra bucket to create). */
export const PAYMENT_QR_NAME = /^paymentqr-[a-z0-9]+\.(jpg|png|webp)$/i;
/** A QR picture is small; this only stops oversized raw files. */
export const MAX_PAYMENT_QR_BYTES = 2 * 1024 * 1024;

/** Validates and stores the payment QR uploaded from `/admin/settings`. */
export function savePaymentQrImage(file: File): Promise<SaveResult> {
  return saveImage(LANDING_BUCKET, PAYMENT_QR_OWNER, file, MAX_PAYMENT_QR_BYTES, 'อัปโหลด QR ไม่สำเร็จ กรุณาลองใหม่');
}

/** Reads the payment QR by its file name; any other file in the bucket is refused. */
export async function readPaymentQrImage(name: string) {
  if (!PAYMENT_QR_NAME.test(name)) return null;
  return readImage(LANDING_BUCKET, name);
}

/** Removes a payment QR that was replaced or taken down. Failures are only logged. */
export async function deletePaymentQrImage(name: string): Promise<void> {
  if (!PAYMENT_QR_NAME.test(name)) return;
  await deleteImage(LANDING_BUCKET, name);
}
