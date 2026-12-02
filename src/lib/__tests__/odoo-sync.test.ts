import { describe, expect, it, vi } from 'vitest';
import type { ProtoOrder } from '@/lib/shop/types';

vi.mock('@/lib/dealers/repo', () => ({ getDealer: vi.fn(), findDealerByPartnerId: vi.fn() }));
vi.mock('@/lib/odoo/dealer-partner', () => ({ ensureDealerPartner: vi.fn() }));
vi.mock('@/lib/odoo/sale-order', () => ({ pushOrderToOdoo: vi.fn() }));
vi.mock('@/lib/shop/dealer', () => ({ profileFromDealer: vi.fn() }));
vi.mock('@/lib/shop/store', () => ({ setOdooSync: vi.fn() }));
vi.mock('@/lib/shop/cash-slip-odoo', () => ({ logCashSlipToOdoo: vi.fn() }));

const { canSyncOrder, dealerIdFromSession, partnerIdFromSession, syncOrderToOdoo } = await import('@/lib/shop/odoo-sync');
const { pushOrderToOdoo } = await import('@/lib/odoo/sale-order');
const { logCashSlipToOdoo } = await import('@/lib/shop/cash-slip-odoo');
const store = await import('@/lib/shop/store');

const order = (o: Partial<ProtoOrder>) => ({ status: 'PREPARING', sessionId: 'dealer:d1', ...o }) as ProtoOrder;

describe('odoo sync eligibility', () => {
  it('reads the dealer id only from dealer sessions', () => {
    expect(dealerIdFromSession('dealer:cmvropor90001ab8iu8195vrt')).toBe('cmvropor90001ab8iu8195vrt');
    expect(dealerIdFromSession('staff:u1:42')).toBeNull();
  });

  it('reads the Odoo partner id only from staff orders placed for an Odoo customer', () => {
    expect(partnerIdFromSession('staff:u1:186')).toBe(186);
    expect(partnerIdFromSession('staff:u1:demo')).toBeNull();
    expect(partnerIdFromSession('dealer:d1')).toBeNull();
    expect(partnerIdFromSession('staff:u1:0')).toBeNull();
  });

  it('allows staff orders for an Odoo customer, but not the demo view', () => {
    expect(canSyncOrder(order({ sessionId: 'staff:u1:186' }))).toBe(true);
    expect(canSyncOrder(order({ sessionId: 'staff:u1:demo' }))).toBe(false);
  });

  it('allows confirmed dealer orders that are not yet in Odoo', () => {
    expect(canSyncOrder(order({}))).toBe(true);
    expect(canSyncOrder(order({ status: 'SHIPPED', odoo: { status: 'FAILED' } as ProtoOrder['odoo'] }))).toBe(true);
  });

  it('allows a retry when the SO is in Odoo but its draft invoice failed', () => {
    expect(canSyncOrder(order({ odoo: { status: 'SYNCED', invoiceError: 'no invoiceable line' } as ProtoOrder['odoo'] }))).toBe(true);
    expect(canSyncOrder(order({ odoo: { status: 'SYNCED', invoice: { id: 5, name: null, state: 'draft' }, invoiceError: null } as ProtoOrder['odoo'] }))).toBe(false);
  });

  it('skips pending, cancelled, staff test orders and orders already in Odoo', () => {
    expect(canSyncOrder(order({ status: 'PENDING' }))).toBe(false);
    expect(canSyncOrder(order({ status: 'CANCELLED' }))).toBe(false);
    expect(canSyncOrder(order({ odoo: { status: 'SYNCED' } as ProtoOrder['odoo'] }))).toBe(false);
    expect(canSyncOrder(order({ odoo: { status: 'MISMATCH' } as ProtoOrder['odoo'] }))).toBe(false);
  });
});

describe('syncOrderToOdoo', () => {
  const pushed = { status: 'SYNCED' as const, saleOrderId: 77, saleOrderName: 'S00077', amountTotal: 100, error: null, invoice: { id: 5, name: null, state: 'draft' }, at: '2026-12-01T00:00:00.000Z' };

  it('stores the result, then sends the cash slip with the fresh Odoo ids', async () => {
    vi.mocked(pushOrderToOdoo).mockResolvedValueOnce(pushed);
    const o = order({ id: 'o1', sessionId: 'staff:u1:186' });
    expect(await syncOrderToOdoo(o)).toEqual(pushed);
    expect(store.setOdooSync).toHaveBeenCalledWith('o1', pushed);
    expect(logCashSlipToOdoo).toHaveBeenCalledWith({ ...o, odoo: pushed });
  });

  it('does not send the slip when the push made no sale order', async () => {
    vi.mocked(logCashSlipToOdoo).mockClear();
    vi.mocked(pushOrderToOdoo).mockRejectedValueOnce(new Error('Odoo down'));
    const result = await syncOrderToOdoo(order({ id: 'o2', sessionId: 'staff:u1:186' }));
    expect(result).toMatchObject({ status: 'FAILED', saleOrderId: null, error: 'Odoo down' });
    expect(logCashSlipToOdoo).not.toHaveBeenCalled();
  });
});
