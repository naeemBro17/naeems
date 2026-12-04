-- =====================================================================
-- Fix 74.2 — undo ONE wrong login merge (Borsha), one-time data fix.
--
-- On 4 Dec 2026 the "Merge with another customer" screen (Fix 74.1) was
-- used the wrong way round: it KEPT sathiaktersathi123@gmail.com and
-- JOINED asbarsha4@gmail.com (her main login) into it. This puts every
-- row that merge moved back exactly as its log ("moved" in
-- customer_merges) recorded it, removes the join, and marks the merge
-- as undone.
--
-- Paste the whole file into the Supabase SQL Editor and press Run once.
-- It is one transaction: if any check fails, nothing is changed. It
-- ends with "Fix 74.2 undo done". Running it a second time stops with
-- "Already undone" and changes nothing.
--
-- Safety checks (any failing one stops everything):
--   * exactly one live (not undone) login merge kept=sathiaktersathi123,
--     removed=asbarsha4, and its join row;
--   * every moved row is still where the merge put it (nothing edited
--     since);
--   * no wallet entries on either login (the Batch 60 wallet trigger
--     moves wallet rows on a merge without logging them; there were none);
--   * the money totals, customers' dues, the number of orders and every
--     stock number are identical at the end.
--
-- One addition (6b below): asbarsha4 gets her own plain, visible
-- customers row, so that hiding sathiaktersathi123 afterwards (same phone
-- number) does not hide her too.
--
-- The emergency "redo the merge" file is
-- migration-072-undo-borsha-merge-undo.sql.
-- =====================================================================

BEGIN;

