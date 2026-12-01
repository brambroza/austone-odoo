-- Product family "อื่นๆ" (OTHER): Odoo categories outside the BRAND-PCR|TBR|WH naming (e.g. PD) that an
-- admin puts on the web at /admin/product-groups. A dealer sees them only once an admin ticks "อื่นๆ"
-- in the dealer's product types, which is stored in "Dealer"."types" ("DealerType"[]).
-- The category → group choices themselves live in the "AdminState" JSON document (no new table).
-- Idempotent: safe to run again by hand (e.g. in the Supabase SQL editor).
ALTER TYPE "DealerType" ADD VALUE IF NOT EXISTS 'OTHER';
