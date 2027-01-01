-- Fix 176: the first order has ONE discount. When the first-order coupon
-- (FIRST-ORDER, Fix 175) comes off, paying in advance by bKash / Nagad adds
-- nothing more. Every other order keeps the advance discount as before.
-- The smallest order for the coupon can now be changed in Admin → Promo
-- codes → FIRST-ORDER → Edit (setting first_order_min; missing = 1500).
--
-- Needs Fix 175's SQL (migration-106) first. It replaces first_order_rule and
-- adds one condition to place_order_core. No saved order, price, stock or
-- payment is changed.
-- Safe to run more than once. All or nothing.
-- Undo: migration-107-fix176-one-first-discount-undo.sql.

BEGIN;

DO $$
BEGIN
  IF to_regprocedure('public.first_order_rule()') IS NULL THEN
    RAISE EXCEPTION 'Run the Fix 175 SQL first, then this one.';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.first_order_rule(OUT code text, OUT min_total numeric, OUT days integer)
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT 'FIRST-ORDER'::text,
         COALESCE((SELECT CASE WHEN trim(s.value) ~ '^[0-9]{1,7}$' AND trim(s.value)::numeric > 0 THEN trim(s.value)::numeric END
                   FROM app_settings s WHERE s.key = 'first_order_min'), 1500::numeric),
         7
$$;
REVOKE ALL ON FUNCTION public.first_order_rule() FROM PUBLIC, anon, authenticated;

-- place_order_core is changed in place, not pasted whole: Fix 170 changed the
-- live one in place too (orders without login), and that must stay.
DO $patch$
DECLARE
  v_def  text := replace(pg_get_functiondef('public.place_order_core(jsonb, text, text, text, text, text, text, text, text, text, text, text, text, numeric)'::regprocedure), chr(13), '');
  v_from text := $from$  IF v_method IN ('bkash', 'nagad') AND v_left >= 1000 THEN$from$;
  v_to   text := $to$  -- Fix 176: an order with the first-order coupon has that one discount only.
  IF v_method IN ('bkash', 'nagad') AND v_left >= 1000
     AND upper(trim(COALESCE(p_promo_code, ''))) <> (SELECT r.code FROM first_order_rule() r) THEN$to$;
BEGIN
  IF position('Fix 176: an order with' IN v_def) > 0 THEN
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

SELECT 'Fix 176: one discount on the first order, ready' AS result;
