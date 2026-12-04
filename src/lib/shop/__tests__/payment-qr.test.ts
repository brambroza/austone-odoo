import { beforeEach, describe, expect, it, vi } from 'vitest';

const storage = vi.hoisted(() => ({ upload: vi.fn(), download: vi.fn(), remove: vi.fn(), list: vi.fn(), from: vi.fn() }));
const settings = vi.hoisted(() => ({ getSetting: vi.fn(), putSetting: vi.fn(), deleteSetting: vi.fn() }));
vi.mock('@/lib/db/client', () => ({ db: () => ({ storage: { from: storage.from } }) }));
vi.mock('@/lib/settings/repo', () => settings);

const { deletePaymentQrImage, listLandingImages, readLandingImage, readPaymentQrImage, savePaymentQrImage } = await import('@/lib/shop/uploads');
const { MAX_PAYMENT_QR_LABEL, clearPaymentQr, getPaymentQr, getPaymentQrView, invalidatePaymentQr, parsePaymentQr, savePaymentQr } = await import('@/lib/shop/payment-qr');

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0, 0, 0, 0, 0]);

beforeEach(() => {
  vi.resetAllMocks();
  invalidatePaymentQr();
  storage.from.mockReturnValue(storage);
  storage.upload.mockResolvedValue({ error: null });
  storage.remove.mockResolvedValue({ error: null });
  storage.download.mockResolvedValue({ data: new Blob([PNG]), error: null });
});

describe('payment QR image storage', () => {
  it('stores a real image in the landing bucket under the paymentqr prefix', async () => {
    const result = await savePaymentQrImage(new File([PNG], 'qr.png'));
    expect(result).toMatchObject({ ok: true, name: expect.stringMatching(/^paymentqr-[a-z0-9]+\.png$/) });
    expect(storage.from).toHaveBeenCalledWith('landing');
  });

  it('rejects a non-image and an oversized file', async () => {
    expect(await savePaymentQrImage(new File([new TextEncoder().encode('<svg onload=alert(1)>')], 'qr.png'))).toEqual({ ok: false, reason: 'รองรับเฉพาะรูป JPG, PNG, WebP' });
    const big = new Uint8Array(2 * 1024 * 1024 + 1);
    big.set(PNG);
    expect(await savePaymentQrImage(new File([big], 'qr.png'))).toEqual({ ok: false, reason: 'ไฟล์ใหญ่เกิน 2 MB' });
    expect(storage.upload).not.toHaveBeenCalled();
  });

  it('reads only payment QR names', async () => {
    expect(await readPaymentQrImage('paymentqr-abc123.png')).toMatchObject({ contentType: 'image/png' });
    expect(await readPaymentQrImage('landing-abc123.png')).toBeNull();
    expect(await readPaymentQrImage('../slips/x.png')).toBeNull();
    expect(storage.download).toHaveBeenCalledTimes(1);
  });

  it('keeps the QR out of the public landing route and the image library', async () => {
    expect(await readLandingImage('paymentqr-abc123.png')).toBeNull();
    expect(storage.download).not.toHaveBeenCalled();
    storage.list.mockResolvedValue({ data: [{ name: 'landing-a1.webp' }, { name: 'paymentqr-b2.png' }], error: null });
    expect(await listLandingImages()).toEqual(['landing-a1.webp']);
  });

  it('deletes only payment QR names', async () => {
    await deletePaymentQrImage('landing-abc123.png');
    expect(storage.remove).not.toHaveBeenCalled();
    await deletePaymentQrImage('paymentqr-abc123.png');
    expect(storage.remove).toHaveBeenCalledWith(['paymentqr-abc123.png']);
  });
});

describe('parsePaymentQr', () => {
  it('keeps a valid file name and trims the caption', () => {
    expect(parsePaymentQr({ file: 'paymentqr-abc.png', label: '  พร้อมเพย์  ' })).toEqual({ file: 'paymentqr-abc.png', label: 'พร้อมเพย์' });
    expect(parsePaymentQr({ file: 'paymentqr-abc.png', label: 'x'.repeat(200) }).label).toHaveLength(MAX_PAYMENT_QR_LABEL);
  });
  it('drops anything that is not a payment QR file', () => {
    expect(parsePaymentQr({ file: '../../etc/passwd' })).toEqual({ file: null, label: '' });
    expect(parsePaymentQr({ file: 'landing-abc.png', label: 5 })).toEqual({ file: null, label: '' });
    expect(parsePaymentQr(null)).toEqual({ file: null, label: '' });
  });
});

describe('payment QR setting', () => {
  it('returns no QR when nothing is saved or the store fails', async () => {
    settings.getSetting.mockResolvedValue(null);
    expect(await getPaymentQrView()).toBeNull();
    invalidatePaymentQr();
    settings.getSetting.mockRejectedValue(new Error('db down'));
    expect((await getPaymentQr()).file).toBeNull();
  });

  it('builds the image URL from the saved file', async () => {
    settings.getSetting.mockResolvedValue({ key: 'payment-qr', value: { file: 'paymentqr-abc.png', label: 'KBANK' }, updatedAt: '2026-12-04T00:00:00Z', updatedById: 'u1' });
    expect(await getPaymentQrView()).toEqual({ src: '/api/payment-qr/paymentqr-abc.png', label: 'KBANK' });
  });

  it('saves a valid file, refuses a bad name, and clears', async () => {
    await savePaymentQr({ file: 'paymentqr-abc.png', label: ' KBANK ' }, 'u1');
    expect(settings.putSetting).toHaveBeenCalledWith('payment-qr', { file: 'paymentqr-abc.png', label: 'KBANK' }, 'u1');
    await expect(savePaymentQr({ file: 'x.png', label: '' }, 'u1')).rejects.toThrow();
    await clearPaymentQr();
    expect(settings.deleteSetting).toHaveBeenCalledWith('payment-qr');
  });
});