-- The marker for an undone merge (same column names as kaarbar_imports).
ALTER TABLE customer_merges ADD COLUMN IF NOT EXISTS undone_at timestamptz;
ALTER TABLE customer_merges ADD COLUMN IF NOT EXISTS undone_by_username text;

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
  v_main_id   uuid;
  v_other_id  uuid;
  v_main_key  text;
  v_other_key text;
  v_merge     customer_merges%ROWTYPE;
  v_n         integer;
  v_e         jsonb;
  v_t         text;
  v_id        text;
  v_old       jsonb;
  v_rows      integer;
  v_cust      customers%ROWTYPE;
  v_note      customer_notes%ROWTYPE;
  v_role      customer_contact_roles%ROWTYPE;
  v_acc       store_wallet_access%ROWTYPE;
  v_money0    jsonb;
  v_dues0     numeric;
  v_orders0   bigint;
  v_stock0    jsonb;
  v_stock_sql constant text :=
    'SELECT jsonb_build_object('
    || '''products'', (SELECT COALESCE(sum(stock_quantity), 0) FROM products), '
    || '''options'', (SELECT COALESCE(sum(stock_quantity), 0) FROM product_variants), '
    || '''lots_left'', (SELECT COALESCE(sum(qty_remaining), 0) FROM lot_items), '
    || '''sold_from_lots'', (SELECT COALESCE(sum(units), 0) FROM order_item_lots), '
    || '''back_to_lots'', (SELECT COALESCE(sum(units_back), 0) FROM order_item_lots), '
    || '''shortfalls'', (SELECT COALESCE(sum(units), 0) FROM stock_shortfalls), '
    || '''write_offs'', (SELECT COALESCE(sum(units), 0) FROM stock_write_offs))';
  v_stock1    jsonb;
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

  -- 2. Exactly that one live merge, and its join.
  SELECT count(*) INTO v_n FROM customer_merges
  WHERE kind = 'merge' AND kept_key = v_other_key AND removed_key = v_main_key AND undone_at IS NULL;
  IF v_n = 0 THEN
    IF EXISTS (SELECT 1 FROM customer_merges WHERE kind = 'merge' AND kept_key = v_other_key
               AND removed_key = v_main_key AND undone_at IS NOT NULL) THEN
      RAISE EXCEPTION 'Already undone: this fix was run before. Nothing was changed.';
    END IF;
    RAISE EXCEPTION 'Stopped: the wrong merge was not found. Nothing was changed.';
  END IF;
  IF v_n > 1 THEN
    RAISE EXCEPTION 'Stopped: % such merges were found, expected 1. Nothing was changed.', v_n;
  END IF;
  SELECT * INTO v_merge FROM customer_merges
  WHERE kind = 'merge' AND kept_key = v_other_key AND removed_key = v_main_key AND undone_at IS NULL
  FOR UPDATE;
  IF NOT EXISTS (SELECT 1 FROM customer_login_joins
                 WHERE profile_id = v_main_id AND kept_profile_id = v_other_id AND merge_id = v_merge.id) THEN
    RAISE EXCEPTION 'Stopped: the join row for that merge is missing. Nothing was changed.';
  END IF;
  IF EXISTS (SELECT 1 FROM customer_login_joins WHERE profile_id <> v_main_id
             AND (profile_id IN (v_main_id, v_other_id) OR kept_profile_id IN (v_main_id, v_other_id))) THEN
    RAISE EXCEPTION 'Stopped: another login is joined to one of these. Nothing was changed.';
  END IF;

  -- 3. The Batch 60 wallet trigger moved asbarsha4's wallet rows to the
  --    kept login without logging which ones. There were none; stop if
  --    either login has any now (they could not be told apart).
  IF EXISTS (SELECT 1 FROM store_wallet_entries WHERE customer_key IN (v_main_key, v_other_key))
     OR EXISTS (SELECT 1 FROM store_wallet_requests WHERE customer_key IN (v_main_key, v_other_key)) THEN
    RAISE EXCEPTION 'Stopped: there are wallet entries on one of the two logins. Nothing was changed.';
  END IF;

  -- 4. The numbers that must not change.
  v_money0 := customer_money_totals();
  SELECT COALESCE(sum(d.order_due + d.previous_left), 0) INTO v_dues0 FROM money_customer_dues() d;
  SELECT count(*) INTO v_orders0 FROM orders;
  EXECUTE v_stock_sql INTO v_stock0;

  -- 5. Put every moved row back, last moved first.
  PERFORM set_config('app.activity_quiet', 'on', true);
  FOR v_e IN SELECT e FROM jsonb_array_elements(v_merge.moved) WITH ORDINALITY AS x(e, n) ORDER BY n DESC LOOP
    v_t := v_e ->> 'table';
    v_id := v_e ->> 'id';
    v_old := v_e -> 'old';
    IF v_old = 'null'::jsonb THEN
      v_old := NULL;
    END IF;
    v_rows := 1;

    IF v_t = 'profiles' THEN
      UPDATE profiles p SET
        phone        = CASE WHEN v_old ? 'phone' THEN v_old ->> 'phone' ELSE p.phone END,
        division     = CASE WHEN v_old ? 'division' THEN v_old ->> 'division' ELSE p.division END,
        district     = CASE WHEN v_old ? 'district' THEN v_old ->> 'district' ELSE p.district END,
        thana        = CASE WHEN v_old ? 'thana' THEN v_old ->> 'thana' ELSE p.thana END,
        address_line = CASE WHEN v_old ? 'address_line' THEN v_old ->> 'address_line' ELSE p.address_line END
      WHERE p.id = v_id::uuid;
      GET DIAGNOSTICS v_rows = ROW_COUNT;

    ELSIF v_t = 'customer_phones' THEN
      IF v_old IS NULL THEN
        DELETE FROM customer_phones WHERE phone_key = v_id AND customer_key = v_other_key;
      ELSE
        UPDATE customer_phones SET customer_key = v_old ->> 'customer_key', source = v_old ->> 'source'
        WHERE phone_key = v_id AND customer_key = v_other_key;
      END IF;
      GET DIAGNOSTICS v_rows = ROW_COUNT;

    ELSIF v_t = 'customer_opening_dues' THEN
      UPDATE customer_opening_dues SET phone_key = v_old ->> 'phone_key' WHERE id::text = v_id;
      GET DIAGNOSTICS v_rows = ROW_COUNT;
    ELSIF v_t = 'customer_due_payments' THEN
      UPDATE customer_due_payments SET phone_key = v_old ->> 'phone_key' WHERE id::text = v_id;
      GET DIAGNOSTICS v_rows = ROW_COUNT;
    ELSIF v_t = 'customer_previous_corrections' THEN
      UPDATE customer_previous_corrections SET phone_key = v_old ->> 'phone_key' WHERE id::text = v_id;
      GET DIAGNOSTICS v_rows = ROW_COUNT;

    ELSIF v_t = 'customer_due_reminders' THEN
      UPDATE customer_due_reminders SET customer_key = v_old ->> 'customer_key', phone_key = v_old ->> 'phone_key'
      WHERE id::text = v_id;
      GET DIAGNOSTICS v_rows = ROW_COUNT;
    ELSIF v_t = 'kaarbar_bills' THEN
      UPDATE kaarbar_bills SET customer_key = v_old ->> 'customer_key', phone_key = v_old ->> 'phone_key'
      WHERE id::text = v_id;
      GET DIAGNOSTICS v_rows = ROW_COUNT;
    ELSIF v_t = 'kaarbar_imports' THEN
      UPDATE kaarbar_imports SET customer_key = v_old ->> 'customer_key' WHERE id::text = v_id;
      GET DIAGNOSTICS v_rows = ROW_COUNT;

    -- Only the orders the log names, and only while they still point at
    -- the kept login.
    ELSIF v_t = 'orders.customer_id' THEN
      UPDATE orders SET customer_id = (v_e ->> 'old')::uuid WHERE id::text = v_id AND customer_id = v_other_id;
      GET DIAGNOSTICS v_rows = ROW_COUNT;
    ELSIF v_t = 'orders.admin_customer_id' THEN
      UPDATE orders SET admin_customer_id = (v_e ->> 'old')::uuid WHERE id::text = v_id AND admin_customer_id = v_other_id;
      GET DIAGNOSTICS v_rows = ROW_COUNT;

    ELSIF v_t = 'customer_notes' THEN
      DELETE FROM customer_notes WHERE customer_id = v_id::uuid;
      IF v_old IS NOT NULL THEN
        v_note := jsonb_populate_record(NULL::customer_notes, v_old);
        INSERT INTO customer_notes SELECT (v_note).*;
      END IF;

    -- The merge copied her wishlist to the kept login (keeping one that
    -- was already there) and deleted hers. Hers comes back; the kept
    -- login's copy stays, because the log can't tell it from one that
    -- login already had.
    ELSIF v_t = 'wishlist_items' THEN
      INSERT INTO wishlist_items (customer_id, product_id, created_at)
      SELECT (v_e ->> 'old')::uuid, w.product_id, w.created_at
      FROM wishlist_items w WHERE w.customer_id = v_other_id AND w.product_id::text = v_id
      ON CONFLICT (customer_id, product_id) DO NOTHING;

    ELSIF v_t = 'store_wallet_access' THEN
      v_acc := jsonb_populate_record(NULL::store_wallet_access, v_old);
      DELETE FROM store_wallet_access a
      WHERE a.customer_key = v_other_key AND (to_jsonb(a) - 'customer_key') = (v_old - 'customer_key');
      DELETE FROM store_wallet_access WHERE customer_key = v_id;
      INSERT INTO store_wallet_access SELECT (v_acc).*;

    ELSIF v_t = 'customer_contact_roles' THEN
      v_role := jsonb_populate_record(NULL::customer_contact_roles, v_old);
      DELETE FROM customer_contact_roles WHERE customer_key = v_id;
      INSERT INTO customer_contact_roles SELECT (v_role).*;

    ELSIF v_t = 'customers' THEN
      IF v_old IS NULL THEN
        DELETE FROM customers WHERE customer_key = v_id;
        GET DIAGNOSTICS v_rows = ROW_COUNT;
      ELSE
        v_cust := jsonb_populate_record(NULL::customers, jsonb_build_object('name_locked', false) || v_old);
        DELETE FROM customers WHERE customer_key = v_id;
        INSERT INTO customers SELECT (v_cust).*;
      END IF;

    ELSE
      RAISE EXCEPTION 'Stopped: the merge log has a row of "%", which this fix does not know. Nothing was changed.', v_t;
    END IF;

    IF v_rows <> 1 THEN
      RAISE EXCEPTION 'Stopped: % % was changed after the merge. Nothing was changed.', v_t, v_id;
    END IF;
  END LOOP;
  PERFORM set_config('app.activity_quiet', 'off', true);

  -- 6. The join goes; the merge is marked undone.
  DELETE FROM customer_login_joins WHERE profile_id = v_main_id AND merge_id = v_merge.id;
  UPDATE customer_merges SET undone_at = now(), undone_by_username = current_actor_username()
  WHERE id = v_merge.id;

  -- 6b. Both logins share the number 01813111440. In the Customers list a
  --     login with no customers row of its own takes "Hidden" from any
  --     other customer on the same number, so hiding sathiaktersathi123
  --     afterwards would hide asbarsha4 too. Her own visible row (with no
  --     number on it, so the Hide button's same-number sweep never reaches
  --     it) keeps her shown. It has no name, note or address: those still
  --     come from her login.
  INSERT INTO customers (customer_key, phone_key, full_name, hidden, created_by, created_by_username, updated_by_username)
  VALUES (v_main_key, NULL, '', false, auth.uid(), current_actor_username(), current_actor_username());

  -- 7. Both logins are their own customers again.
  IF EXISTS (SELECT 1 FROM order_customer_keys() k JOIN orders o ON o.id = k.order_id
             WHERE o.customer_id = v_main_id AND k.customer_key <> v_main_key) THEN
    RAISE EXCEPTION 'Stopped: some of her orders would not come back. Nothing was changed.';
  END IF;

  -- 8. Nothing else may change.
  EXECUTE v_stock_sql INTO v_stock1;
  IF customer_money_totals() IS DISTINCT FROM v_money0
     OR (SELECT COALESCE(sum(d.order_due + d.previous_left), 0) FROM money_customer_dues() d) IS DISTINCT FROM v_dues0
     OR (SELECT count(*) FROM orders) IS DISTINCT FROM v_orders0
     OR v_stock1 IS DISTINCT FROM v_stock0 THEN
    RAISE EXCEPTION 'Stopped: the money, orders or stock numbers would change. Nothing was changed.';
  END IF;

  PERFORM write_activity('customer.merge_undone', 'customer', v_main_key, 'Borsha',
    'Login merge undone (Borsha)',
    jsonb_build_object('merge_id', v_merge.id, 'kept_login', c_main, 'other_login', c_other,
                       'rows', jsonb_array_length(v_merge.moved)));
END;
$fix$;

COMMIT;

SELECT 'Fix 74.2 undo done' AS result;
