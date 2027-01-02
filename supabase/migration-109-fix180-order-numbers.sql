-- ============================================================
-- Fix 180: order numbers by year (NM27-10001), and an Activity Log
-- that opens.
--
-- 1. A new order is NM + year + "-" + number. The number starts at 10001
--    every 1 January (Bangladesh time). It is counted in a table, so it is
--    used only when the order is really saved: an order that fails gives
--    its number back.
-- 2. An order whose customer name starts with "E2E" (the automatic tests)
--    gets an old-style NM- number and never touches the new ones.
-- 3. The Activity Log's rule is checked once per look, not once per entry.
--
-- No order that exists is changed. Safe to run twice.
-- Undo: migration-109-fix180-order-numbers-undo.sql
-- ============================================================
BEGIN;

CREATE TABLE IF NOT EXISTS order_number_years (
  year        text PRIMARY KEY CHECK (year ~ '^\d{2}$'),
  next_number bigint NOT NULL CHECK (next_number > 0)
);
ALTER TABLE order_number_years ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON order_number_years FROM PUBLIC, anon, authenticated;

-- "27" in 2027, by Bangladesh time.
CREATE OR REPLACE FUNCTION order_number_year()
RETURNS text
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT to_char(now() AT TIME ZONE 'Asia/Dhaka', 'YY');
$$;
REVOKE ALL ON FUNCTION order_number_year() FROM PUBLIC, anon, authenticated;

-- One order at a time gets a number. The website's order function takes
-- its turn before it touches any stock, so a website order and an admin
-- order of the same product can't wait for each other.
CREATE OR REPLACE FUNCTION order_number_turn()
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT pg_advisory_xact_lock(hashtext('order_number'));
$$;
REVOKE ALL ON FUNCTION order_number_turn() FROM PUBLIC, anon, authenticated;

-- The only place an order number is made.
CREATE OR REPLACE FUNCTION next_order_number(p_customer_name text)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_year   text := order_number_year();
  v_number bigint;
  v_result text;
BEGIN
  LOOP
    IF lower(trim(COALESCE(p_customer_name, ''))) LIKE 'e2e%' THEN
      v_result := 'NM-' || nextval('order_number_seq');
    ELSE
      PERFORM order_number_turn();
      INSERT INTO order_number_years AS y (year, next_number) VALUES (v_year, 10002)
      ON CONFLICT (year) DO UPDATE SET next_number = y.next_number + 1
      RETURNING y.next_number - 1 INTO v_number;
      v_result := 'NM' || v_year || '-' || v_number;
    END IF;
    EXIT WHEN NOT EXISTS (SELECT 1 FROM orders WHERE order_number = v_result);
  END LOOP;
  RETURN v_result;
END;
$$;
REVOKE ALL ON FUNCTION next_order_number(text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION next_order_number()
RETURNS text
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT next_order_number(NULL::text);
$$;
REVOKE ALL ON FUNCTION next_order_number() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION order_number_next_value()
RETURNS bigint
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
  SELECT COALESCE((SELECT next_number FROM order_number_years WHERE year = order_number_year()), 10001);
$$;
REVOKE ALL ON FUNCTION order_number_next_value() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION admin_order_number_info()
RETURNS TABLE (prefix text, next_number bigint, suffix text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'Not authorized.';
  END IF;
  RETURN QUERY SELECT 'NM' || order_number_year() || '-', order_number_next_value(), ''::text;
END;
$$;

-- p_prefix and p_suffix are no longer used (the letters and the year are
-- fixed, because Steadfast's payouts are matched by them). They stay so an
-- older copy of the admin that is still open keeps working.
CREATE OR REPLACE FUNCTION admin_set_order_number_format(p_prefix text, p_next_number bigint, p_suffix text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_year    text := order_number_year();
  v_current bigint;
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'Not authorized.';
  END IF;
  IF p_next_number IS NULL OR p_next_number < 1 THEN
    RAISE EXCEPTION 'Next number must be 1 or more.';
  END IF;
  IF p_next_number > 9999999 THEN
    RAISE EXCEPTION 'That number is too long.';
  END IF;

  PERFORM order_number_turn();
  v_current := order_number_next_value();
  IF p_next_number < v_current THEN
    RAISE EXCEPTION 'The next number can only go up. It is now %.', v_current;
  END IF;
  IF p_next_number > v_current THEN
    INSERT INTO order_number_years (year, next_number) VALUES (v_year, p_next_number)
    ON CONFLICT (year) DO UPDATE SET next_number = EXCLUDED.next_number;
    PERFORM write_activity('settings.order_number', 'setting', 'order_number_years', 'Next order number',
      format('Next order number NM%s-%s → NM%s-%s', v_year, v_current, v_year, p_next_number),
      jsonb_build_object('next_number', jsonb_build_object('from', v_current, 'to', p_next_number)));
  END IF;
  RETURN true;
END;
$$;

-- The two functions that save orders: only the words below change in them,
-- the rest stays exactly as it is on the shop today.
DO $patch$
DECLARE
  v_fn    record;
  v_def   text;
  v_found integer := 0;
  c_fee   constant text := E'  SELECT COALESCE(\n    (SELECT value::numeric FROM app_settings WHERE key = ''delivery_fee_'' || p_delivery_zone)';
  c_turn  constant text := E'  -- Fix 180: this order''s turn for a number, before any stock is touched.\n  PERFORM order_number_turn();\n\n';
BEGIN
  FOR v_fn IN
    SELECT p.oid, p.proname FROM pg_proc p
    WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('place_order_core', 'admin_create_order')
  LOOP
    v_found := v_found + 1;
    v_def := replace(pg_get_functiondef(v_fn.oid), E'\r\n', E'\n');
    IF position('next_order_number(p_full_name)' IN v_def) = 0 THEN
      IF (length(v_def) - length(replace(v_def, 'next_order_number()', ''))) <> length('next_order_number()') THEN
        RAISE EXCEPTION 'Fix 180 stopped, nothing was changed: % is not as expected (number).', v_fn.proname;
      END IF;
      v_def := replace(v_def, 'next_order_number()', 'next_order_number(p_full_name)');
      IF v_fn.proname = 'place_order_core' THEN
        IF (length(v_def) - length(replace(v_def, c_fee, ''))) <> length(c_fee) THEN
          RAISE EXCEPTION 'Fix 180 stopped, nothing was changed: % is not as expected (turn).', v_fn.proname;
        END IF;
        v_def := replace(v_def, c_fee, c_turn || c_fee);
      END IF;
      EXECUTE v_def;
    END IF;
  END LOOP;
  IF v_found <> 2 THEN
    RAISE EXCEPTION 'Fix 180 stopped, nothing was changed: found % order functions, expected 2.', v_found;
  END IF;
END
$patch$;

-- The Activity Log: the same rule (Super Admin only), asked once.
DROP POLICY IF EXISTS "activity_log_admin_read" ON activity_log;
CREATE POLICY "activity_log_admin_read"
  ON activity_log FOR SELECT TO authenticated
  USING ((SELECT is_admin()));

COMMIT;

NOTIFY pgrst, 'reload schema';

SELECT 'Fix 180 is ready. The next order will be NM' || order_number_year() || '-' || order_number_next_value() AS result;
