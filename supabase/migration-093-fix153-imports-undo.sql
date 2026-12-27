-- ============================================================
-- Fix 153 — UNDO migration-093
-- ============================================================
-- Removes the table that remembers invoice-line matches. The PDF import
-- keeps working (it just stops remembering). Lots, stock and money are
-- not touched.
-- ============================================================

BEGIN;

DROP TABLE IF EXISTS public.lot_pdf_aliases;

COMMIT;
