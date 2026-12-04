'use client';

import { useEffect, useState } from 'react';
import { ImagePlus } from 'lucide-react';

/**
 * QR picture input for `/admin/settings`: shows the QR in use (or the newly picked file) and posts
 * the file as `qr`. Leaving it empty keeps the current picture.
 */
export function PaymentQrField({ current }: { current: string | null }) {
  const [preview, setPreview] = useState<string | null>(null);
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);
  const shown = preview ?? current;

  return (
    <div className="flex items-start gap-3">
      <div className="flex size-36 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-border bg-white">
        {/* Plain <img>: previews are blob: URLs, and the saved QR comes from an authenticated route. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {shown ? <img src={shown} alt="QR ชำระเงิน" className="size-full object-contain p-1" /> : <span className="px-2 text-center text-[11px] text-muted-foreground">ยังไม่มี QR</span>}
      </div>
      <div className="min-w-0 space-y-1.5 text-xs">
        <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-border bg-background px-2.5 py-1.5 font-medium hover:bg-muted">
          <ImagePlus className="size-3.5" /> {current ? 'เปลี่ยนรูป QR' : 'อัปโหลดรูป QR'}
          <input
            type="file"
            name="qr"
            accept="image/jpeg,image/png,image/webp"
            className="sr-only"
            onChange={(e) => {
              const file = e.target.files?.[0];
              setPreview(file ? URL.createObjectURL(file) : null);
            }}
          />
        </label>
        <p className="text-[11px] text-muted-foreground">{preview ? 'ไฟล์ใหม่ · อัปโหลดเมื่อกดบันทึก' : 'JPG, PNG, WebP ไม่เกิน 2 MB'}</p>
      </div>
    </div>
  );
}
