'use client';

import { useState } from 'react';
import { Check, Copy, Download } from 'lucide-react';
import { notify } from '@/components/ui/notify';
import type { BankAccount } from '@/lib/shop/bank-accounts';
import type { PaymentQrView } from '@/lib/shop/payment-qr';

/** Copies the account number without dashes so it pastes straight into a banking app. */
function CopyButton({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value.replace(/\D/g, ''));
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
      notify.success('คัดลอกเลขที่บัญชีแล้ว', { id: 'copy-account', icon: 'check', description: 'วางในแอปธนาคารได้เลย' });
    } catch {
      // Clipboard blocked (http / old browser): the number is still selectable.
      notify.warning('คัดลอกไม่ได้', { id: 'copy-account', description: 'กดค้างที่เลขบัญชีเพื่อคัดลอกเอง' });
    }
  };
  return (
    <button type="button" onClick={copy} className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-0.5 text-xs text-muted-foreground hover:bg-muted" aria-label="คัดลอกเลขที่บัญชี">
      {copied ? <Check className="size-3.5 text-emerald-600" /> : <Copy className="size-3.5" />}
      {copied ? 'คัดลอกแล้ว' : 'คัดลอก'}
    </button>
  );
}

/** "โอนเงินผ่านธนาคาร" list: a table on desktop, stacked cards on phones. */
export function BankAccounts({ accounts, error = false }: { accounts: BankAccount[]; error?: boolean }) {
  if (!accounts.length) {
    return (
      <div>
        <h3 className="mb-2 text-sm font-semibold">โอนเงินผ่านธนาคาร</h3>
        <p role="alert" className="rounded-lg bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-300">
          {error ? 'โหลดเลขบัญชีจาก Odoo ไม่ได้ในขณะนี้' : 'ยังไม่ได้ตั้งบัญชีโอนเงินใน Odoo (Wire Transfer)'} · ติดต่อฝ่ายขายเพื่อขอเลขบัญชีก่อนโอน
        </p>
      </div>
    );
  }
  return (
    <div>
      <h3 className="mb-2 text-sm font-semibold">โอนเงินผ่านธนาคาร</h3>
      <div className="hidden grid-cols-[2rem_minmax(0,1fr)_minmax(0,1.3fr)] gap-x-4 border-b border-border pb-2 text-xs font-semibold text-muted-foreground sm:grid">
        <span>#</span><span>ธนาคาร</span><span>บัญชี</span>
      </div>
      <ol className="divide-y divide-border">
        {accounts.map((a, i) => (
          <li key={a.accountNo} className="grid gap-3 py-3 text-sm sm:grid-cols-[2rem_minmax(0,1fr)_minmax(0,1.3fr)] sm:gap-x-4">
            <span className="hidden text-muted-foreground sm:block">{i + 1}</span>
            {a.logo ? (
              <div className="space-y-1">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={a.logo} alt={a.bankName} width={160} height={80} className="h-auto w-36 rounded-md bg-white" />
                {a.branch && <p className="text-xs text-muted-foreground">สาขา {a.branch}</p>}
              </div>
            ) : (
              <div className="flex items-start gap-3">
                <span className="flex size-10 shrink-0 items-center justify-center rounded-full text-[10px] font-bold text-white" style={{ backgroundColor: a.color }} aria-hidden>{a.code}</span>
                <div>
                  <p className="font-medium" style={{ color: a.color }}>{a.bankName}</p>
                  {a.branch && <p className="text-xs text-muted-foreground">สาขา {a.branch}</p>}
                </div>
              </div>
            )}
            <dl className="space-y-0.5">
              <div className="flex flex-wrap items-center gap-2"><dt className="font-semibold">เลขที่บัญชี</dt><dd className="font-mono text-base">{a.accountNo}</dd><CopyButton value={a.accountNo} /></div>
              {a.accountName && <div className="flex flex-wrap gap-2"><dt className="font-semibold">ชื่อ</dt><dd>{a.accountName}</dd></div>}
              {a.accountType && <div className="flex flex-wrap gap-2"><dt className="font-semibold">ประเภทบัญชี</dt><dd>{a.accountType}</dd></div>}
            </dl>
          </li>
        ))}
      </ol>
    </div>
  );
}

/**
 * "สแกน QR เพื่อชำระเงิน": the bank / PromptPay QR uploaded on `/admin/settings`, with the amount to
 * key in (the QR carries no amount) and a link to save the picture for the banking app's "scan from gallery".
 */
export function PaymentQr({ qr, amount }: { qr: PaymentQrView; amount?: string }) {
  return (
    <div>
      <h3 className="mb-2 text-sm font-semibold">สแกน QR เพื่อชำระเงิน</h3>
      <div className="flex flex-wrap items-center gap-4">
        {/* Plain <img>: served by an authenticated route that next/image cannot fetch. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={qr.src} alt={qr.label ? `QR ชำระเงิน ${qr.label}` : 'QR ชำระเงิน'} className="size-44 rounded-lg border border-border bg-white object-contain p-1" />
        <div className="min-w-0 space-y-1.5 text-xs text-muted-foreground">
          {qr.label && <p className="text-sm font-medium text-foreground">{qr.label}</p>}
          {amount && <p>กรอกยอดโอน <span className="font-bold text-foreground">{amount}</span> ในแอปธนาคาร</p>}
          <p>สแกนแล้วบันทึกสลิป แนบสลิปด้านล่าง</p>
          <a href={qr.src} download="payment-qr" className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-1 font-medium hover:bg-muted"><Download className="size-3.5" /> บันทึกรูป QR</a>
        </div>
      </div>
    </div>
  );
}
