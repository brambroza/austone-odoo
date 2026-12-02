import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CreditPayment, OdooSync, ProtoOrder } from '@/lib/shop/types';

const postNote = vi.fn();
const readSlip = vi.fn();
const setCreditPaymentOdooLog = vi.fn();

vi.mock('@/lib/odoo/chatter', () => ({ postNote: (...args: unknown[]) => postNote(...args), buildCreditPaymentNote: () => '<p>note</p>' }));
vi.mock('@/lib/shop/uploads', () => ({ readSlip: (name: string) => readSlip(name) }));
vi.mock('@/lib/shop/store', () => ({ setCreditPaymentOdooLog: (...args: unknown[]) => setCreditPaymentOdooLog(...args) }));

const { creditPaymentsToResend, logCreditPaymentToOdoo } = await import('@/lib/shop/credit-payment-odoo');

const payment: CreditPayment = { id: 'p1', slipFile: 'o1-a.jpg', amount: 1000, note: '', uploadedAt: '2026-11-30T01:00:00Z', status: 'PENDING', reviewedAt: null };
const odoo: OdooSync = {
  status: 'SYNCED', saleOrderId: 77, saleOrderName: 'S00077', amountTotal: 5000, error: null, at: '', invoice: { id: 5, name: null, state: 'draft' },
  progress: { deliveryStatus: 'full', checkedAt: '', invoices: [{ id: 5, name: 'INV/1', paymentState: 'not_paid', amountResidual: 1, dueDate: null }, { id: 6, name: 'INV/2', paymentState: 'not_paid', amountResidual: 1, dueDate: null }] },
};
const order = (overrides: Partial<ProtoOrder> = {}) => ({ id: 'o1', ref: 'WEB-1', dealerName: 'ร้าน ก', total: 5000, status: 'INVOICED', paymentMethod: 'CREDIT', payment: { slipFile: null, slipUploadedAt: null, verifiedAt: null, credits: [payment] }, odoo, ...overrides }) as ProtoOrder;

beforeEach(() => {
  vi.clearAllMocks();
  readSlip.mockResolvedValue({ body: Buffer.from('img'), contentType: 'image/png' });
  let next = 900;
  postNote.mockImplementation(async () => next++);
});

describe('logCreditPaymentToOdoo', () => {
  it('posts the transfer with its slip on the sale order and on every invoice', async () => {
    const log = await logCreditPaymentToOdoo(order(), payment);
    const attachment = { name: 'slip-WEB-1-p1.jpg', mimetype: 'image/png', body: Buffer.from('img') };
    expect(postNote.mock.calls).toEqual([
      ['sale.order', 77, '<p>note</p>', attachment],
      ['account.move', 5, '<p>note</p>', attachment],
      ['account.move', 6, '<p>note</p>', attachment],
    ]);
    expect(log).toMatchObject({ messageId: 900, invoiceMessageId: 901, invoiceMessages: { 5: 901, 6: 902 }, error: null });
    expect(setCreditPaymentOdooLog).toHaveBeenCalledWith('o1', 'p1', log);
  });

  it('sends review notes without the slip, and a failing invoice does not fail the log', async () => {
    postNote.mockImplementation(async (model: string, id: number) => {
      if (id === 5) throw new Error('locked');
      return model === 'sale.order' ? 1 : 2;
    });
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const log = await logCreditPaymentToOdoo(order(), { ...payment, status: 'VERIFIED', reviewedAt: '2026-11-30T02:00:00Z' }, { reviewer: 'สมชาย' });
    expect(postNote.mock.calls.every((c) => c[3] === null)).toBe(true);
    expect(log).toMatchObject({ messageId: 1, invoiceMessageId: 2, invoiceMessages: { 6: 2 }, error: null });
    errorSpy.mockRestore();
  });

  it('records the error when the order has no sale order or Odoo refuses the note', async () => {
    expect((await logCreditPaymentToOdoo(order({ odoo: undefined }), payment)).error).toContain('ยังไม่มีใบสั่งขาย');
    postNote.mockRejectedValue(new Error('Odoo is read-only'));
    expect(await logCreditPaymentToOdoo(order(), payment)).toMatchObject({ messageId: null, invoiceMessageId: null, error: 'Odoo is read-only' });
  });
});

describe('creditPaymentsToResend', () => {
  it('lists payments never logged or whose last note failed, only once the order is in Odoo', () => {
    const ok = { ...payment, id: 'p2', odoo: { messageId: 1, invoiceMessageId: null, error: null, at: '' } };
    const failed = { ...payment, id: 'p3', odoo: { messageId: null, invoiceMessageId: null, error: 'x', at: '' } };
    const credits = [payment, ok, failed];
    expect(creditPaymentsToResend(order({ payment: { slipFile: null, slipUploadedAt: null, verifiedAt: null, credits } })).map((p) => p.id)).toEqual(['p1', 'p3']);
    expect(creditPaymentsToResend(order({ odoo: undefined }))).toEqual([]);
  });
});
