import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { buildCashSlipNote, buildCreditPaymentNote, escapeHtml, postNote, storedAttachmentProblem, type NoteAttachment } from '@/lib/odoo/chatter';
import type { CreditPayment } from '@/lib/shop/types';

const order = { ref: 'WEB-20261030-0001', dealerName: 'ร้าน <ก> & ข', total: 5000 };
const payment: CreditPayment = { id: 'p1', slipFile: 'o1-a.jpg', amount: 1234.5, note: 'งวดแรก', uploadedAt: '2026-10-30T01:00:00Z', status: 'PENDING', reviewedAt: null };

describe('buildCreditPaymentNote', () => {
  it('describes a submitted transfer with the amount, remark and outstanding balance, HTML-escaped', () => {
    const html = buildCreditPaymentNote(order, payment, 'SUBMITTED', { outstanding: 5000 });
    expect(html).toContain('ดีลเลอร์แจ้งโอนชำระ');
    expect(html).toContain('WEB-20261030-0001');
    expect(html).toContain('ร้าน &lt;ก&gt; &amp; ข');
    expect(html).toContain('1,234.50 บาท');
    expect(html).toContain('ยอดค้างก่อนรายการนี้:</b> 5,000.00 บาท');
    expect(html).toContain('งวดแรก');
    expect(html).not.toContain('<ก>');
  });

  it('adds reviewer and reason on review notes', () => {
    const verified = buildCreditPaymentNote(order, { ...payment, status: 'VERIFIED', reviewedAt: '2026-10-30T02:00:00Z' }, 'VERIFIED', { reviewer: 'สมชาย' });
    expect(verified).toContain('ตรวจสลิปชำระเครดิตแล้ว');
    expect(verified).toContain('ตรวจโดย:</b> สมชาย');
    const rejected = buildCreditPaymentNote(order, { ...payment, status: 'REJECTED', reviewedAt: '2026-10-30T02:00:00Z', rejectReason: 'ยอดไม่ตรง' }, 'REJECTED');
    expect(rejected).toContain('ปฏิเสธสลิป');
    expect(rejected).toContain('เหตุผล:</b> ยอดไม่ตรง');
  });

  it('escapes HTML', () => {
    expect(escapeHtml('<b>"x" & \'y\'</b>')).toBe('&lt;b&gt;&quot;x&quot; &amp; &#39;y&#39;&lt;/b&gt;');
  });
});

describe('buildCashSlipNote', () => {
  it('lists the order, shop, amount and slip times, HTML-escaped, and says when the admin checked it', () => {
    const html = buildCashSlipNote(order, { uploadedAt: '2026-10-30T01:00:00Z', verifiedAt: '2026-10-30T02:00:00Z' });
    expect(html).toContain('ชำระเงินสด (โอนเงิน) จากเว็บ · แอดมินตรวจสลิปแล้ว');
    expect(html).toContain('ร้าน &lt;ก&gt; &amp; ข');
    expect(html).toContain('ยอดชำระ:</b> 5,000.00 บาท');
    expect(html).toContain('แนบสลิปเมื่อ');
    expect(html).toContain('แอดมินตรวจสลิปเมื่อ');
  });

  it('leaves out times it does not have', () => {
    const html = buildCashSlipNote(order, { uploadedAt: null, verifiedAt: null });
    expect(html).toContain('<b>ชำระเงินสด (โอนเงิน) จากเว็บ</b>');
    expect(html).not.toContain('แนบสลิปเมื่อ');
    expect(html).not.toContain('ตรวจสลิปเมื่อ');
  });
});

describe('storedAttachmentProblem', () => {
  const sha1 = (data: Buffer | string) => createHash('sha1').update(data).digest('hex');
  const body = Buffer.from('slip-bytes');
  const image: NoteAttachment = { name: 'slip.jpg', mimetype: 'image/jpeg', body };
  const pdf: NoteAttachment = { name: 'slip.pdf', mimetype: 'application/pdf', body };

  it('accepts a byte-for-byte copy, by checksum or by size alone', () => {
    expect(storedAttachmentProblem(image, { file_size: body.length, checksum: sha1(body) })).toBeNull();
    expect(storedAttachmentProblem(pdf, { file_size: body.length })).toBeNull();
  });

  it('accepts a picture Odoo resized (size and checksum both differ)', () => {
    expect(storedAttachmentProblem(image, { file_size: 132122, checksum: 'f'.repeat(40) })).toBeNull();
  });

  it('rejects an empty or missing file', () => {
    expect(storedAttachmentProblem(image, { file_size: 0, checksum: false })).toContain('0 ไบต์');
    expect(storedAttachmentProblem(image, { file_size: false })).toContain('0 ไบต์');
    expect(storedAttachmentProblem(image, undefined)).toContain('0 ไบต์');
  });

  it('rejects base64 text stored in place of the file', () => {
    const base64 = body.toString('base64');
    expect(storedAttachmentProblem(image, { file_size: base64.length, checksum: sha1(base64) })).toContain('base64');
    expect(storedAttachmentProblem(image, { file_size: base64.length })).toContain('base64');
  });

  it('rejects a non-image whose content changed', () => {
    expect(storedAttachmentProblem(pdf, { file_size: 4, checksum: 'f'.repeat(40) })).toBe(`ได้ 4 จาก ${body.length} ไบต์`);
  });
});

