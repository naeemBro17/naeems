-- Fix 72.9 (order date + "Taken for myself"), tested on the database (run by
-- e2e/fix-72-9.spec.ts through the Supabase command line).
--
-- SAFE ON THE LIVE DATABASE: everything runs inside ONE transaction that
-- always ends with ROLLBACK. Only made-up rows are added (products
-- "E2E F729 …", their lots, orders and write-offs). Inventory mode is set
-- Off inside the transaction, and On only through inventory.test_mode
-- (undone with everything else). A month lock is added and removed inside
-- the transaction too.
--
-- Before Naeem has run migration-067 the spec puts the migration in front
-- of this file (same transaction, without its BEGIN / COMMIT).
--
-- Result: the row (tag TEST_RESULT, results = JSON list of
-- { name, ok, detail }) of the SELECT before the ROLLBACK.
CREATE TEMP TABLE t_res (n serial, name text, ok boolean, detail text) ON COMMIT DROP;
GRANT ALL ON t_res TO authenticated, anon;
GRANT ALL ON SEQUENCE t_res_n_seq TO authenticated, anon;

DO $test$
DECLARE
  v_admin   uuid;
  v_cust    uuid;
  c_admin   text;
  c_cust    text;
  v_tag     text := to_char(clock_timestamp(), 'HH24MISSMS');
  v_today   date := inventory_dhaka_today();
  v_start   date := money_start_date();
  v_day     date;
  v_at      timestamptz;
  v_lockm   date;
  v_can_lock boolean;
  v_err     text;
  v_j       jsonb;
  v_p1      uuid;   -- Inventory mode Off product
  v_p2      uuid;   -- Inventory mode On product (two lot rows)
  v_lot     uuid;
  v_l1      uuid;
  v_l2      uuid;
  v_o1      uuid;
  v_o2      uuid;
  v_no      text;
  v_entry   uuid;
  v_n0      bigint;
  v_n1      bigint;
  d0        numeric;
  v_acc0    numeric;
  v_acc1    numeric;
  v_p0      jsonb;
  v_p       jsonb;
  v_sales0  jsonb;
  v_cnt     bigint;
  v_items   jsonb;
