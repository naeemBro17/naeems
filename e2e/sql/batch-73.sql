-- Batch 73 (profit by order date, Monthly profit), tested on the database
-- (run by e2e/batch-73.spec.ts through the Supabase command line).
--
-- SAFE ON THE LIVE DATABASE: everything runs inside ONE transaction that
-- always ends with ROLLBACK. Only made-up rows are added (products
-- "E2E B73 …", their orders, a Kaarbar bill, expenses and write-offs).
-- Inventory mode is set Off inside the transaction only (undone with
-- everything else); the live shop is never touched.
--
-- The spec puts, in front of this file and in the same transaction: a
-- snapshot of money_position() taken BEFORE the migration (temp table
-- _b73_pos_before, as the admin), then migration-069 (without its
-- BEGIN / COMMIT).
--
-- Most checks compare a month's numbers before and after a made-up change
-- (the real orders of that month stay as they are).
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
  c_staff   text;
  v_tag     text := to_char(clock_timestamp(), 'HH24MISSMS');
  v_today   date := inventory_dhaka_today();
  v_start   date := money_start_date();
  v_m1      date := (date_trunc('month', inventory_dhaka_today()) - interval '1 month')::date;
  v_m1_to   date := (date_trunc('month', inventory_dhaka_today()) - interval '1 day')::date;
  v_m2      date := date_trunc('month', inventory_dhaka_today())::date;
  v_err     text;
  v_j       jsonb;
  v_m1a     jsonb;
  v_m1b     jsonb;
  v_m2a     jsonb;
  v_m2b     jsonb;
  v_pp      record;
  v_p1      uuid;   -- has a buying price (৳400)
  v_p2      uuid;   -- no buying price at all
  v_acc     uuid;
  v_cat     uuid;
  v_imp     uuid;
  v_ki1     uuid;
  v_ki2     uuid;
  v_bill    uuid;
  v_oa      uuid;   -- hand delivery, created month 1, delivered month 2
  v_ob      uuid;   -- courier, pending
  v_oc      uuid;   -- courier, cancelled later
  v_od      uuid;   -- courier, returned later
  v_oe      uuid;   -- item with no buying price
  v_est     numeric;
  v_items   jsonb;
  v_pos     jsonb;
  v_sum     numeric;
  v_sum2    numeric;
