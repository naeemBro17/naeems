-- Undo of migration-109 (Fix 180). Orders keep the numbers they have.
-- New orders go back to NM- and the old running number.
BEGIN;

DO $patch$
DECLARE
  v_fn  record;
  v_def text;
BEGIN
  FOR v_fn IN
    SELECT p.oid FROM pg_proc p
    WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('place_order_core', 'admin_create_order')
  LOOP
    v_def := replace(pg_get_functiondef(v_fn.oid), 'next_order_number(p_full_name)', 'next_order_number()');
    v_def := replace(v_def, E'  -- Fix 180: this order''s turn for a number, before any stock is touched.\n  PERFORM order_number_turn();\n\n', '');
    EXECUTE v_def;
  END LOOP;
END
$patch$;

CREATE OR REPLACE FUNCTION public.next_order_number()
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_prefix    text;
  v_suffix    text;
  v_candidate text;
BEGIN
  SELECT COALESCE((SELECT value FROM app_settings WHERE key = 'order_number_prefix'), 'NM-') INTO v_prefix;
  SELECT COALESCE((SELECT value FROM app_settings WHERE key = 'order_number_suffix'), '') INTO v_suffix;
  LOOP
    v_candidate := v_prefix || nextval('order_number_seq') || v_suffix;
    EXIT WHEN NOT EXISTS (SELECT 1 FROM orders WHERE order_number = v_candidate);
  END LOOP;
  RETURN v_candidate;
END;
$function$;

CREATE OR REPLACE FUNCTION public.order_number_next_value()
 RETURNS bigint
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT CASE WHEN is_called THEN last_value + 1 ELSE last_value END FROM order_number_seq;
$function$;

CREATE OR REPLACE FUNCTION public.admin_order_number_info()
 RETURNS TABLE(prefix text, next_number bigint, suffix text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'Not authorized.';
  END IF;
  RETURN QUERY SELECT
    COALESCE((SELECT value FROM app_settings WHERE key = 'order_number_prefix'), 'NM-'),
    order_number_next_value(),
    COALESCE((SELECT value FROM app_settings WHERE key = 'order_number_suffix'), '');
END;
$function$;

CREATE OR REPLACE FUNCTION public.admin_set_order_number_format(p_prefix text, p_next_number bigint, p_suffix text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_current bigint;
  v_prefix  text := COALESCE(p_prefix, '');
  v_suffix  text := COALESCE(p_suffix, '');
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'Not authorized.';
  END IF;
  IF v_prefix !~ '^[A-Za-z0-9._/#-]{0,12}$' OR v_suffix !~ '^[A-Za-z0-9._/#-]{0,12}$' THEN
    RAISE EXCEPTION 'Prefix and suffix may use letters, numbers and - _ . / # (up to 12 characters).';
  END IF;
  IF p_next_number IS NULL OR p_next_number < 1 THEN
    RAISE EXCEPTION 'Next number must be 1 or more.';
  END IF;

  -- One change at a time.
  PERFORM pg_advisory_xact_lock(hashtext('order_number_format'));
  v_current := order_number_next_value();
  IF p_next_number < v_current THEN
    RAISE EXCEPTION 'The next number can only go up. It is now %.', v_current;
  END IF;
  IF p_next_number > v_current THEN
    PERFORM setval('order_number_seq', p_next_number, false);
    PERFORM write_activity('settings.order_number', 'setting', 'order_number_seq', 'Next order number',
      format('Next order number %s → %s', v_current, p_next_number),
      jsonb_build_object('next_number', jsonb_build_object('from', v_current, 'to', p_next_number)));
  END IF;

  INSERT INTO app_settings (key, value) VALUES
    ('order_number_prefix', v_prefix),
    ('order_number_suffix', v_suffix)
  ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value;

  RETURN true;
END;
$function$;

DROP FUNCTION IF EXISTS next_order_number(text);
DROP FUNCTION IF EXISTS order_number_turn();
DROP FUNCTION IF EXISTS order_number_year();
-- order_number_years stays: running Fix 180 again goes on from its number.

DROP POLICY IF EXISTS "activity_log_admin_read" ON activity_log;
CREATE POLICY "activity_log_admin_read"
  ON activity_log FOR SELECT TO authenticated
  USING (is_admin());

COMMIT;

NOTIFY pgrst, 'reload schema';

SELECT 'Fix 180 is undone. The next order will be NM-' || order_number_next_value() AS result;