BEGIN
  SELECT id INTO v_admin FROM auth.users WHERE lower(email) = lower('{{ADMIN_EMAIL}}');
  SELECT id INTO v_cust FROM auth.users WHERE lower(email) = lower('{{CUSTOMER_EMAIL}}');
  IF v_admin IS NULL OR v_cust IS NULL THEN
    RAISE EXCEPTION 'TEST_SETUP:the test accounts were not found';
  END IF;
  c_admin := json_build_object('sub', v_admin, 'role', 'authenticated', 'aal', 'aal2')::text;
  c_cust := json_build_object('sub', v_cust, 'role', 'authenticated')::text;

  EXECUTE $f$CREATE FUNCTION pg_temp.ck(p_name text, p_ok boolean, p_detail text DEFAULT '') RETURNS void
    LANGUAGE sql AS 'INSERT INTO t_res (name, ok, detail) VALUES (p_name, COALESCE(p_ok, false), COALESCE(p_detail, ''''))'$f$;
  EXECUTE $f$CREATE FUNCTION pg_temp.diff() RETURNS numeric LANGUAGE sql AS
    'SELECT (money_position() ->> ''difference'')::numeric'$f$;
  EXECUTE $f$CREATE FUNCTION pg_temp.acc() RETURNS numeric LANGUAGE sql AS
    'SELECT COALESCE(sum(balance), 0) FROM money_account_balances()'$f$;

  PERFORM set_config('inventory.mode_change', 'on', true);
  UPDATE app_settings SET value = 'false' WHERE key = 'inventory_mode';
  PERFORM set_config('inventory.mode_change', '', true);
  PERFORM set_config('inventory.test_mode', '', true);
  PERFORM set_config('request.jwt.claims', c_admin, true);

  -- A day in last month on or after the Money start date (the back date).
  v_day := GREATEST((date_trunc('month', v_today) - interval '1 month')::date + 19, COALESCE(v_start, v_today - 400));
  IF v_day >= v_today THEN
    v_day := v_today - 1;
  END IF;
  v_at := (v_day + time '12:00') AT TIME ZONE 'Asia/Dhaka';
  v_lockm := date_trunc('month', v_day)::date;
  v_can_lock := v_lockm < date_trunc('month', v_today)::date AND NOT money_month_locked(v_day);

  -- ---------------------------------------------------------------- setup
  INSERT INTO products (sku, slug, name, retail_price, stock_status, stock_quantity, is_active)
  VALUES ('E2E-F729-P1-' || v_tag, 'e2e-f729-p1-' || v_tag, 'E2E F729 Cream ' || v_tag, 1000, 'in_stock', 10, true)
  RETURNING id INTO v_p1;
  INSERT INTO product_buying_prices (product_id, unit_cost_bdt) VALUES (v_p1, 400);
  INSERT INTO products (sku, slug, name, retail_price, stock_status, stock_quantity, is_active)
  VALUES ('E2E-F729-P2-' || v_tag, 'e2e-f729-p2-' || v_tag, 'E2E F729 Serum ' || v_tag, 1200, 'in_stock', 0, true)
  RETURNING id INTO v_p2;
  INSERT INTO lots (code, kind, source_type, lot_date, supplier, notes)
  VALUES ('E2E-F729-' || v_tag, 'purchase', 'local', COALESCE(v_start, v_today), 'E2E F729 supplier', 'e2e f729 test')
  RETURNING id INTO v_lot;
  -- Earliest expiry first: L1 (3 at ৳300) goes before L2 (5 at ৳500).
  INSERT INTO lot_items (lot_id, product_id, sort_order, qty, unit_price_foreign, unit_price_bdt, buy_value_bdt,
                         landed_unit_cost_bdt, qty_remaining, expiry_date)
  VALUES (v_lot, v_p2, 1, 5, 500, 500, 2500, 500, 5, v_today + 400) RETURNING id INTO v_l2;
  INSERT INTO lot_items (lot_id, product_id, sort_order, qty, unit_price_foreign, unit_price_bdt, buy_value_bdt,
                         landed_unit_cost_bdt, qty_remaining, expiry_date)
  VALUES (v_lot, v_p2, 2, 3, 300, 300, 900, 300, 3, v_today + 100) RETURNING id INTO v_l1;
  INSERT INTO stock_movements (lot_item_id, movement_type, qty, reference, reason, created_by)
  VALUES (v_l2, 'purchase', 5, 'E2E-F729', NULL, v_admin), (v_l1, 'purchase', 3, 'E2E-F729', NULL, v_admin);

  -- ============================================== PART A — order date
  PERFORM set_config('inventory.test_mode', 'on', true);
  PERFORM inventory_sync_unit(v_p2, NULL);
  d0 := pg_temp.diff();
  v_p0 := money_profit_parts(v_day, v_day);
  v_items := jsonb_build_array(jsonb_build_object('product_id', v_p2, 'variant_id', NULL, 'quantity', 1,
                               'sold_price', 1200, 'sold_unit', NULL, 'reason', NULL, 'reason_note', NULL));

  -- A1 back-dated hand sale, delivered and paid
  SELECT c.order_id, c.order_number INTO v_o1, v_no
  FROM admin_create_order_v3('shop', v_items, 'E2E F729', '01700000000', 'Dhaka', 'Dhaka', 'Gulshan', 'Test road',
                             'hand_delivered', 0, 0, NULL, NULL, NULL, true, NULL, false, 1200, 'cash', NULL, 'cod', NULL,
                             v_day) c;
  PERFORM pg_temp.ck('A1 Back-dated order: saved at 12:00 noon Dhaka on the chosen day',
    (SELECT created_at FROM orders WHERE id = v_o1) = v_at, (SELECT created_at FROM orders WHERE id = v_o1)::text);
  PERFORM pg_temp.ck('A1 Back-dated order: its Delivered history moved with it (profit counts that day)',
    inventory_order_counted_at(v_o1, 'delivered') = v_at, inventory_order_counted_at(v_o1, 'delivered')::text);
  PERFORM pg_temp.ck('A1 Back-dated order: "Paid now" payment dated that day',
    (SELECT paid_at FROM order_payments WHERE order_id = v_o1 LIMIT 1) = v_at);
  v_p := money_profit_parts(v_day, v_day);
  PERFORM pg_temp.ck('A1 Back-dated order: shows in that day''s profit (1 more order, ৳1,200 more sales)',
    (v_p ->> 'orders')::int = (v_p0 ->> 'orders')::int + 1 AND (v_p ->> 'sales')::numeric = (v_p0 ->> 'sales')::numeric + 1200,
    format('%s → %s orders', v_p0 ->> 'orders', v_p ->> 'orders'));
  PERFORM pg_temp.ck('A1 Back-dated order: stock taken from lots as usual (earliest expiry first)',
    (SELECT qty_remaining FROM lot_items WHERE id = v_l1) = 2 AND (SELECT stock_quantity FROM products WHERE id = v_p2) = 7,
    (SELECT qty_remaining FROM lot_items WHERE id = v_l1)::text);
  PERFORM pg_temp.ck('A1 Back-dated order: Activity log says "order date set to"',
    EXISTS (SELECT 1 FROM activity_log WHERE action = 'order.date_set' AND entity_id = v_o1::text
            AND summary LIKE '%order date set to ' || to_char(v_day, 'FMDD Mon YYYY')));
  PERFORM pg_temp.ck('A1 Back-dated order: not booked on Steadfast', (SELECT steadfast_consignment_id FROM orders WHERE id = v_o1) IS NULL);
  PERFORM pg_temp.ck('A1 Back-dated order: Money balance check unchanged', pg_temp.diff() = d0, format('%s → %s', d0, pg_temp.diff()));

  -- A2 today = exactly as before
  SELECT c.order_id INTO v_o2
  FROM admin_create_order_v3('phone', v_items, 'E2E F729 B', '01700000001', 'Dhaka', 'Dhaka', 'Gulshan', 'Test road',
                             'inside_dhaka', 70, 0, NULL, NULL, NULL, false, NULL, false, 0, NULL, NULL, 'cod', NULL,
                             v_today) c;
  PERFORM pg_temp.ck('A2 Today: saved now, no date line',
    money_dhaka_date((SELECT created_at FROM orders WHERE id = v_o2)) = v_today
    AND NOT EXISTS (SELECT 1 FROM activity_log WHERE action = 'order.date_set' AND entity_id = v_o2::text));

  -- A3 future refused
  v_n0 := (SELECT count(*) FROM orders);
  BEGIN
    PERFORM admin_create_order_v3('phone', v_items, 'E2E F729 C', '01700000002', 'Dhaka', 'Dhaka', 'Gulshan', 'Test road',
                                  'inside_dhaka', 70, 0, NULL, NULL, NULL, false, NULL, false, 0, NULL, NULL, 'cod', NULL, v_today + 1);
    v_err := 'saved';
  EXCEPTION WHEN others THEN v_err := SQLERRM;
  END;
  PERFORM pg_temp.ck('A3 Future date refused, nothing saved', v_err = 'The date can''t be in the future.' AND (SELECT count(*) FROM orders) = v_n0, v_err);

  -- A4 before the Money start date refused
  IF v_start IS NOT NULL THEN
    BEGIN
      PERFORM admin_set_order_date(v_o2, v_start - 1);
      v_err := 'saved';
    EXCEPTION WHEN others THEN v_err := SQLERRM;
    END;
    PERFORM pg_temp.ck('A4 Before the Money start date refused', v_err LIKE 'The date can''t be before your Money start date%', v_err);
  END IF;

  -- A5 a customer can't back-date
  PERFORM set_config('request.jwt.claims', c_cust, true);
  BEGIN
    PERFORM admin_set_order_date(v_o2, v_day);
    v_err := 'saved';
  EXCEPTION WHEN others THEN v_err := SQLERRM;
  END;
  PERFORM set_config('request.jwt.claims', c_admin, true);
  PERFORM pg_temp.ck('A5 Not the Super Admin: refused', v_err = 'Only the Super Admin can set the order date.', v_err);

  -- A6 Edit order → order date
  v_j := admin_set_order_date(v_o2, v_day);
  PERFORM pg_temp.ck('A6 Edit order: date set, shows in that month',
    (SELECT created_at FROM orders WHERE id = v_o2) = v_at
    AND EXISTS (SELECT 1 FROM activity_log WHERE action = 'order.date_set' AND entity_id = v_o2::text));
  BEGIN
    PERFORM admin_set_order_date(v_o2, v_today + 1);
    v_err := 'saved';
  EXCEPTION WHEN others THEN v_err := SQLERRM;
  END;
  PERFORM pg_temp.ck('A6 Edit order: future refused', v_err = 'The date can''t be in the future.', v_err);

  -- A7 locked month refused (new order and edit)
  IF v_can_lock THEN
    INSERT INTO money_month_locks (month, locked) VALUES (v_lockm, true)
    ON CONFLICT (month) DO UPDATE SET locked = true;
    v_n0 := (SELECT count(*) FROM orders);
    BEGIN
      PERFORM admin_create_order_v3('phone', v_items, 'E2E F729 D', '01700000003', 'Dhaka', 'Dhaka', 'Gulshan', 'Test road',
                                    'inside_dhaka', 70, 0, NULL, NULL, NULL, false, NULL, false, 0, NULL, NULL, 'cod', NULL, v_day);
      v_err := 'saved';
    EXCEPTION WHEN others THEN v_err := SQLERRM;
    END;
    PERFORM pg_temp.ck('A7 Locked month: new order refused with the month-lock message',
      v_err LIKE to_char(v_day, 'FMMonth YYYY') || ' is locked:%' AND (SELECT count(*) FROM orders) = v_n0, v_err);
    BEGIN
      PERFORM admin_set_order_date(v_o2, v_today);
      v_err := 'saved';
    EXCEPTION WHEN others THEN v_err := SQLERRM;
    END;
    PERFORM pg_temp.ck('A7 Locked month: an order in it can''t be moved out', v_err LIKE '% is locked:%', v_err);
    BEGIN
      PERFORM owner_use_save(v_day, jsonb_build_array(jsonb_build_object('product_id', v_p2, 'quantity', 1)), NULL);
      v_err := 'saved';
    EXCEPTION WHEN others THEN v_err := SQLERRM;
    END;
    PERFORM pg_temp.ck('A7 Locked month: Taken for myself dated in it refused', v_err LIKE '% is locked:%', v_err);
    DELETE FROM money_month_locks WHERE month = v_lockm;
  ELSE
    PERFORM pg_temp.ck('A7 Locked month (skipped: no unlocked earlier month after the start date)', true);
  END IF;

  -- =========================================== PART B — Taken for myself
  -- ---------- Inventory mode On
  d0 := pg_temp.diff();
  v_acc0 := pg_temp.acc();
  v_p0 := money_profit_parts(v_today, v_today);
  v_sales0 := inventory_sales_profit_core(v_today, v_today, true) -> 'totals';
  v_n0 := (SELECT count(*) FROM orders);
  v_cnt := (SELECT count(*) FROM order_items);
  -- Lots now: L1 has 1 (৳300), L2 has 5 (৳500): A1 and A2 each took one from L1.
  PERFORM pg_temp.ck('B0 Mode On: lots before', (SELECT qty_remaining FROM lot_items WHERE id = v_l1) = 1
    AND (SELECT qty_remaining FROM lot_items WHERE id = v_l2) = 5,
    format('%s / %s', (SELECT qty_remaining FROM lot_items WHERE id = v_l1), (SELECT qty_remaining FROM lot_items WHERE id = v_l2)));

  v_items := jsonb_build_array(jsonb_build_object('product_id', v_p2, 'variant_id', NULL, 'quantity', 3, 'sold_unit', NULL));
  v_j := owner_use_quote(v_items);
  PERFORM pg_temp.ck('B1 Mode On: the cost shown before saving (1 × ৳300 + 2 × ৳500 = ৳1,300)',
    (v_j -> 0 ->> 'cost')::numeric = 1300 AND (v_j -> 0 ->> 'enough')::boolean, v_j::text);
  v_j := owner_use_save(v_today, v_items, 'e2e f729 for my skin');
  v_entry := (v_j ->> 'entry_id')::uuid;
  PERFORM pg_temp.ck('B1 Mode On: saved at cost ৳1,300', (v_j ->> 'total_cost')::numeric = 1300, v_j::text);
  PERFORM pg_temp.ck('B1 Mode On: lots earliest expiry first, stock down',
    (SELECT qty_remaining FROM lot_items WHERE id = v_l1) = 0 AND (SELECT qty_remaining FROM lot_items WHERE id = v_l2) = 3
    AND (SELECT stock_quantity FROM products WHERE id = v_p2) = 3,
    (SELECT stock_quantity FROM products WHERE id = v_p2)::text);
  v_p := money_profit_parts(v_today, v_today);
  PERFORM pg_temp.ck('B1 Expense line "Owner use (products)" ৳1,300, counted once',
    (v_p ->> 'owner_use')::numeric = (v_p0 ->> 'owner_use')::numeric + 1300
    AND (v_p ->> 'write_offs')::numeric = (v_p0 ->> 'write_offs')::numeric + 1300
    AND (v_p ->> 'net_profit')::numeric = (v_p0 ->> 'net_profit')::numeric - 1300
    AND (v_p ->> 'expenses')::numeric = (v_p0 ->> 'expenses')::numeric, v_p::text);
  PERFORM pg_temp.ck('B1 Not a sale, not an order',
    (inventory_sales_profit_core(v_today, v_today, true) -> 'totals') = v_sales0
    AND (SELECT count(*) FROM orders) = v_n0 AND (SELECT count(*) FROM order_items) = v_cnt);
  PERFORM pg_temp.ck('B1 Cash / bKash / Bank unchanged', pg_temp.acc() = v_acc0, format('%s → %s', v_acc0, pg_temp.acc()));
  PERFORM pg_temp.ck('B1 Money balance check unchanged', pg_temp.diff() = d0, format('%s → %s', d0, pg_temp.diff()));
  v_j := owner_use_entries(NULL, NULL);
  PERFORM pg_temp.ck('B1 Past entries: the entry with its line, note and Undo',
    EXISTS (SELECT 1 FROM jsonb_array_elements(v_j) e WHERE (e ->> 'entry_id')::uuid = v_entry
            AND (e ->> 'can_undo')::boolean AND e ->> 'note' = 'e2e f729 for my skin'
            AND (e -> 'lines' -> 0 ->> 'units')::int = 3));
  PERFORM pg_temp.ck('B1 Activity log', EXISTS (SELECT 1 FROM activity_log WHERE action = 'money.owner_use' AND entity_id = v_entry::text));

  BEGIN
    PERFORM owner_use_save(v_today, jsonb_build_array(jsonb_build_object('product_id', v_p2, 'quantity', 9)), NULL);
    v_err := 'saved';
  EXCEPTION WHEN others THEN v_err := SQLERRM;
  END;
  PERFORM pg_temp.ck('B2 More than in stock refused', v_err LIKE 'Only 3 pcs of "E2E F729 Serum%" are in stock.', v_err);

  v_j := owner_use_undo(v_entry);
  PERFORM pg_temp.ck('B3 Undo: units back to the same lots, expense gone',
    (SELECT qty_remaining FROM lot_items WHERE id = v_l1) = 1 AND (SELECT qty_remaining FROM lot_items WHERE id = v_l2) = 5
    AND (SELECT stock_quantity FROM products WHERE id = v_p2) = 6
    AND NOT EXISTS (SELECT 1 FROM stock_write_offs WHERE owner_entry_id = v_entry)
    AND (money_profit_parts(v_today, v_today) ->> 'net_profit')::numeric = (v_p0 ->> 'net_profit')::numeric);
  PERFORM pg_temp.ck('B3 Undo: balance check and accounts unchanged', pg_temp.diff() = d0 AND pg_temp.acc() = v_acc0);

  -- Back-dated entry (Super Admin): its expense is on that day.
  v_p0 := money_profit_parts(v_day, v_day);
  v_j := owner_use_save(v_day, jsonb_build_array(jsonb_build_object('product_id', v_p2, 'quantity', 1)), NULL);
  v_entry := (v_j ->> 'entry_id')::uuid;
  PERFORM pg_temp.ck('B4 Back-dated entry: expense on the chosen day',
    (money_profit_parts(v_day, v_day) ->> 'owner_use')::numeric = (v_p0 ->> 'owner_use')::numeric + 300
    AND (SELECT write_date FROM stock_write_offs WHERE owner_entry_id = v_entry LIMIT 1) = v_day);
  PERFORM pg_temp.ck('B4 Back-dated entry: balance check unchanged', pg_temp.diff() = d0, format('%s → %s', d0, pg_temp.diff()));
  UPDATE stock_write_offs SET created_at = now() - interval '8 days' WHERE owner_entry_id = v_entry;
  BEGIN
    PERFORM owner_use_undo(v_entry);
    v_err := 'undone';
  EXCEPTION WHEN others THEN v_err := SQLERRM;
  END;
  PERFORM pg_temp.ck('B5 Undo older than 7 days refused', v_err = 'Only entries from the last 7 days can be undone.', v_err);

  -- ---------- Permissions (the test customer made a moderator inside this
  -- transaction only)
  UPDATE profiles SET role = 'moderator', status = 'approved' WHERE id = v_cust;
  INSERT INTO staff_members (id, username, full_name, permissions, is_disabled)
  VALUES (v_cust, 'e2e.f729.staff.' || v_tag, 'E2E F729 staff', ARRAY['view_orders', 'create_orders', 'view_profit_costs'], false)
  ON CONFLICT (id) DO UPDATE SET permissions = EXCLUDED.permissions, role_id = NULL, is_disabled = false;
  PERFORM set_config('request.jwt.claims', c_cust, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  BEGIN PERFORM owner_use_save(v_today, jsonb_build_array(jsonb_build_object('product_id', v_p2, 'quantity', 1)), NULL); v_err := 'saved';
  EXCEPTION WHEN others THEN v_err := SQLERRM; END;
  BEGIN PERFORM owner_use_entries(NULL, NULL); v_j := '{"r":"read"}'; EXCEPTION WHEN others THEN v_j := jsonb_build_object('r', SQLERRM); END;
  SELECT count(*) INTO v_n1 FROM stock_write_offs WHERE owner_entry_id = v_entry;
  v_p := money_profit_parts(v_day, v_day);
  EXECUTE 'RESET ROLE';
  PERFORM pg_temp.ck('B6 Team member without the permission: save refused', v_err = 'Not authorized.', v_err);
  PERFORM pg_temp.ck('B6 Team member without the permission: past entries refused', v_j ->> 'r' = 'Not authorized.', v_j::text);
  PERFORM pg_temp.ck('B6 Team member without the permission: no own-use rows readable', v_n1 = 0, v_n1::text);
  PERFORM pg_temp.ck('B6 Team member without the permission: no "Owner use" line (stays inside write-offs)',
    (v_p ->> 'owner_use')::numeric = 0 AND (v_p ->> 'write_offs')::numeric >= 300, v_p::text);
  PERFORM set_config('request.jwt.claims', c_admin, true);
  UPDATE staff_members SET permissions = ARRAY['view_orders', 'create_orders', 'owner_use'] WHERE id = v_cust;
  PERFORM set_config('request.jwt.claims', c_cust, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  BEGIN PERFORM owner_use_save(v_day, jsonb_build_array(jsonb_build_object('product_id', v_p2, 'quantity', 1)), NULL); v_err := 'saved';
  EXCEPTION WHEN others THEN v_err := SQLERRM; END;
  v_j := owner_use_save(v_today, jsonb_build_array(jsonb_build_object('product_id', v_p2, 'quantity', 1)), 'staff');
  EXECUTE 'RESET ROLE';
  PERFORM pg_temp.ck('B7 With "Taken for myself": saves for today', (v_j ->> 'total_cost')::numeric > 0, v_j::text);
  PERFORM pg_temp.ck('B7 With "Taken for myself": another date is for the Super Admin only',
    v_err = 'Only the Super Admin can pick another date.', v_err);
  PERFORM set_config('request.jwt.claims', c_admin, true);
  PERFORM owner_use_undo((v_j ->> 'entry_id')::uuid);
  DELETE FROM staff_members WHERE id = v_cust;
  UPDATE profiles SET role = 'customer' WHERE id = v_cust;
  PERFORM set_config('request.jwt.claims', c_cust, true);
  BEGIN PERFORM owner_use_quote(jsonb_build_array(jsonb_build_object('product_id', v_p2, 'quantity', 1))); v_err := 'read';
  EXCEPTION WHEN others THEN v_err := SQLERRM; END;
  PERFORM set_config('request.jwt.claims', c_admin, true);
  PERFORM pg_temp.ck('B8 A customer: refused', v_err = 'Not authorized.', v_err);

  -- ---------- Inventory mode Off
  PERFORM set_config('inventory.test_mode', '', true);
  v_p0 := money_profit_parts(v_today, v_today);
  v_acc0 := pg_temp.acc();
  v_j := owner_use_quote(jsonb_build_array(jsonb_build_object('product_id', v_p1, 'quantity', 2)));
  PERFORM pg_temp.ck('B9 Mode Off: cost from the buying price (2 × ৳400)', (v_j -> 0 ->> 'cost')::numeric = 800, v_j::text);
  v_j := owner_use_save(v_today, jsonb_build_array(jsonb_build_object('product_id', v_p1, 'quantity', 2)), NULL);
  v_entry := (v_j ->> 'entry_id')::uuid;
  v_p := money_profit_parts(v_today, v_today);
  PERFORM pg_temp.ck('B9 Mode Off: shop stock 10 → 8, expense ৳800 at cost, accounts unchanged',
    (SELECT stock_quantity FROM products WHERE id = v_p1) = 8
    AND (v_p ->> 'owner_use')::numeric = (v_p0 ->> 'owner_use')::numeric + 800
    AND pg_temp.acc() = v_acc0, (SELECT stock_quantity FROM products WHERE id = v_p1)::text);
  BEGIN
    PERFORM owner_use_save(v_today, jsonb_build_array(jsonb_build_object('product_id', v_p1, 'quantity', 20)), NULL);
    v_err := 'saved';
  EXCEPTION WHEN others THEN v_err := SQLERRM;
  END;
  PERFORM pg_temp.ck('B9 Mode Off: more than in stock refused', v_err LIKE 'Only 8 of "E2E F729 Cream%" left in stock.', v_err);
  PERFORM owner_use_undo(v_entry);
  PERFORM pg_temp.ck('B10 Mode Off: Undo puts the 2 back', (SELECT stock_quantity FROM products WHERE id = v_p1) = 10
    AND (money_profit_parts(v_today, v_today) ->> 'owner_use')::numeric = (v_p0 ->> 'owner_use')::numeric);
END
$test$;
SELECT 'TEST_RESULT' AS tag, json_agg(json_build_object('name', name, 'ok', ok, 'detail', detail) ORDER BY n)::text AS results FROM t_res;
ROLLBACK;
