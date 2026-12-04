-- =====================================================================
-- Fix 74.2b — Borsha's second number 01811509597 moves to her main login
-- asbarsha4@gmail.com. One-time data fix.
--
-- On 1 Dec 2026 the no-login Kaarbar customer "Borsha" (01811509597,
-- note "From Kaarbar") was merged into sathiaktersathi123@gmail.com,
-- Borsha's second login (Hidden since Fix 74.2). That merge (customer_merges
-- 95827828-d7ed-43bb-8797-8e93a5177bff) moved only two things: the number
-- and the note. This moves both to asbarsha4@gmail.com.
--
-- Kaarbar bill SS0934 (4,030 taka) is NOT in the database: the imported
-- Kaarbar bills go SS0933, SS0935 with no SS0934, and no order, previous
-- balance or payment mentions it. There is nothing to move or turn into an
-- order, so this fix does not touch bills or orders. See reports/fix-74-2b.txt.
--
-- Paste the whole file into the Supabase SQL Editor and press Run once.
-- It is one transaction: if any check fails, nothing is changed. It ends
-- with "Fix 74.2b done". Running it a second time stops with "Already
-- done" and changes nothing.
--
-- Safety checks (any failing one stops everything):
--   * both logins exist; the number 01811509597 is on sathiaktersathi123;
--   * Fix 74.2 is in place: asbarsha4 has orders NM-3316 and NM-5008,
--     sathiaktersathi123 has no orders;
--   * SS0934 is still not an order and not a Kaarbar bill (if it appeared,
--     this fix is out of date);
--   * the money totals, customers' dues, the number of orders, every stock
--     number and Borsha's own orders and dues are identical at the end.
--
-- The emergency "put it back" file is
-- migration-073-borsha-kaarbar-bill-undo.sql.
-- =====================================================================

BEGIN;

-- Act as the Super Admin inside this run only: the money checks and the
-- activity log need a signed-in admin (the SQL Editor has none).
SELECT set_config('request.jwt.claims',
                  json_build_object('sub', (SELECT id FROM profiles WHERE role = 'admin' AND status = 'approved'
                                            ORDER BY created_at LIMIT 1),
                                    'role', 'authenticated', 'aal', 'aal2')::text, true);

