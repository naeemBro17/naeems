-- Fix 94 (the due reminder's link opens a page with ALL the customer's
-- unpaid orders), tested on the database (run by e2e/fix-94.spec.ts
-- through the Supabase command line).
--
-- SAFE ON THE LIVE DATABASE: everything runs inside ONE transaction that
-- always ends with ROLLBACK. Only made-up rows are added (products "F94 …",
-- two made-up customers' orders, one old Kaarbar order, one previous
-- balance); Inventory mode is set Off inside the transaction only. The spec
-- puts migration-088 in front of this file (same transaction, without its
-- BEGIN / COMMIT), so it works before and after Naeem runs it.
--
-- Result: the row (tag TEST_RESULT, results = JSON list of
-- { name, ok, detail }) of the SELECT before the ROLLBACK.
CREATE TEMP TABLE t_res (n serial, name text, ok boolean, detail text) ON COMMIT DROP;
GRANT ALL ON t_res TO authenticated, anon;
GRANT ALL ON SEQUENCE t_res_n_seq TO authenticated, anon;

DO $test$
DECLARE
  v_admin   uuid;
  c_admin   text;
  v_tag     text := to_char(clock_timestamp(), 'HH24MISSMS');
  v_phone_a text := '0179994' || lpad((floor(random() * 10000))::int::text, 4, '0');
  v_phone_b text := '0179995' || lpad((floor(random() * 10000))::int::text, 4, '0');
  v_p       uuid;
  v_o1      uuid;  -- A: ৳1,070, unpaid
  v_o2      uuid;  -- A: ৳570, ৳200 paid
  v_o3      uuid;  -- A: ৳1,070, fully paid
  v_ob      uuid;  -- B: ৳570, unpaid
  v_ok      uuid;  -- A: old Kaarbar order, ৳300 due
  v_key_a   text;
  v_key_b   text;
  v_tok_a   text;
  v_tok_b   text;
  v_tok_a2  text;
  v_bal     jsonb;
  v_numbers text[];
  v_no1     text;
  v_no2     text;
  v_no3     text;
  v_nob     text;
  v_err     text;
  v_admin_total numeric;
