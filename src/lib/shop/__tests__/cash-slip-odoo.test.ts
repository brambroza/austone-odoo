import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CashSlipOdooLog, OdooSync, ProtoOrder } from '@/lib/shop/types';

const postNote = vi.fn();
const readSlip = vi.fn();
const setCashSlipOdooLog = vi.fn();

vi.mock('@/lib/odoo/chatter', () => ({ postNote: (...args: unknown[]) => postNote(...args), buildCashSlipNote: () => '<p>note</p>' }));
vi.mock('@/lib/shop/uploads', () => ({ readSlip: (name: string) => readSlip(name) }));
vi.mock('@/lib/shop/store', () => ({ setCashSlipOdooLog: (...args: unknown[]) => setCashSlipOdooLog(...args) }));

const { canLogCashSlip, cashSlipNeedsLog, invoicesMissingCashSlip, logCashSlipToOdoo } = await import('@/lib/shop/cash-slip-odoo');

const sync = (o: Partial<OdooSync> = {}): OdooSync => ({ status: 'SYNCED', saleOrderId: 77, saleOrderName: 'S00077', amountTotal: 5000, error: null, at: '', invoice: { id: 5, name: null, state: 'draft' }, ...o });
const twoInvoices = sync({ progress: { deliveryStatus: 'full', checkedAt: '', invoices: [{ id: 5, name: 'INV/1', paymentState: 'not_paid', amountResidual: 1, dueDate: null }, { id: 6, name: 'INV/2', paymentState: 'not_paid', amountResidual: 1, dueDate: null }] } });

function order(overrides: Partial<ProtoOrder> = {}, log?: CashSlipOdooLog | null): ProtoOrder {
  return {
    id: 'o1', ref: 'WEB-1', dealerName: 'ร้าน ก', total: 5000, status: 'PREPARING', paymentMethod: 'CASH',
    payment: { slipFile: 'dealer1-abc.jpg', slipUploadedAt: '2026-11-30T01:00:00Z', verifiedAt: '2026-11-30T02:00:00Z', ...(log === undefined ? {} : { odoo: log }) },
    odoo: sync(), ...overrides,
  } as ProtoOrder;
}

const done: CashSlipOdooLog = { messageId: 900, invoiceMessages: { 5: 901 }, error: null, at: '2026-11-30T03:00:00.000Z' };

beforeEach(() => {
  vi.clearAllMocks();
  readSlip.mockResolvedValue({ body: Buffer.from('img'), contentType: 'image/jpeg' });
  let next = 900;
  postNote.mockImplementation(async () => next++);
});

describe('cash slip eligibility', () => {
  it('needs a cash slip, a sale order in Odoo and an order that is not cancelled', () => {
    expect(canLogCashSlip(order())).toBe(true);
    expect(canLogCashSlip(order({ status: 'PAID' }))).toBe(true);
    expect(canLogCashSlip(order({ status: 'CANCELLED' }))).toBe(false);
    expect(canLogCashSlip(order({ paymentMethod: 'CREDIT' }))).toBe(false);
    expect(canLogCashSlip(order({ odoo: undefined }))).toBe(false);
    expect(canLogCashSlip(order({ odoo: sync({ status: 'FAILED', saleOrderId: null }) }))).toBe(false);
    expect(canLogCashSlip(order({ payment: { slipFile: null, slipUploadedAt: null, verifiedAt: null } }))).toBe(false);
  });

  it('asks for a send when never sent, after an error, without the SO note, or when an invoice has none', () => {
    expect(cashSlipNeedsLog(order())).toBe(true);
    expect(cashSlipNeedsLog(order({}, done))).toBe(false);
    expect(cashSlipNeedsLog(order({}, { ...done, error: 'boom' }))).toBe(true);
    expect(cashSlipNeedsLog(order({}, { ...done, messageId: null }))).toBe(true);
    expect(cashSlipNeedsLog(order({ odoo: twoInvoices }, done))).toBe(true);
    expect(cashSlipNeedsLog(order({ status: 'CANCELLED' }))).toBe(false);
    expect(invoicesMissingCashSlip(order({ odoo: twoInvoices }, done))).toEqual([6]);
  });
});

describe('logCashSlipToOdoo', () => {
  it('posts the note with the slip on the sale order and on every invoice, and stores the ids', async () => {
    const log = await logCashSlipToOdoo(order({ odoo: twoInvoices }));
    const attachment = { name: 'slip-WEB-1.jpg', mimetype: 'image/jpeg', body: Buffer.from('img') };
    expect(postNote.mock.calls).toEqual([
      ['sale.order', 77, '<p>note</p>', attachment],
      ['account.move', 5, '<p>note</p>', attachment],
      ['account.move', 6, '<p>note</p>', attachment],
    ]);
    expect(log).toMatchObject({ messageId: 900, invoiceMessages: { 5: 901, 6: 902 }, error: null });
    expect(setCashSlipOdooLog).toHaveBeenCalledWith('o1', log);
  });

  it('posts only what is missing on a resend', async () => {
    const log = await logCashSlipToOdoo(order({ odoo: twoInvoices }, done));
    expect(postNote.mock.calls.map((c) => [c[0], c[1]])).toEqual([['account.move', 6]]);
    expect(log).toMatchObject({ messageId: 900, invoiceMessages: { 5: 901, 6: 900 }, error: null });
  });

  it('does nothing when every document already has the note', async () => {
    expect(await logCashSlipToOdoo(order({}, done))).toBe(done);
    expect(postNote).not.toHaveBeenCalled();
    expect(readSlip).not.toHaveBeenCalled();
    expect(setCashSlipOdooLog).not.toHaveBeenCalled();
  });

  it('returns null for orders that cannot be logged', async () => {
    expect(await logCashSlipToOdoo(order({ paymentMethod: 'CREDIT' }))).toBeNull();
    expect(await logCashSlipToOdoo(order({ odoo: undefined }))).toBeNull();
    expect(await logCashSlipToOdoo(order({ status: 'CANCELLED' }))).toBeNull();
    expect(postNote).not.toHaveBeenCalled();
  });

  it('keeps going when one document fails and records which', async () => {
    postNote.mockImplementation(async (model: string, id: number) => {
      if (model === 'account.move' && id === 5) throw new Error('access denied');
      return 700 + id;
    });
    const log = await logCashSlipToOdoo(order({ odoo: twoInvoices }));
    expect(log).toMatchObject({ messageId: 777, invoiceMessages: { 6: 706 }, error: 'ใบแจ้งหนี้ 5: access denied' });
    expect(cashSlipNeedsLog(order({ odoo: twoInvoices }, log))).toBe(true);
  });

  it('reports an unreadable slip without posting anything', async () => {
    readSlip.mockResolvedValue(null);
    const log = await logCashSlipToOdoo(order());
    expect(log).toMatchObject({ messageId: null, invoiceMessages: {}, error: 'อ่านไฟล์สลิปจากที่เก็บไม่ได้' });
    expect(postNote).not.toHaveBeenCalled();
  });

  it('returns the error instead of throwing when Odoo is read-only or the log cannot be stored', async () => {
    postNote.mockRejectedValue(new Error('Odoo is read-only'));
    setCashSlipOdooLog.mockRejectedValue(new Error('db down'));
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const log = await logCashSlipToOdoo(order());
    expect(log?.error).toBe('ใบสั่งขาย: Odoo is read-only · ใบแจ้งหนี้ 5: Odoo is read-only');
    expect(log?.messageId).toBeNull();
    expect(errorSpy).toHaveBeenCalled();
    errorSpy.mockRestore();
  });
});