DO $fix$
DECLARE
  c_main      constant text := 'asbarsha4@gmail.com';
  c_other     constant text := 'sathiaktersathi123@gmail.com';
  c_phone     constant text := '01811509597';
  c_note      constant text := E'From Borsha (01811509597):\nFrom Kaarbar';
  v_main_id   uuid;
  v_other_id  uuid;
  v_main_key  text;
  v_other_key text;
  v_note      customer_notes%ROWTYPE;
  v_note_done text := 'left';
  v_mine0     jsonb;
  v_mine1     jsonb;
  v_money0    jsonb;
  v_dues0     numeric;
  v_orders0   bigint;
  v_stock0    jsonb;
  v_stock1    jsonb;
  v_stock_sql constant text :=
    'SELECT jsonb_build_object('
    || '''products'', (SELECT COALESCE(sum(stock_quantity), 0) FROM products), '
    || '''options'', (SELECT COALESCE(sum(stock_quantity), 0) FROM product_variants), '
    || '''lots_left'', (SELECT COALESCE(sum(qty_remaining), 0) FROM lot_items), '
    || '''sold_from_lots'', (SELECT COALESCE(sum(units), 0) FROM order_item_lots), '
    || '''back_to_lots'', (SELECT COALESCE(sum(units_back), 0) FROM order_item_lots), '
    || '''shortfalls'', (SELECT COALESCE(sum(units), 0) FROM stock_shortfalls), '
    || '''write_offs'', (SELECT COALESCE(sum(units), 0) FROM stock_write_offs))';
  -- Borsha's orders, total bought and amount owed, by customer.
  v_mine_sql  constant text :=
    'SELECT jsonb_build_object('
    || '''orders'', (SELECT COALESCE(jsonb_agg(o.order_number ORDER BY o.order_number), ''[]'') '
    || '             FROM order_customer_keys() k JOIN orders o ON o.id = k.order_id WHERE k.customer_key = $1), '
    || '''bought'', (SELECT COALESCE(sum(o.total), 0) '
    || '             FROM order_customer_keys() k JOIN orders o ON o.id = k.order_id WHERE k.customer_key = $1), '
    || '''owed'', (SELECT COALESCE(sum(d.order_due + d.previous_left), 0) FROM money_customer_dues() d WHERE d.customer_key = $1), '
    || '''other_orders'', (SELECT count(*) FROM order_customer_keys() k WHERE k.customer_key = $2), '
    || '''other_owed'', (SELECT COALESCE(sum(d.order_due + d.previous_left), 0) FROM money_customer_dues() d WHERE d.customer_key = $2))';
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'Stopped: the Super Admin login was not found. Nothing was changed.';
  END IF;

  -- 1. The two logins, by email.
  SELECT u.id INTO v_main_id FROM auth.users u JOIN profiles p ON p.id = u.id
  WHERE lower(u.email) = c_main AND p.role = 'customer';
  SELECT u.id INTO v_other_id FROM auth.users u JOIN profiles p ON p.id = u.id
  WHERE lower(u.email) = c_other AND p.role = 'customer';
  IF v_main_id IS NULL OR v_other_id IS NULL THEN
    RAISE EXCEPTION 'Stopped: one of the two Borsha logins was not found. Nothing was changed.';
  END IF;
  v_main_key := 'p:' || v_main_id;
  v_other_key := 'p:' || v_other_id;
  PERFORM 1 FROM profiles WHERE id IN (v_main_id, v_other_id) FOR UPDATE;
  PERFORM pg_advisory_xact_lock(hashtext('customer_phones'));

  -- 2. The number is still on the second login.
  IF EXISTS (SELECT 1 FROM customer_phones WHERE phone_key = c_phone AND customer_key = v_main_key) THEN
    RAISE EXCEPTION 'Already done: 01811509597 is already on asbarsha4. Nothing was changed.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM customer_phones WHERE phone_key = c_phone AND customer_key = v_other_key) THEN
    RAISE EXCEPTION 'Stopped: the number 01811509597 is not on sathiaktersathi123. Nothing was changed.';
  END IF;

  -- 3. Fix 74.2 is in place.
  IF (SELECT count(*) FROM orders WHERE customer_id = v_main_id AND order_number IN ('NM-3316', 'NM-5008')) <> 2 THEN
    RAISE EXCEPTION 'Stopped: asbarsha4 does not have orders NM-3316 and NM-5008 (was Fix 74.2 run?). Nothing was changed.';
  END IF;
  IF EXISTS (SELECT 1 FROM order_customer_keys() k WHERE k.customer_key = v_other_key)
     OR EXISTS (SELECT 1 FROM orders WHERE v_other_id IN (customer_id, admin_customer_id)) THEN
    RAISE EXCEPTION 'Stopped: sathiaktersathi123 has orders (was Fix 74.2 run?). Nothing was changed.';
  END IF;

  -- 4. SS0934 is still missing (if it has appeared, this fix is out of date).
  IF EXISTS (SELECT 1 FROM orders WHERE order_number = 'SS0934') THEN
    RAISE EXCEPTION 'Stopped: order SS0934 already exists. Nothing was changed.';
  END IF;
  IF EXISTS (SELECT 1 FROM kaarbar_bills WHERE bill_no IN ('SS0934', '0934', '934')) THEN
    RAISE EXCEPTION 'Stopped: Kaarbar bill SS0934 is in the shop now. Nothing was changed.';
  END IF;

  -- 5. The numbers that must not change.
  v_money0 := customer_money_totals();
  SELECT COALESCE(sum(d.order_due + d.previous_left), 0) INTO v_dues0 FROM money_customer_dues() d;
  SELECT count(*) INTO v_orders0 FROM orders;
  EXECUTE v_stock_sql INTO v_stock0;
  EXECUTE v_mine_sql INTO v_mine0 USING v_main_key, v_other_key;

  -- 6. The number moves (its source "merge" stays).
  UPDATE customer_phones SET customer_key = v_main_key
  WHERE phone_key = c_phone AND customer_key = v_other_key;

  -- 7. The note moves, only while it is exactly what the merge wrote.
  SELECT * INTO v_note FROM customer_notes WHERE customer_id = v_other_id FOR UPDATE;
  IF FOUND AND v_note.note = c_note THEN
    IF EXISTS (SELECT 1 FROM customer_notes WHERE customer_id = v_main_id) THEN
      UPDATE customer_notes SET note = CASE WHEN btrim(COALESCE(note, '')) = '' THEN c_note
                                            ELSE note || E'\n\n' || c_note END,
                                updated_at = now(), updated_by = current_actor_username()
      WHERE customer_id = v_main_id;
      DELETE FROM customer_notes WHERE customer_id = v_other_id;
      v_note_done := 'added to her note';
    ELSE
      UPDATE customer_notes SET customer_id = v_main_id, updated_at = now(), updated_by = current_actor_username()
      WHERE customer_id = v_other_id;
      v_note_done := 'moved';
    END IF;
  END IF;

  -- 8. Nothing else may change.
  EXECUTE v_stock_sql INTO v_stock1;
  EXECUTE v_mine_sql INTO v_mine1 USING v_main_key, v_other_key;
  IF customer_money_totals() IS DISTINCT FROM v_money0
     OR (SELECT COALESCE(sum(d.order_due + d.previous_left), 0) FROM money_customer_dues() d) IS DISTINCT FROM v_dues0
     OR (SELECT count(*) FROM orders) IS DISTINCT FROM v_orders0
     OR v_stock1 IS DISTINCT FROM v_stock0
     OR v_mine1 IS DISTINCT FROM v_mine0 THEN
    RAISE EXCEPTION 'Stopped: the money, orders or stock numbers would change. Nothing was changed.';
  END IF;
  IF (v_mine1 ->> 'owed')::numeric <> 0 OR (v_mine1 ->> 'other_orders')::integer <> 0
     OR (v_mine1 ->> 'other_owed')::numeric <> 0 THEN
    RAISE EXCEPTION 'Stopped: Borsha would owe money, or sathiaktersathi123 would have orders. Nothing was changed.';
  END IF;

  PERFORM write_activity('customer.number_moved', 'customer', v_main_key, 'Borsha',
    'Number 01811509597 moved to Borsha (asbarsha4)',
    jsonb_build_object('phone', c_phone, 'from_login', c_other, 'to_login', c_main, 'note', v_note_done,
                       'merge_id', '95827828-d7ed-43bb-8797-8e93a5177bff'));
END;
$fix$;

COMMIT;

SELECT 'Fix 74.2b done' AS result;
