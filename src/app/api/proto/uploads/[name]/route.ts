import { NextResponse } from 'next/server';
import { readSlip } from '@/lib/shop/uploads';
import { getCurrentUser } from '@/lib/auth/session';
import { isBackofficeRole, type Role } from '@/lib/auth/roles';
import { dealerScopeKey } from '@/lib/shop/dealer';
import * as store from '@/lib/shop/store';
import { orderSlipFiles } from '@/lib/shop/credit-payment';

/**
 * True when `name` is a slip on one of the dealer's own orders. Slip names are `<owner>-<time>.<ext>`:
 * a slip sent from the order page is owned by the order id, one attached at checkout (stored before
 * the order exists) by the dealer's scope key.
 */
async function dealerOwnsSlip(scope: string, name: string): Promise<boolean> {
  const prefix = name.split('-')[0];
  const byId = await store.getOrder(scope, prefix);
  if (byId) return orderSlipFiles(byId).includes(name);
  if (prefix !== scope.replace(/[^a-z0-9]/gi, '')) return false;
  const orders = await store.listOrders(scope);
  return orders.some((order) => orderSlipFiles(order).includes(name));
}

/**
 * Serves prototype slip images to back-office staff, or to the dealer whose order
 * the slip is attached to (cash slip or a credit payment slip). File names are strictly validated in `readSlip`.
 */
export async function GET(_request: Request, { params }: { params: Promise<{ name: string }> }) {
  const { name } = await params;
  const user = await getCurrentUser();
  if (!user) return new NextResponse('unauthorized', { status: 401 });
  if (!isBackofficeRole(user.role as Role)) {
    const scope = await dealerScopeKey();
    if (!scope || !(await dealerOwnsSlip(scope, name))) return new NextResponse('not found', { status: 404 });
  }
  const slip = await readSlip(name);
  if (!slip) return new NextResponse('not found', { status: 404 });
  return new NextResponse(new Uint8Array(slip.body), { headers: { 'Content-Type': slip.contentType, 'Cache-Control': 'private, max-age=3600' } });
}