describe('postNote', () => {
  const fetchSpy = vi.fn();
  const calls: { model: string; method: string; args: unknown[]; kwargs: Record<string, unknown> }[] = [];
  const slip: NoteAttachment = { name: 'slip.jpg', mimetype: 'image/jpeg', body: Buffer.from('abc') };
  const preview = '<p><a href="/web/image/55" target="_blank"><img src="/web/image/55" alt="slip.jpg" style="max-width:320px;height:auto"/></a></p>';
  let storedSize = 3;
  let existing: { id: number; file_size: number | false; checksum?: string | false }[] = [];

  beforeEach(() => {
    calls.length = 0;
    storedSize = 3;
    existing = [];
    fetchSpy.mockImplementation(async (_url: string, init: { body: string }) => {
      const { params } = JSON.parse(init.body) as { params: { method: string; args: unknown[] } };
      if (params.method === 'authenticate') return new Response(JSON.stringify({ jsonrpc: '2.0', result: 7 }));
      const [, , , model, method, args, kwargs] = params.args as [string, number, string, string, string, unknown[], Record<string, unknown>];
      calls.push({ model, method, args, kwargs });
      // Odoo 19: `ir.attachment` has `raw` but no `datas`; `read` reports the stored size.
      const result = method === 'fields_get' ? { raw: { type: 'binary' }, name: { type: 'char' } }
        : method === 'search_read' ? existing
          : method === 'read' ? [{ id: 55, file_size: storedSize }]
            : method === 'create' ? 55 : 99;
      return new Response(JSON.stringify({ jsonrpc: '2.0', result }));
    });
    vi.stubGlobal('fetch', fetchSpy);
    vi.stubEnv('ODOO_URL', 'https://odoo.test');
    vi.stubEnv('ODOO_DB', 'db');
    vi.stubEnv('ODOO_USERNAME', 'u');
    vi.stubEnv('ODOO_API_KEY', 'k');
    vi.stubEnv('ODOO_READ_ONLY', 'false');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    fetchSpy.mockReset();
  });

  const sequence = () => calls.filter((c) => c.method !== 'fields_get').map((c) => `${c.model}.${c.method}`);

  it('looks for an earlier file, uploads through the content field this Odoo has, checks it, then posts an HTML note showing the picture', async () => {
    const id = await postNote('sale.order', 42, '<p>hi</p>', slip);
    expect(id).toBe(99);
    const steps = calls.filter((c) => c.method !== 'fields_get');
    expect(sequence()).toEqual(['ir.attachment.search_read', 'ir.attachment.create', 'ir.attachment.read', 'sale.order.message_post']);
    expect(steps[0].args).toEqual([[['res_model', '=', 'sale.order'], ['res_id', '=', 42], ['name', '=', 'slip.jpg']]]);
    expect(steps[1].args).toEqual([[{ name: 'slip.jpg', mimetype: 'image/jpeg', raw: Buffer.from('abc').toString('base64'), res_model: 'sale.order', res_id: 42 }]]);
    expect(steps[3].args).toEqual([[42]]);
    expect(steps[3].kwargs).toEqual({ body: `<p>hi</p>${preview}`, body_is_html: true, message_type: 'comment', subtype_xmlid: 'mail.mt_note', attachment_ids: [55] });
  });

  it('reuses a usable file of that name already on the record instead of uploading again', async () => {
    existing = [{ id: 31, file_size: 0 }, { id: 32, file_size: 3 }, { id: 33, file_size: 3 }];
    await postNote('account.move', 9, '<p>x</p>', slip);
    expect(sequence()).toEqual(['ir.attachment.search_read', 'account.move.message_post']);
    expect(calls.at(-1)!.kwargs.attachment_ids).toEqual([32]);
    expect(calls.at(-1)!.kwargs.body).toContain('/web/image/32');
  });

  it('uploads again when the file left behind is empty', async () => {
    existing = [{ id: 31, file_size: 0, checksum: false }];
    await postNote('sale.order', 42, '<p>hi</p>', slip);
    expect(sequence()).toEqual(['ir.attachment.search_read', 'ir.attachment.create', 'ir.attachment.read', 'sale.order.message_post']);
    expect(calls.at(-1)!.kwargs.attachment_ids).toEqual([55]);
  });

  it('fails loudly when Odoo stored an empty file instead of posting a note without the slip', async () => {
    storedSize = 0;
    await expect(postNote('sale.order', 42, '<p>hi</p>', slip)).rejects.toThrow('เก็บไฟล์สลิปไม่ถูกต้อง');
    expect(calls.some((c) => c.method === 'message_post')).toBe(false);
  });

  it('attaches a non-image file without showing it in the body', async () => {
    await postNote('sale.order', 42, '<p>hi</p>', { name: 'slip.pdf', mimetype: 'application/pdf', body: Buffer.from('abc') });
    expect(calls.at(-1)!.kwargs).toMatchObject({ body: '<p>hi</p>', attachment_ids: [55] });
  });

  it('posts without an attachment on the invoice', async () => {
    await postNote('account.move', 9, '<p>x</p>', null);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ model: 'account.move', method: 'message_post', kwargs: { body: '<p>x</p>', body_is_html: true, subtype_xmlid: 'mail.mt_note' } });
    expect(calls[0].kwargs).not.toHaveProperty('attachment_ids');
  });
});
