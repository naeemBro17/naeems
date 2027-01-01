-- Undo of Fix 176's SQL: the two functions as they were before it. The saved smallest order stays but is not read any more.
BEGIN;

CREATE OR REPLACE FUNCTION public.first_order_rule(OUT code text, OUT min_total numeric, OUT days integer)
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$ SELECT 'FIRST-ORDER'::text, 1500::numeric, 7 $$;
REVOKE ALL ON FUNCTION public.first_order_rule() FROM PUBLIC, anon, authenticated;

-- place_order_core is changed in place, not pasted whole: Fix 170 changed the
-- live one in place too (orders without login), and that must stay.
DO $patch$
DECLARE
  v_def  text := replace(pg_get_functiondef('public.place_order_core(jsonb, text, text, text, text, text, text, text, text, text, text, text, text, numeric)'::regprocedure), chr(13), '');
  v_from text := $from$  -- Fix 176: an order with the first-order coupon has that one discount only.
  IF v_method IN ('bkash', 'nagad') AND v_left >= 1000
     AND upper(trim(COALESCE(p_promo_code, ''))) <> (SELECT r.code FROM first_order_rule() r) THEN$from$;
  v_to   text := $to$  IF v_method IN ('bkash', 'nagad') AND v_left >= 1000 THEN$to$;
BEGIN
  IF position('Fix 176: an order with' IN v_def) = 0 THEN
    RETURN;
  END IF;
  IF (length(v_def) - length(replace(v_def, v_from, ''))) <> length(v_from) THEN
    RAISE EXCEPTION 'place_order_core is not as expected. Nothing was changed: send this message to Claude.';
  END IF;
  EXECUTE replace(v_def, v_from, v_to);
END;
$patch$;

COMMIT;

NOTIFY pgrst, 'reload schema';

SELECT 'Fix 176 SQL undone' AS result;
