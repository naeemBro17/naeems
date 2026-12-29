-- ============================================================
-- Fix 166 UNDO: removes the receipt number of lots (the function and the
-- column). The receipt numbers typed so far are lost. Nothing else changes:
-- no stock, cost or profit figure ever read this column.
-- ============================================================
DROP FUNCTION IF EXISTS public.inventory_set_lot_receipt_no(uuid, text);
ALTER TABLE public.lots DROP COLUMN IF EXISTS receipt_no;
NOTIFY pgrst, 'reload schema';

SELECT 'Fix 166 undo done' AS result;
