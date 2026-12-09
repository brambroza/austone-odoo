/**
 * Plain-Thai explanation of how one collected line's commission was worked out, for the run
 * drill-down: which rate rule matched, then base × rate × special-price % × overdue step = commission.
 * Pure; reads only the line, its result and the rates the run was calculated with.
 */
import { basicAmount, excludedReasonOf, isInvoiceRate, rateChoiceKey, rateLabel, stepRangeLabel } from './calc';
import { EXCLUDED_LABELS, PRICE_GROUP_LABELS, type CommissionRate, type LedgerLine, type LineResult } from './types';

const money = new Intl.NumberFormat('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const units = new Intl.NumberFormat('th-TH', { maximumFractionDigits: 4 });

/** One factor of the formula, for display as a labelled box ("ยอดก่อน VAT 100,000.00"). */
export type FormulaTerm = { label: string; value: string; tone?: 'up' | 'down' };

export type LineFormula = {
  /** The rate rule that matched, e.g. "AT-PCR · pricelist ราคาปลีก · 0.9% (เริ่ม 2026-09-21)". */
  rule: string;
  /** The factors multiplied together and the commission they give (absent when not calculated). */
  terms?: FormulaTerm[];
  result?: string;
  /** The arithmetic, e.g. "100,000.00 × 0.9% = 900.00 × 110% (เกินดิว 0–10 วัน) = 990.00". */
  steps: string;
  /** Set when the line earned nothing: why. */
  excluded?: string;
};

/** Which lines a rate applies to, in words. */
export function rateScope(rate: Pick<CommissionRate, 'brand' | 'family' | 'priceGroup' | 'pricelistName' | 'odooPricelistId' | 'productName' | 'odooProductId' | 'odooInvoiceId' | 'invoiceName'>): string {
  if (rate.odooInvoiceId != null) {
    const bill = `อัตราเฉพาะบิล ${rate.invoiceName ?? `#${rate.odooInvoiceId}`}`;
    return rate.odooProductId !== null ? `${bill} · สินค้า ${rate.productName ?? `#${rate.odooProductId}`}` : `${bill} · ทุกสินค้าในบิล`;
  }
  if (rate.odooProductId !== null) return `สินค้า ${rate.productName ?? `#${rate.odooProductId}`}`;
  const product = `${rate.brand === '*' ? 'ทุกยี่ห้อ' : rate.brand}-${rate.family === '*' ? 'ทุกกลุ่ม' : rate.family}`;
  const price = rate.odooPricelistId !== null ? `pricelist ${rate.pricelistName ?? `#${rate.odooPricelistId}`}` : rate.priceGroup === '*' ? 'ทุกกลุ่มราคา' : PRICE_GROUP_LABELS[rate.priceGroup];
  return `${product} · ${price}`;
}

/** One rate a bill can reuse: what it pays, and which of the set-up rules pay it. */
export interface RateChoice { key: string; label: string }

/** Percent rates first, then baht per unit. */
const KIND_ORDER: CommissionRate['kind'][] = ['PERCENT', 'PERCENT_GROSS', 'PER_UNIT'];

/**
 * The distinct rates already set up (rates fixed on a bill left out), smallest first, each labelled
 * with what it pays and up to two of the rules that use it, for picking instead of typing.
 */
export function rateChoices(rates: readonly CommissionRate[]): RateChoice[] {
  const groups = new Map<string, { rate: CommissionRate; scopes: Set<string> }>();
  for (const rate of rates) {
    if (isInvoiceRate(rate)) continue;
    const key = rateChoiceKey(rate);
    const group = groups.get(key) ?? { rate, scopes: new Set<string>() };
    group.scopes.add(rateScope(rate));
    groups.set(key, group);
  }
  return [...groups.entries()]
    .sort(([, a], [, b]) => KIND_ORDER.indexOf(a.rate.kind) - KIND_ORDER.indexOf(b.rate.kind) || a.rate.value - b.rate.value)
    .map(([key, { rate, scopes }]) => {
      const names = [...scopes];
      return { key, label: `${rateLabel(rate)} · ${names.slice(0, 2).join(', ')}${names.length > 2 ? ` และอีก ${names.length - 2} กติกา` : ''}` };
    });
}

export function lineFormula(line: LedgerLine, result: LineResult | undefined, rates: readonly CommissionRate[]): LineFormula {
  if (!result) return { rule: 'ยังไม่คำนวณ', steps: '—' };
  const reason = excludedReasonOf(line, result);
  const rate = result.rateId ? rates.find((r) => r.id === result.rateId) : undefined;
  if (!result.rateId) {
    return { rule: line.productId === null ? 'ไม่มีบรรทัดสินค้า' : 'ไม่พบอัตราที่ตรงกับสินค้า / pricelist นี้', steps: `${money.format(line.base)} × — = 0.00`, excluded: reason ? EXCLUDED_LABELS[reason] : undefined };
  }
  const rule = !rate
    ? result.rateLabel
    : rate.odooInvoiceId != null
      ? `${rateScope(rate)} · ${result.rateLabel}${rate.note ? ` (เหตุผล: ${rate.note})` : ''}`
      : `${rateScope(rate)} · ${result.rateLabel}${rate.validFrom ? ` (เริ่ม ${rate.validFrom}${rate.validTo ? ` ถึง ${rate.validTo}` : ''})` : ''}`;
  const basic = rate?.kind === 'PER_UNIT' || result.rateLabel.includes('/หน่วย')
    ? `${units.format(line.qty)} หน่วย × ${result.rateLabel.replace('/หน่วย', '')}`
    : `${money.format(rate?.kind === 'PERCENT_GROSS' ? line.gross : line.base)} × ${result.rateLabel.replace(' (รวม VAT)', '%')}`;
  const basicValue = rate
    ? basicAmount(rate, line)
    : result.specialPercent ? ((result.beforeStep ?? 0) * 100) / result.specialPercent : 0;
  const parts = [`${basic} = ${money.format(basicValue)}`];
  if (result.specialPercent !== 100) parts.push(`× ${result.specialPercent}% (ราคาพิเศษ) = ${money.format((basicValue * result.specialPercent) / 100)}`);
  const days = line.overdueDays ?? 0;
  const range = result.noSteps ? ' · ไม่ได้ตั้งขั้นบันได' : result.stepRange === undefined ? '' : ` · ขั้น ${stepRangeLabel(result.stepRange)}`;
  parts.push(`× ${result.stepPercent}% (เกินดิว ${days} วัน${range}) = ${money.format(result.commission)}`);
  const perUnit = rate?.kind === 'PER_UNIT' || result.rateLabel.includes('/หน่วย');
  const terms: FormulaTerm[] = [
    perUnit ? { label: 'จำนวน', value: `${units.format(line.qty)} หน่วย` } : rate?.kind === 'PERCENT_GROSS' ? { label: 'ยอดรวม VAT', value: money.format(line.gross) } : { label: 'ยอดก่อน VAT', value: money.format(line.base) },
    { label: perUnit ? 'บาท / หน่วย' : 'อัตรา', value: result.rateLabel.replace('/หน่วย', '').replace(' (รวม VAT)', '') },
  ];
  if (result.specialPercent !== 100) terms.push({ label: 'ราคาพิเศษ', value: `${result.specialPercent}%`, tone: 'down' });
  terms.push({
    label: `เกินดิว ${days} วัน${range}`,
    value: `${result.stepPercent}%`, tone: result.stepPercent > 100 ? 'up' : result.stepPercent < 100 ? 'down' : undefined,
  });
  return { rule, terms, result: money.format(result.commission), steps: parts.join(' '), excluded: reason ? EXCLUDED_LABELS[reason] : undefined };
}