BEGIN
  SELECT id INTO v_admin FROM auth.users WHERE lower(email) = lower('{{ADMIN_EMAIL}}');
  SELECT id INTO v_cust FROM auth.users WHERE lower(email) = lower('{{CUSTOMER_EMAIL}}');
  IF v_admin IS NULL OR v_cust IS NULL THEN
    RAISE EXCEPTION 'TEST_SETUP:the test accounts were not found';
  END IF;
  c_admin := json_build_object('sub', v_admin, 'role', 'authenticated', 'aal', 'aal2')::text;
  c_cust := json_build_object('sub', v_cust, 'role', 'authenticated')::text;
  c_staff := json_build_object('sub', v_cust, 'role', 'authenticated', 'aal', 'aal2')::text;

  EXECUTE $f$CREATE FUNCTION pg_temp.ck(p_name text, p_ok boolean, p_detail text DEFAULT '') RETURNS void
    LANGUAGE sql AS 'INSERT INTO t_res (name, ok, detail) VALUES (p_name, COALESCE(p_ok, false), COALESCE(p_detail, ''''))'$f$;
  -- One expense line's amount (0 when the line is left out).
  EXECUTE $f$CREATE FUNCTION pg_temp.line(p jsonb, p_list text, p_key text) RETURNS numeric LANGUAGE sql AS
    'SELECT COALESCE((SELECT (x ->> ''amount'')::numeric FROM jsonb_array_elements(p -> p_list) x WHERE x ->> ''key'' = p_key), 0)'$f$;
  EXECUTE $f$CREATE FUNCTION pg_temp.num(p jsonb, p_key text) RETURNS numeric LANGUAGE sql AS
    'SELECT (p ->> p_key)::numeric'$f$;
  EXECUTE $f$CREATE FUNCTION pg_temp.month(p_from date) RETURNS jsonb LANGUAGE sql AS
    'SELECT profit_month(p_from, (date_trunc(''month'', p_from) + interval ''1 month - 1 day'')::date)'$f$;
  -- Created at 12:00 noon Dhaka on a day.
  EXECUTE $f$CREATE FUNCTION pg_temp.at(p_day date) RETURNS timestamptz LANGUAGE sql AS
    'SELECT (p_day + time ''12:00'') AT TIME ZONE ''Asia/Dhaka'''$f$;

  PERFORM set_config('request.jwt.claims', c_admin, true);

  -- ---------------- 12. The Money check is the same as before the migration
  v_pos := money_position();
  PERFORM pg_temp.ck('12 Money check (money_position): exactly the same as before the Batch 73 SQL',
    v_pos = (SELECT pos FROM _b73_pos_before),
    format('difference %s → %s, balanced %s', (SELECT pos ->> 'difference' FROM _b73_pos_before), v_pos ->> 'difference', v_pos ->> 'balanced'));

  -- ---------------- setup (Inventory mode Off inside this transaction only)
  PERFORM set_config('inventory.mode_change', 'on', true);
  UPDATE app_settings SET value = 'false' WHERE key = 'inventory_mode';
  PERFORM set_config('inventory.mode_change', '', true);
  PERFORM set_config('inventory.test_mode', '', true);

  INSERT INTO products (sku, slug, name, retail_price, stock_status, stock_quantity, is_active)
  VALUES ('E2E-B73-P1-' || v_tag, 'e2e-b73-p1-' || v_tag, 'E2E B73 Cream ' || v_tag, 1000, 'in_stock', 50, true)
  RETURNING id INTO v_p1;
  INSERT INTO product_buying_prices (product_id, unit_cost_bdt) VALUES (v_p1, 400);
  INSERT INTO products (sku, slug, name, retail_price, stock_status, stock_quantity, is_active)
  VALUES ('E2E-B73-P2-' || v_tag, 'e2e-b73-p2-' || v_tag, 'E2E B73 Serum ' || v_tag, 900, 'in_stock', 50, true)
  RETURNING id INTO v_p2;
  SELECT id INTO v_acc FROM money_accounts WHERE kind = 'cash' AND NOT archived ORDER BY created_at LIMIT 1;
  INSERT INTO money_categories (name) VALUES ('E2E B73 Rent ' || v_tag) RETURNING id INTO v_cat;
  v_items := jsonb_build_array(jsonb_build_object('product_id', v_p1, 'variant_id', NULL, 'quantity', 1,
                               'sold_price', 1000, 'sold_unit', NULL, 'reason', NULL, 'reason_note', NULL));

  v_m1a := pg_temp.month(v_m1);
  v_m2a := pg_temp.month(v_m2);

  -- ---------------- 1 + 7. Created in month 1, delivered in month 2; manual order
  SELECT c.order_id INTO v_oa
  FROM admin_create_order_v3('shop', v_items, 'E2E B73 A', '01700000731', 'Dhaka', 'Dhaka', 'Gulshan', 'Test road',
                             'hand_delivered', 0, 0, NULL, NULL, NULL, false, NULL, false, 0, NULL, NULL, 'cod', NULL, NULL) c;
  UPDATE orders SET created_at = pg_temp.at(v_m1_to) WHERE id = v_oa;
  PERFORM admin_set_order_status(v_oa, 'delivered');
  v_m1b := pg_temp.month(v_m1);
  v_m2b := pg_temp.month(v_m2);
  PERFORM pg_temp.ck('1 Created on the last day of last month, delivered this month: counts last month',
    pg_temp.num(v_m1b, 'sales') = pg_temp.num(v_m1a, 'sales') + 1000
    AND pg_temp.line(v_m1b, 'expense_lines', 'product_cost') = pg_temp.line(v_m1a, 'expense_lines', 'product_cost') + 400
    AND pg_temp.num(v_m1b, 'orders') = pg_temp.num(v_m1a, 'orders') + 1,
    format('sales %s → %s', v_m1a ->> 'sales', v_m1b ->> 'sales'));
  PERFORM pg_temp.ck('1 ... and nothing in this month (the delivery month)',
    pg_temp.num(v_m2b, 'sales') = pg_temp.num(v_m2a, 'sales') AND pg_temp.num(v_m2b, 'profit') = pg_temp.num(v_m2a, 'profit'),
    format('this month %s → %s', v_m2a ->> 'profit', v_m2b ->> 'profit'));
  v_j := order_profit(v_oa);
  PERFORM pg_temp.ck('1 Order Profit card: counted_month is last month, delivered_at is set',
    v_j ->> 'counted_month' = to_char(v_m1, 'YYYY-MM') AND v_j ->> 'delivered_at' IS NOT NULL, v_j ->> 'counted_month');
  SELECT * INTO v_pp FROM profit_order_parts_for(ARRAY[v_oa]);
  PERFORM pg_temp.ck('7 Manual (hand) order: courier ৳0, final', v_pp.courier = 0 AND v_pp.courier_final,
    format('courier %s final %s', v_pp.courier, v_pp.courier_final));
  v_m1a := v_m1b;
  v_m2a := v_m2b;

  -- ---------------- 2 + 5. Pending courier order: estimated courier, then Steadfast's real charge
  SELECT c.order_id INTO v_ob
  FROM admin_create_order_v3('phone', v_items, 'E2E B73 B', '01700000732', 'Dhaka', 'Dhaka', 'Gulshan', 'Test road',
                             'inside_dhaka', 70, 0, NULL, NULL, NULL, false, NULL, false, 0, NULL, NULL, 'cod', NULL, NULL) c;
  UPDATE orders SET created_at = pg_temp.at(v_m1 + 19), steadfast_consignment_id = 'E2E-B73-' || v_tag WHERE id = v_ob;
  SELECT * INTO v_pp FROM profit_order_parts_for(ARRAY[v_ob]);
  v_est := v_pp.courier;
  v_m1b := pg_temp.month(v_m1);
  PERFORM pg_temp.ck('2 Pending order: a sale in its month (৳1,000 + ৳70 delivery)',
    pg_temp.num(v_m1b, 'sales') = pg_temp.num(v_m1a, 'sales') + 1070, format('%s → %s', v_m1a ->> 'sales', v_m1b ->> 'sales'));
  PERFORM pg_temp.ck('2 Pending order: estimated courier charge, month Estimated, 1 more waiting for Steadfast',
    v_est > 0 AND NOT v_pp.courier_final AND (v_m1b ->> 'estimated')::boolean
    AND pg_temp.line(v_m1b, 'expense_lines', 'courier') = pg_temp.line(v_m1a, 'expense_lines', 'courier') + v_est
    AND pg_temp.num(v_m1b, 'waiting_courier') = pg_temp.num(v_m1a, 'waiting_courier') + 1,
    format('estimate %s, waiting %s → %s', v_est, v_m1a ->> 'waiting_courier', v_m1b ->> 'waiting_courier'));
  v_j := order_profit(v_ob);
  PERFORM pg_temp.ck('2 Order Profit card: a pending order shows its estimated profit',
    (v_j ->> 'sale')::numeric = 1000 AND (v_j ->> 'courier')::numeric = v_est AND (v_j ->> 'courier_final')::boolean = false
    AND (v_j ->> 'courier_estimate')::boolean AND (v_j ->> 'profit')::numeric = 1000 - 400 + 70 - v_est, v_j::text);
  -- Kept Shipped: a Delivered parcel with a real charge would join the
  -- zone's "last 10 parcels" average and move other orders' estimates.
  PERFORM admin_set_order_status(v_ob, 'shipped');
  INSERT INTO order_courier_costs (order_id, courier, cod_collected, delivery_charge, cod_fee, other_deduction, total_kept,
                                   net_received, paid_at, bill_paid_separately)
  VALUES (v_ob, 'steadfast', 1070, 90, 11, 0, 101, 969, now(), 0);
  v_m2b := pg_temp.month(v_m1);
  PERFORM pg_temp.ck('5 Steadfast''s real charge (৳101) replaces the estimate in the order''s own month, waiting goes down',
    pg_temp.line(v_m2b, 'expense_lines', 'courier') = pg_temp.line(v_m1a, 'expense_lines', 'courier') + 101
    AND pg_temp.num(v_m2b, 'waiting_courier') = pg_temp.num(v_m1a, 'waiting_courier'),
    format('courier %s → %s', pg_temp.line(v_m1a, 'expense_lines', 'courier'), pg_temp.line(v_m2b, 'expense_lines', 'courier')));
  PERFORM pg_temp.ck('5 ... and this month is unchanged', pg_temp.num(pg_temp.month(v_m2), 'profit') = pg_temp.num(v_m2a, 'profit'));
  v_m1a := v_m2b;

  -- ---------------- 6. A payment later lowers the due, not the profit
  PERFORM admin_add_order_payment(v_ob, 500, 'cash');
  v_m1b := pg_temp.month(v_m1);
  PERFORM pg_temp.ck('6 Payment of ৳500: due down by ৳500, profit the same',
    pg_temp.num(v_m1b, 'due') = pg_temp.num(v_m1a, 'due') - 500 AND pg_temp.num(v_m1b, 'profit') = pg_temp.num(v_m1a, 'profit'),
    format('due %s → %s, profit %s → %s', v_m1a ->> 'due', v_m1b ->> 'due', v_m1a ->> 'profit', v_m1b ->> 'profit'));
  v_m1a := v_m1b;

  -- ---------------- 3. Created last month, cancelled this month; Steadfast kept ৳50
  SELECT c.order_id INTO v_oc
  FROM admin_create_order_v3('phone', v_items, 'E2E B73 C', '01700000733', 'Dhaka', 'Dhaka', 'Gulshan', 'Test road',
                             'inside_dhaka', 70, 0, NULL, NULL, NULL, false, NULL, false, 0, NULL, NULL, 'cod', NULL, NULL) c;
  UPDATE orders SET created_at = pg_temp.at(v_m1 + 14) WHERE id = v_oc;
  v_m1b := pg_temp.month(v_m1);
  PERFORM admin_set_order_status(v_oc, 'cancelled');
  INSERT INTO order_courier_costs (order_id, courier, cod_collected, delivery_charge, cod_fee, other_deduction, total_kept,
                                   net_received, paid_at, bill_paid_separately)
  VALUES (v_oc, 'steadfast', 0, 50, 0, 0, 50, -50, now(), 0);
  v_m2b := pg_temp.month(v_m1);
  PERFORM pg_temp.ck('3 Cancelled later: its month''s sales go back down, Steadfast''s ৳50 stays in that month''s courier',
    pg_temp.num(v_m2b, 'sales') = pg_temp.num(v_m1a, 'sales')
    AND pg_temp.num(v_m1b, 'sales') = pg_temp.num(v_m1a, 'sales') + 1070
    AND pg_temp.line(v_m2b, 'expense_lines', 'courier') = pg_temp.line(v_m1a, 'expense_lines', 'courier') + 50
    AND pg_temp.num(v_m2b, 'cancelled_returned') = pg_temp.num(v_m1a, 'cancelled_returned') + 1,
    format('sales %s → %s → %s', v_m1a ->> 'sales', v_m1b ->> 'sales', v_m2b ->> 'sales'));
  PERFORM pg_temp.ck('3 ... and this month is unchanged', pg_temp.num(pg_temp.month(v_m2), 'profit') = pg_temp.num(v_m2a, 'profit'));
  v_m1a := v_m2b;

  -- ---------------- 4. Created last month, returned this month (customer paid ৳60 delivery, Steadfast kept ৳120)
  SELECT c.order_id INTO v_od
  FROM admin_create_order_v3('phone', v_items, 'E2E B73 D', '01700000734', 'Dhaka', 'Dhaka', 'Gulshan', 'Test road',
                             'inside_dhaka', 70, 0, NULL, NULL, NULL, false, NULL, false, 0, NULL, NULL, 'cod', NULL, NULL) c;
  UPDATE orders SET created_at = pg_temp.at(v_m1 + 9), steadfast_consignment_id = 'E2E-B73-D-' || v_tag WHERE id = v_od;
  PERFORM admin_set_order_status(v_od, 'shipped');
  PERFORM admin_mark_order_returned(v_od, NULL, 60);
  INSERT INTO order_courier_costs (order_id, courier, cod_collected, delivery_charge, cod_fee, other_deduction, total_kept,
                                   net_received, paid_at, bill_paid_separately)
  VALUES (v_od, 'steadfast', 60, 120, 0, 0, 120, -60, now(), 0);
  v_m1b := pg_temp.month(v_m1);
  PERFORM pg_temp.ck('4 Returned later: no sale; ৳60 delivery paid on return and Steadfast''s ৳120 in its own month',
    pg_temp.line(v_m1b, 'sales_lines', 'products') = pg_temp.line(v_m1a, 'sales_lines', 'products')
    AND pg_temp.line(v_m1b, 'sales_lines', 'delivery') = pg_temp.line(v_m1a, 'sales_lines', 'delivery') + 60
    AND pg_temp.line(v_m1b, 'expense_lines', 'courier') = pg_temp.line(v_m1a, 'expense_lines', 'courier') + 120
    AND pg_temp.line(v_m1b, 'expense_lines', 'product_cost') = pg_temp.line(v_m1a, 'expense_lines', 'product_cost'),
    format('delivery %s → %s', pg_temp.line(v_m1a, 'sales_lines', 'delivery'), pg_temp.line(v_m1b, 'sales_lines', 'delivery')));
  PERFORM pg_temp.ck('4 ... and this month is unchanged', pg_temp.num(pg_temp.month(v_m2), 'profit') = pg_temp.num(v_m2a, 'profit'));
  v_m1a := v_m1b;

  -- ---------------- 10. A line with no buying price
  v_items := jsonb_build_array(jsonb_build_object('product_id', v_p2, 'variant_id', NULL, 'quantity', 1,
                               'sold_price', 900, 'sold_unit', NULL, 'reason', NULL, 'reason_note', NULL));
  SELECT c.order_id INTO v_oe
  FROM admin_create_order_v3('shop', v_items, 'E2E B73 E', '01700000735', 'Dhaka', 'Dhaka', 'Gulshan', 'Test road',
                             'hand_delivered', 0, 0, NULL, NULL, NULL, false, NULL, false, 0, NULL, NULL, 'cod', NULL, NULL) c;
  UPDATE orders SET created_at = pg_temp.at(v_m1 + 24) WHERE id = v_oe;
  v_m1b := pg_temp.month(v_m1);
  PERFORM pg_temp.ck('10 No buying price: 1 more product without a price, counted at cost ৳0',
    pg_temp.num(v_m1b, 'missing_price_products') = pg_temp.num(v_m1a, 'missing_price_products') + 1
    AND pg_temp.line(v_m1b, 'expense_lines', 'product_cost') = pg_temp.line(v_m1a, 'expense_lines', 'product_cost')
    AND pg_temp.num(v_m1b, 'sales') = pg_temp.num(v_m1a, 'sales') + 900,
    format('missing %s → %s', v_m1a ->> 'missing_price_products', v_m1b ->> 'missing_price_products'));
  v_j := order_profit(v_oe);
  PERFORM pg_temp.ck('10 Order Profit card: the item is listed as having no buying price',
    jsonb_array_length(v_j -> 'missing_item_ids') = 1 AND (v_j ->> 'items_missing_cost')::int = 1, v_j ->> 'missing_item_ids');
  v_m1a := v_m1b;

  -- ---------------- 8. Expense, damaged and own use in their own month
  INSERT INTO money_movements (entry_date, account_id, amount, type, category_id, note)
  VALUES (v_m1 + 4, v_acc, -500, 'expense', v_cat, 'E2E B73 rent');
  INSERT INTO stock_write_offs (write_date, product_id, units, reason, cost_bdt, label)
  VALUES (v_m1 + 5, v_p1, 1, 'damaged', 200, 'E2E B73'), (v_m1 + 6, v_p1, 1, 'own_use', 100, 'E2E B73');
  v_m1b := pg_temp.month(v_m1);
  PERFORM pg_temp.ck('8 Expense ৳500 under its category, damaged ৳200, Taken for myself ৳100, all in their month',
    pg_temp.line(v_m1b, 'expense_lines', 'cat:' || v_cat) = 500
    AND pg_temp.line(v_m1b, 'expense_lines', 'damaged') = pg_temp.line(v_m1a, 'expense_lines', 'damaged') + 200
    AND pg_temp.line(v_m1b, 'expense_lines', 'own_use') = pg_temp.line(v_m1a, 'expense_lines', 'own_use') + 100
    AND pg_temp.num(v_m1b, 'expenses') = pg_temp.num(v_m1a, 'expenses') + 800,
    format('expenses %s → %s', v_m1a ->> 'expenses', v_m1b ->> 'expenses'));
  PERFORM pg_temp.ck('8 ... and this month is unchanged', pg_temp.num(pg_temp.month(v_m2), 'expenses') = pg_temp.num(v_m2a, 'expenses'));

  -- A team member with "View profit & costs" but not "Taken for myself"
  -- (the test customer made a moderator inside this transaction only).
  UPDATE profiles SET role = 'moderator', status = 'approved' WHERE id = v_cust;
  INSERT INTO staff_members (id, username, full_name, permissions, is_disabled)
  VALUES (v_cust, 'e2e.b73.staff.' || v_tag, 'E2E B73 staff', ARRAY['view_orders', 'view_profit_costs'], false)
  ON CONFLICT (id) DO UPDATE SET permissions = EXCLUDED.permissions, role_id = NULL, is_disabled = false;
  PERFORM set_config('request.jwt.claims', c_staff, true);
  v_j := pg_temp.month(v_m1);
  PERFORM set_config('request.jwt.claims', c_admin, true);
  PERFORM pg_temp.ck('8 Without "Taken for myself": no own-use line, it stays inside Damaged / written off, same total',
    pg_temp.line(v_j, 'expense_lines', 'own_use') = 0
    AND pg_temp.line(v_j, 'expense_lines', 'damaged') = pg_temp.line(v_m1b, 'expense_lines', 'damaged') + pg_temp.line(v_m1b, 'expense_lines', 'own_use')
    AND pg_temp.num(v_j, 'profit') = pg_temp.num(v_m1b, 'profit'), v_j -> 'expense_lines' ->> 0);
  DELETE FROM staff_members WHERE id = v_cust;
  UPDATE profiles SET role = 'customer' WHERE id = v_cust;
  v_m1a := v_m1b;

  -- ---------------- 9. An old Kaarbar bill: by bill date; its delivery line is delivery income
  INSERT INTO kaarbar_imports (kind) VALUES ('sales') RETURNING id INTO v_imp;
  INSERT INTO kaarbar_items (name_key, kaarbar_name, product_id, cost_per_pack, match_how)
  VALUES ('e2e b73 cream ' || v_tag, 'E2E B73 Cream ' || v_tag, v_p1, 300, 'hand') RETURNING id INTO v_ki1;
  -- A delivery charge typed as a product: priced per "trip", a unit with no cost.
  INSERT INTO kaarbar_items (name_key, kaarbar_name, cost_per_pack, unit_costs, match_how)
  VALUES ('e2e b73 delivery charge ' || v_tag, 'Delivery Charge ' || v_tag, 1, '{}'::jsonb, 'hand') RETURNING id INTO v_ki2;
  INSERT INTO kaarbar_bills (kind, bill_no, bill_date, party_name, items_total, bill_discount, delivery, bill_total, import_id)
  VALUES ('sale', 'E2E-B73-' || v_tag, v_m1 + 11, 'E2E B73 customer', 1200, 0, 0, 1200, v_imp) RETURNING id INTO v_bill;
  INSERT INTO kaarbar_bill_lines (bill_id, line_no, item_id, kaarbar_name, quantity, unit, rate, line_total)
  VALUES (v_bill, 1, v_ki1, 'E2E B73 Cream ' || v_tag, 1, NULL, 1000, 1000),
         (v_bill, 2, v_ki2, 'Delivery Charge ' || v_tag, 1, 'trip', 200, 200);
  v_m1b := pg_temp.month(v_m1);
  PERFORM pg_temp.ck('9 Kaarbar bill: ৳1,000 products and ৳200 delivery in its bill month, cost ৳300, 1 more order',
    pg_temp.line(v_m1b, 'sales_lines', 'products') = pg_temp.line(v_m1a, 'sales_lines', 'products') + 1000
    AND pg_temp.line(v_m1b, 'sales_lines', 'delivery') = pg_temp.line(v_m1a, 'sales_lines', 'delivery') + 200
    AND pg_temp.line(v_m1b, 'expense_lines', 'product_cost') = pg_temp.line(v_m1a, 'expense_lines', 'product_cost') + 300
    AND pg_temp.num(v_m1b, 'orders') = pg_temp.num(v_m1a, 'orders') + 1,
    format('products +%s, delivery +%s', pg_temp.line(v_m1b, 'sales_lines', 'products') - pg_temp.line(v_m1a, 'sales_lines', 'products'),
           pg_temp.line(v_m1b, 'sales_lines', 'delivery') - pg_temp.line(v_m1a, 'sales_lines', 'delivery')));
  PERFORM pg_temp.ck('9 ... the delivery line is not a product with no buying price',
    pg_temp.num(v_m1b, 'missing_price_products') = pg_temp.num(v_m1a, 'missing_price_products'),
    format('%s → %s', v_m1a ->> 'missing_price_products', v_m1b ->> 'missing_price_products'));

  -- ---------------- 11. Nothing before the Money start date is cut off
  IF v_start IS NOT NULL THEN
    v_j := money_profit_parts(v_start - 3, v_start - 3);
    INSERT INTO money_movements (entry_date, account_id, amount, type, category_id, note)
    VALUES (v_start - 3, v_acc, -77, 'expense', v_cat, 'E2E B73 before start');
    PERFORM pg_temp.ck('11 An expense dated before the Money start date counts in its own day',
      pg_temp.num(money_profit_parts(v_start - 3, v_start - 3), 'expenses') = pg_temp.num(v_j, 'expenses') + 77
      AND pg_temp.line(profit_month(v_start - 3, v_start - 3), 'expense_lines', 'cat:' || v_cat) = 77,
      (money_profit_parts(v_start - 3, v_start - 3) ->> 'expenses'));
    UPDATE orders SET created_at = pg_temp.at(v_start - 3) WHERE id = v_oe;
    PERFORM pg_temp.ck('11 An order created before the Money start date counts too',
      pg_temp.num(profit_month(v_start - 3, v_start - 3), 'orders') >= 1
      AND pg_temp.num(money_profit_parts(v_start - 3, v_start - 3), 'sales') >= 900);
  ELSE
    PERFORM pg_temp.ck('11 No Money start date set: nothing to cut off', true);
  END IF;

  -- ---------------- 13. All-time due = Money's "To receive (customers)"
  v_pos := money_position();
  v_j := profit_month(NULL, NULL);
  PERFORM pg_temp.ck('13 All time due equals Money''s customer dues (orders + previous balances)',
    pg_temp.num(v_j, 'due') = pg_temp.num(v_pos, 'to_receive') + pg_temp.num(v_pos, 'previous_balances'),
    format('%s vs %s', v_j ->> 'due', pg_temp.num(v_pos, 'to_receive') + pg_temp.num(v_pos, 'previous_balances')));

  -- ---------------- 14. The sums add up, and agree with money_profit_parts
  FOR v_j IN SELECT pg_temp.month(v_m1) UNION ALL SELECT pg_temp.month(v_m2) UNION ALL SELECT profit_month(NULL, NULL) LOOP
    SELECT COALESCE(sum((x ->> 'amount')::numeric), 0) INTO v_sum FROM jsonb_array_elements(v_j -> 'sales_lines') x;
    SELECT COALESCE(sum((x ->> 'amount')::numeric), 0) INTO v_sum2 FROM jsonb_array_elements(v_j -> 'expense_lines') x;
    PERFORM pg_temp.ck('14 ' || (v_j ->> 'from') || '..' || (v_j ->> 'to') || ': lines add up, sales − expenses = profit = net profit of money_profit_parts',
      v_sum = pg_temp.num(v_j, 'sales') AND v_sum2 = pg_temp.num(v_j, 'expenses')
      AND pg_temp.num(v_j, 'sales') - pg_temp.num(v_j, 'expenses') = pg_temp.num(v_j, 'profit')
      AND pg_temp.num(v_j, 'profit') = pg_temp.num(money_profit_parts((v_j ->> 'from')::date, (v_j ->> 'to')::date), 'net_profit'),
      format('sales %s / %s, expenses %s / %s, profit %s, net %s', v_sum, v_j ->> 'sales', v_sum2, v_j ->> 'expenses', v_j ->> 'profit',
             money_profit_parts((v_j ->> 'from')::date, (v_j ->> 'to')::date) ->> 'net_profit'));
  END LOOP;
  PERFORM pg_temp.ck('14 Inventory → Sales profit agrees with Reports for last month (sales, product cost, delivery, courier)',
    pg_temp.num(inventory_sales_profit(v_m1, v_m1_to) -> 'totals', 'sales') = pg_temp.num(money_profit_parts(v_m1, v_m1_to), 'sales')
    AND pg_temp.num(inventory_sales_profit(v_m1, v_m1_to) -> 'totals', 'cost') = pg_temp.num(money_profit_parts(v_m1, v_m1_to), 'cost')
    AND pg_temp.num(inventory_sales_profit(v_m1, v_m1_to) -> 'totals', 'courier') = pg_temp.num(money_profit_parts(v_m1, v_m1_to), 'courier'));
  PERFORM pg_temp.ck('14 money_profit_parts: locked_adjustments is 0 (a change shows in the order''s own month)',
    pg_temp.num(money_profit_parts(v_m1, v_m1_to), 'locked_adjustments') = 0);

  -- ---------------- Only "View profit & costs"
  PERFORM set_config('request.jwt.claims', c_cust, true);
  BEGIN
    PERFORM profit_month(v_m1, v_m1_to);
    v_err := 'allowed';
  EXCEPTION WHEN others THEN v_err := SQLERRM;
  END;
  PERFORM set_config('request.jwt.claims', c_admin, true);
  PERFORM pg_temp.ck('A customer: Monthly profit refused', v_err = 'Not authorized.', v_err);
END
$test$;
SELECT 'TEST_RESULT' AS tag, json_agg(json_build_object('name', name, 'ok', ok, 'detail', detail) ORDER BY n)::text AS results FROM t_res;
ROLLBACK;