BEGIN
  SELECT id INTO v_admin FROM auth.users WHERE lower(email) = lower('{{ADMIN_EMAIL}}');
  IF v_admin IS NULL THEN
    RAISE EXCEPTION 'TEST_SETUP:the test admin account was not found';
  END IF;
  c_admin := json_build_object('sub', v_admin, 'role', 'authenticated', 'aal', 'aal2')::text;

  EXECUTE $f$CREATE FUNCTION pg_temp.ck(p_name text, p_ok boolean, p_detail text DEFAULT '') RETURNS void
    LANGUAGE sql AS 'INSERT INTO t_res (name, ok, detail) VALUES (p_name, COALESCE(p_ok, false), COALESCE(p_detail, ''''))'$f$;

  PERFORM set_config('request.jwt.claims', c_admin, true);

  -- ------------------------------------------------------------ setup (rolled back)
  PERFORM set_config('inventory.mode_change', 'on', true);
  UPDATE app_settings SET value = 'false' WHERE key = 'inventory_mode';
  PERFORM set_config('inventory.mode_change', '', true);
  PERFORM set_config('inventory.test_mode', '', true);

  INSERT INTO products (sku, slug, name, retail_price, offer_price, stock_status, stock_quantity, is_active) VALUES
    ('F94-1-' || v_tag, 'f94-1-' || v_tag, 'F94 One ' || v_tag, 1000, NULL, 'in_stock', 50, true) RETURNING id INTO v_p;

  SELECT order_id INTO v_o1 FROM admin_create_order_v2(
    p_source => 'facebook',
    p_items => jsonb_build_array(jsonb_build_object('product_id', v_p, 'quantity', 1, 'sold_price', 1000)),
    p_full_name => 'F94 Rahima ' || v_tag, p_phone => v_phone_a, p_division => 'Dhaka', p_district => 'Dhaka',
    p_thana => 'Gulshan', p_address_line => 'F94 road', p_delivery_zone => 'inside_dhaka', p_delivery_fee => 70);
  SELECT order_id INTO v_o2 FROM admin_create_order_v2(
    p_source => 'facebook',
    p_items => jsonb_build_array(jsonb_build_object('product_id', v_p, 'quantity', 1, 'sold_price', 500)),
    p_full_name => 'F94 Rahima ' || v_tag, p_phone => v_phone_a, p_division => 'Dhaka', p_district => 'Dhaka',
    p_thana => 'Gulshan', p_address_line => 'F94 road', p_delivery_zone => 'inside_dhaka', p_delivery_fee => 70);
  SELECT order_id INTO v_o3 FROM admin_create_order_v2(
    p_source => 'facebook',
    p_items => jsonb_build_array(jsonb_build_object('product_id', v_p, 'quantity', 1, 'sold_price', 1000)),
    p_full_name => 'F94 Rahima ' || v_tag, p_phone => v_phone_a, p_division => 'Dhaka', p_district => 'Dhaka',
    p_thana => 'Gulshan', p_address_line => 'F94 road', p_delivery_zone => 'inside_dhaka', p_delivery_fee => 70);
  SELECT order_id INTO v_ob FROM admin_create_order_v2(
    p_source => 'facebook',
    p_items => jsonb_build_array(jsonb_build_object('product_id', v_p, 'quantity', 1, 'sold_price', 500)),
    p_full_name => 'F94 Other ' || v_tag, p_phone => v_phone_b, p_division => 'Dhaka', p_district => 'Dhaka',
    p_thana => 'Gulshan', p_address_line => 'F94 road', p_delivery_zone => 'inside_dhaka', p_delivery_fee => 70);
  -- Older dates so "newest first" is checked: o1 oldest, o2 newer.
  UPDATE orders SET created_at = now() - interval '3 days' WHERE id = v_o1;
  UPDATE orders SET created_at = now() - interval '1 day' WHERE id = v_o2;
  UPDATE orders SET created_at = now() - interval '2 days' WHERE id = v_o3;

  INSERT INTO order_payments (order_id, amount, method, source) VALUES (v_o2, 200, 'bkash', 'manual');
  INSERT INTO order_payments (order_id, amount, method, source) VALUES (v_o3, 1070, 'bkash', 'manual');

  -- An old Kaarbar order of A's with ৳300 still due, and a previous balance of ৳150.
  PERFORM set_config('app.kaarbar_convert', 'on', true);
  INSERT INTO orders (order_number, customer_name, customer_phone, division, district, thana, address_line,
                      delivery_zone, delivery_fee, subtotal, total, payment_method, source, status, created_at)
  VALUES ('SS9' || right(v_tag, 5), 'F94 Rahima ' || v_tag, v_phone_a, 'Dhaka', 'Dhaka', 'Gulshan', 'F94 road',
          'hand_delivered', 0, 300, 300, 'cash', 'kaarbar', 'delivered', now() - interval '400 days')
  RETURNING id INTO v_ok;
  PERFORM set_config('app.kaarbar_convert', '', true);
  INSERT INTO customer_opening_dues (phone_key, full_name, phone, amount, choice)
  VALUES (bd_phone_key(v_phone_a), 'F94 Rahima ' || v_tag, v_phone_a, 150, 'added');

  SELECT order_number INTO v_no1 FROM orders WHERE id = v_o1;
  SELECT order_number INTO v_no2 FROM orders WHERE id = v_o2;
  SELECT order_number INTO v_no3 FROM orders WHERE id = v_o3;
  SELECT order_number INTO v_nob FROM orders WHERE id = v_ob;
  SELECT customer_key INTO v_key_a FROM order_customer_keys() WHERE order_id = v_o1;
  SELECT customer_key INTO v_key_b FROM order_customer_keys() WHERE order_id = v_ob;
  PERFORM pg_temp.ck('0 Setup: two different customers', v_key_a IS NOT NULL AND v_key_b IS NOT NULL AND v_key_a <> v_key_b,
    format('%s / %s', v_key_a, v_key_b));

  -- ------------------------------------------------------------ the links
  v_tok_a := money_due_link(v_key_a);
  v_tok_a2 := money_due_link(v_key_a);
  v_tok_b := money_due_link(v_key_b);
  SELECT d.order_due + d.previous_left INTO v_admin_total FROM money_customer_dues() d WHERE d.customer_key = v_key_a;
  PERFORM pg_temp.ck('1 The link is long and random (64 characters)', length(v_tok_a) = 64, coalesce(length(v_tok_a), 0)::text);
  PERFORM pg_temp.ck('1 The same customer gets the same link again', v_tok_a = v_tok_a2, '');
  PERFORM pg_temp.ck('1 Another customer gets a different link', v_tok_a <> v_tok_b, '');

  -- ------------------------------------------------------------ the page (as a visitor with no login)
  PERFORM set_config('request.jwt.claims', json_build_object('role', 'anon')::text, true);
  SET LOCAL ROLE anon;
  v_bal := customer_balance(v_tok_a);
  RESET ROLE;

  SELECT array_agg(x->>'order_number' ORDER BY ord) INTO v_numbers
  FROM jsonb_array_elements(v_bal->'orders') WITH ORDINALITY AS t(x, ord);
  PERFORM pg_temp.ck('2 Every unpaid order is listed, newest first (not only the last)',
    v_numbers = ARRAY[v_no2, v_no1], array_to_string(v_numbers, ', '));
  PERFORM pg_temp.ck('2 A fully paid order is not listed', NOT (v_no3 = ANY (coalesce(v_numbers, '{}'))), array_to_string(v_numbers, ', '));
  PERFORM pg_temp.ck('2 Another customer''s order is not listed', NOT (v_nob = ANY (coalesce(v_numbers, '{}'))), array_to_string(v_numbers, ', '));
  PERFORM pg_temp.ck('2 The old Kaarbar order is never listed',
    NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_bal->'orders') x WHERE x->>'order_number' LIKE 'SS%'), v_bal::text);
  PERFORM pg_temp.ck('2 Each row: total, paid, due (৳570, ৳200, ৳370)',
    EXISTS (SELECT 1 FROM jsonb_array_elements(v_bal->'orders') x
            WHERE x->>'order_number' = v_no2 AND (x->>'total')::numeric = 570 AND (x->>'paid')::numeric = 200 AND (x->>'due')::numeric = 370),
    v_bal::text);
  PERFORM pg_temp.ck('2 Old Kaarbar due + previous balance are ONE earlier balance (300 + 150 = ৳450)',
    (v_bal->>'earlier')::numeric = 450, v_bal->>'earlier');
  PERFORM pg_temp.ck('2 Total = 1,070 + 370 + 450 = ৳1,890', (v_bal->>'total')::numeric = 1890, v_bal->>'total');
  PERFORM pg_temp.ck('2 Nothing else is sent (no phone, address, costs, notes, SKU)',
    (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(v_bal) k) = ARRAY['earlier', 'orders', 'total']
    AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_bal->'orders') x
                    WHERE (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(x) k) <> ARRAY['created_at', 'due', 'order_number', 'paid', 'total']),
    v_bal::text);
  PERFORM pg_temp.ck('2 The same total as the admin''s due',
    (v_bal->>'total')::numeric = v_admin_total, coalesce(v_admin_total::text, 'null'));

  SET LOCAL ROLE anon;
  v_bal := customer_balance(v_tok_b);
  RESET ROLE;
  PERFORM pg_temp.ck('3 The other customer''s link shows only their own order',
    jsonb_array_length(v_bal->'orders') = 1 AND v_bal->'orders'->0->>'order_number' = v_nob AND (v_bal->>'total')::numeric = 570,
    v_bal::text);

  SET LOCAL ROLE anon;
  v_bal := customer_balance(left(v_tok_a, 63) || 'x');
  RESET ROLE;
  PERFORM pg_temp.ck('3 A wrong or guessed link shows nothing', v_bal IS NULL, coalesce(v_bal::text, 'null'));
  SET LOCAL ROLE anon;
  v_bal := customer_balance(v_key_a);
  RESET ROLE;
  PERFORM pg_temp.ck('3 The customer''s id is not a link', v_bal IS NULL, coalesce(v_bal::text, 'null'));

  PERFORM pg_temp.ck('4 A visitor cannot read the links table',
    NOT has_table_privilege('anon', 'public.customer_due_links', 'SELECT')
    AND NOT has_table_privilege('authenticated', 'public.customer_due_links', 'SELECT'), '');
  PERFORM pg_temp.ck('4 A visitor cannot make links',
    NOT has_function_privilege('anon', 'public.money_due_link(text)', 'EXECUTE'), '');

  -- A signed-in customer (not staff) cannot make a link either.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', gen_random_uuid(), 'role', 'authenticated')::text, true);
  BEGIN
    PERFORM money_due_link(v_key_a);
    v_err := 'no error';
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLERRM;
  END;
  PERFORM pg_temp.ck('4 A customer cannot make a link', v_err LIKE '%Not authorized%', v_err);
  PERFORM set_config('request.jwt.claims', c_admin, true);

  -- ------------------------------------------------------------ all paid
  INSERT INTO order_payments (order_id, amount, method, source) VALUES (v_ob, 570, 'cash', 'manual');
  SET LOCAL ROLE anon;
  v_bal := customer_balance(v_tok_b);
  RESET ROLE;
  PERFORM pg_temp.ck('5 All paid: no orders, total ৳0',
    jsonb_array_length(v_bal->'orders') = 0 AND (v_bal->>'total')::numeric = 0 AND (v_bal->>'earlier')::numeric = 0, v_bal::text);
END
$test$;
SELECT 'TEST_RESULT' AS tag, json_agg(json_build_object('name', name, 'ok', ok, 'detail', detail) ORDER BY n)::text AS results FROM t_res;
ROLLBACK;
