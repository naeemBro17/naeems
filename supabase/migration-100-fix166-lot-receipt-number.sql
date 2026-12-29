-- Fix 166: an optional receipt number on each lot. Changes no stock, cost or profit.
ALTER TABLE public.lots ADD COLUMN IF NOT EXISTS receipt_no text NOT NULL DEFAULT '';

CREATE OR REPLACE FUNCTION public.inventory_set_lot_receipt_no(p_lot_id uuid, p_receipt_no text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_lot lots%ROWTYPE;
  v_new text := left(btrim(COALESCE(p_receipt_no, '')), 60);
BEGIN
  IF NOT staff_can('view_profit_costs') THEN
    RAISE EXCEPTION 'Not authorized.';
  END IF;
  SELECT * INTO v_lot FROM lots WHERE id = p_lot_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Lot not found.';
  END IF;
  IF v_lot.receipt_no = v_new THEN
    RETURN;
  END IF;
  UPDATE lots SET receipt_no = v_new WHERE id = p_lot_id;
  PERFORM write_activity('inventory.lot_receipt_no', 'lot', p_lot_id::text, v_lot.code,
    CASE WHEN v_new = '' THEN format('Removed the receipt number of lot %s', v_lot.code)
         ELSE format('Receipt number of lot %s: %s', v_lot.code, v_new) END,
    jsonb_build_object('from', v_lot.receipt_no, 'to', v_new));
END;
$function$;

REVOKE ALL ON FUNCTION public.inventory_set_lot_receipt_no(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.inventory_set_lot_receipt_no(uuid, text) TO authenticated;
NOTIFY pgrst, 'reload schema';

SELECT 'Fix 166 update done' AS result;
