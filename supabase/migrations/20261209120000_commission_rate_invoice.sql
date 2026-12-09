-- Commission rate fixed by hand on one Odoo invoice ("อัตราเฉพาะบิล"), for bills whose rate does not
-- match the normal rules. With "odooProductId" it covers one product of the invoice, else every line.
-- It beats every other rate, has no date range, and "note" holds the required reason.
-- Idempotent; run once in the Supabase SQL Editor.
ALTER TABLE "CommissionRate" ADD COLUMN IF NOT EXISTS "odooInvoiceId" INTEGER;
ALTER TABLE "CommissionRate" ADD COLUMN IF NOT EXISTS "invoiceName" TEXT;
CREATE INDEX IF NOT EXISTS "CommissionRate_sourceId_odooInvoiceId_idx" ON "CommissionRate"("sourceId", "odooInvoiceId") WHERE "odooInvoiceId" IS NOT NULL;

NOTIFY pgrst, 'reload schema';
