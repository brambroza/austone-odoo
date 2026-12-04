import { NextResponse } from 'next/server';
import { getCurrentUser } from '@/lib/auth/session';
import { readPaymentQrImage } from '@/lib/shop/uploads';

/**
 * Serves the bank / PromptPay QR uploaded on `/admin/settings` to signed-in users (dealers at
 * checkout, staff in the back office). File names are validated in `readPaymentQrImage`;
 * each upload gets a new name, so the browser may cache it.
 */
export async function GET(_request: Request, { params }: { params: Promise<{ name: string }> }) {
  const { name } = await params;
  const user = await getCurrentUser();
  if (!user) return new NextResponse('unauthorized', { status: 401 });
  const image = await readPaymentQrImage(name);
  if (!image) return new NextResponse('not found', { status: 404 });
  return new NextResponse(new Uint8Array(image.body), { headers: { 'Content-Type': image.contentType, 'Cache-Control': 'private, max-age=86400, immutable', 'X-Content-Type-Options': 'nosniff' } });
}
