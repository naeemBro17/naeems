-- ============================================================
-- Fix 153 — remember which shop product a supplier's invoice line is
-- ============================================================
-- Run ONCE in the Supabase SQL Editor. Safe to run twice.
--
-- Inventory → New lot → "Import from PDF" reads a supplier's invoice and
-- asks Naeem which shop product each invoice line is ("Match the
-- products"). This table remembers his choice per supplier, so the next
-- invoice from the same supplier has those lines already picked.
--
-- Staff only, the same rule as the lots themselves (staff_can
-- ('view_profit_costs'), like lot_receipts). Anonymous visitors and
-- customers can neither read nor write it.
--
-- Before this is run the PDF import still works; it just does not
-- remember the matches.
--
-- (Fix 153 Part A, expenses dated ahead, needs no SQL here: it was stopped,
-- see reports/fix-153.txt.)
-- ============================================================

BEGIN;

CREATE TABLE IF NOT EXISTS public.lot_pdf_aliases (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- The supplier's name, lower case, trimmed, spaces collapsed.
  supplier_key text NOT NULL CHECK (supplier_key <> ''),
  -- The invoice line's name as the app normalises it (size included).
  alias_key    text NOT NULL CHECK (alias_key <> ''),
  product_id   uuid NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  variant_id   uuid REFERENCES public.product_variants(id) ON DELETE CASCADE,
  created_at   timestamptz NOT NULL DEFAULT now(),
  created_by   uuid DEFAULT auth.uid(),
  CONSTRAINT lot_pdf_aliases_key UNIQUE (supplier_key, alias_key)
);

ALTER TABLE public.lot_pdf_aliases ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS lot_pdf_aliases_read ON public.lot_pdf_aliases;
DROP POLICY IF EXISTS lot_pdf_aliases_insert ON public.lot_pdf_aliases;
DROP POLICY IF EXISTS lot_pdf_aliases_update ON public.lot_pdf_aliases;
CREATE POLICY lot_pdf_aliases_read ON public.lot_pdf_aliases
  FOR SELECT TO authenticated USING (staff_can('view_profit_costs'));
CREATE POLICY lot_pdf_aliases_insert ON public.lot_pdf_aliases
  FOR INSERT TO authenticated WITH CHECK (staff_can('view_profit_costs'));
CREATE POLICY lot_pdf_aliases_update ON public.lot_pdf_aliases
  FOR UPDATE TO authenticated USING (staff_can('view_profit_costs')) WITH CHECK (staff_can('view_profit_costs'));

-- New tables on this project get no table rights by default.
REVOKE ALL ON public.lot_pdf_aliases FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.lot_pdf_aliases TO authenticated;
GRANT ALL ON public.lot_pdf_aliases TO service_role;

COMMIT;

-- Check: should say lot_pdf_aliases.
SELECT to_regclass('public.lot_pdf_aliases') AS table_created;
