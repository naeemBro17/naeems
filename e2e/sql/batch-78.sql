-- Batch 78 (Winter Fest: free delivery, button label, link preview), tested
-- on the database.
--
-- SAFE ON THE LIVE DATABASE: everything runs inside ONE transaction that
-- always ends with ROLLBACK. Only made-up rows are added (products "B78 ...",
-- campaigns "B78 ...", a made-up promo code). Every other campaign is
-- switched off inside the transaction only, so a real live campaign never
-- changes the numbers. Inventory mode is set Off inside the transaction.
--
-- Before Naeem has run migration-078 the migration is put in front of this
-- file (same transaction, without its BEGIN / COMMIT).
--
-- Result: the row (tag TEST_RESULT, results = JSON list of
-- { name, ok, detail }) of the SELECT before the ROLLBACK.
CREATE TEMP TABLE t_res (n serial, name text, ok boolean, detail text) ON COMMIT DROP;
GRANT ALL ON t_res TO authenticated, anon;
GRANT ALL ON SEQUENCE t_res_n_seq TO authenticated, anon;

DO $test$
DECLARE
  v_admin    uuid;
  v_cust     uuid;
  c_admin    text;
  c_cust     text;
  v_tag      text := to_char(clock_timestamp(), 'HH24MISSMS');
  v_in       numeric;
  v_out      numeric;
  v_p1       uuid;  -- 1000, in the campaign: own price 800
  v_p2       uuid;  -- 500, never in a campaign
  v_p3       uuid;  -- 625, never in a campaign (4 x 625 = 2500; a customer may buy 4 of each)
  v_camp     uuid;
  v_slug     text;
  v_code     text;
  v_o        uuid;
  v_row      record;
  v_j        jsonb;
  v_err      text;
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
  EXECUTE $f$CREATE FUNCTION pg_temp.place(p_items jsonb, p_zone text, p_code text) RETURNS uuid LANGUAGE sql AS
    'SELECT order_id FROM place_order(p_items, ''B78 Customer'', ''01799978001'', ''Dhaka'', ''Dhaka'', ''Gulshan'', ''B78 road'',
       p_zone, ''cod'', NULL, NULL, p_code)'$f$;

  PERFORM set_config('request.jwt.claims', c_admin, true);

  -- ------------------------------------------------------------ who may call
  PERFORM pg_temp.ck('0 Anyone may read a campaign link preview; nobody may call the helpers',
    has_function_privilege('anon', 'campaign_link_preview(text)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'campaign_free_delivery_from()', 'EXECUTE')
    AND NOT has_function_privilege('authenticated', 'campaign_free_delivery_from()', 'EXECUTE')
    AND NOT has_function_privilege('authenticated', 'campaign_max_off(uuid)', 'EXECUTE'));

  -- ------------------------------------------------------------ setup (rolled back)
  PERFORM set_config('inventory.mode_change', 'on', true);
  UPDATE app_settings SET value = 'false' WHERE key = 'inventory_mode';
  PERFORM set_config('inventory.mode_change', '', true);
  PERFORM set_config('inventory.test_mode', '', true);
  UPDATE campaigns SET is_enabled = false WHERE is_enabled;
  SELECT COALESCE((SELECT value::numeric FROM app_settings WHERE key = 'delivery_fee_inside_dhaka'), 80) INTO v_in;
  SELECT COALESCE((SELECT value::numeric FROM app_settings WHERE key = 'delivery_fee_outside_dhaka'), 130) INTO v_out;

  INSERT INTO products (sku, slug, name, retail_price, offer_price, stock_status, stock_quantity, is_active) VALUES
    ('B78-1-' || v_tag, 'b78-1-' || v_tag, 'B78 One ' || v_tag, 1000, NULL, 'in_stock', 50, true) RETURNING id INTO v_p1;
  INSERT INTO products (sku, slug, name, retail_price, offer_price, stock_status, stock_quantity, is_active) VALUES
    ('B78-2-' || v_tag, 'b78-2-' || v_tag, 'B78 Two ' || v_tag, 500, NULL, 'in_stock', 50, true) RETURNING id INTO v_p2;
  INSERT INTO products (sku, slug, name, retail_price, offer_price, stock_status, stock_quantity, is_active) VALUES
    ('B78-3-' || v_tag, 'b78-3-' || v_tag, 'B78 Three ' || v_tag, 625, NULL, 'in_stock', 50, true) RETURNING id INTO v_p3;
  v_code := 'B78' || v_tag;
  INSERT INTO promo_codes (code, discount_amount, discount_type, max_uses, times_used, active)
  VALUES (v_code, 100, 'fixed', 10, 0, true);

  -- ------------------------------------------------------------ 1. saving the two fields
  BEGIN
    PERFORM admin_save_campaign(jsonb_build_object(
      'name', 'B78 Long ' || v_tag, 'discount_mode', 'own_price', 'button_label', '123456789',
      'starts_at', now() - interval '1 hour', 'ends_at', now() + interval '2 days', 'is_enabled', false,
      'items', jsonb_build_array(jsonb_build_object('product_id', v_p1, 'campaign_price', 800, 'sort_order', 0))));
    v_err := 'saved';
  EXCEPTION WHEN others THEN v_err := SQLERRM;
  END;
  PERFORM pg_temp.ck('1 A button label over 8 letters is refused', v_err = 'The button label can be at most 8 characters.', v_err);

  v_camp := admin_save_campaign(jsonb_build_object(
    'name', 'B78 Fest ' || v_tag, 'style', 'winter', 'discount_mode', 'own_price',
    'button_label', '12.12', 'free_delivery_from', '2500',
    'starts_at', now() - interval '1 hour', 'ends_at', now() + interval '2 days', 'is_enabled', true,
    'items', jsonb_build_array(jsonb_build_object('product_id', v_p1, 'campaign_price', 800, 'sort_order', 0))));
  SELECT slug INTO v_slug FROM campaigns WHERE id = v_camp;
  v_j := (SELECT e FROM jsonb_array_elements(admin_campaigns()) e WHERE (e ->> 'id')::uuid = v_camp);
  PERFORM pg_temp.ck('1 Saved and read back: label 12.12, free from 2500',
    v_j ->> 'button_label' = '12.12' AND (v_j ->> 'free_delivery_from')::numeric = 2500, v_j::text);
  v_j := (SELECT e FROM jsonb_array_elements(live_campaigns()) e WHERE (e ->> 'id')::uuid = v_camp);
  PERFORM pg_temp.ck('1 The shop gets them too, with the biggest discount (20%)',
    v_j ->> 'button_label' = '12.12' AND (v_j ->> 'free_delivery_from')::numeric = 2500 AND (v_j ->> 'max_off')::integer = 20, v_j::text);
  PERFORM pg_temp.ck('1 Free delivery amount in force: 2500', campaign_free_delivery_from() = 2500, campaign_free_delivery_from()::text);
  v_j := campaign_link_preview(v_slug);
  PERFORM pg_temp.ck('1 Link preview: name, live, up to 20% off',
    v_j ->> 'status' = 'live' AND (v_j ->> 'max_off')::integer = 20 AND v_j ->> 'name' = 'B78 Fest ' || v_tag, v_j::text);
  PERFORM pg_temp.ck('1 Link preview of an unknown link is empty', campaign_link_preview('b78-no-such-' || v_tag) IS NULL);

  -- ------------------------------------------------------------ 2. orders
  PERFORM set_config('request.jwt.claims', c_cust, true);
  -- Below: 2 x 800 + 500 = 2100.
  v_o := pg_temp.place(jsonb_build_array(jsonb_build_object('product_id', v_p1, 'quantity', 2),
                                         jsonb_build_object('product_id', v_p2, 'quantity', 1)), 'inside_dhaka', NULL);
  SELECT * INTO v_row FROM orders WHERE id = v_o;
  PERFORM pg_temp.ck('2 Below the amount (2100): normal delivery inside Dhaka',
    v_row.subtotal = 2100 AND v_row.delivery_fee = v_in AND v_row.total = 2100 + v_in, format('%s %s %s', v_row.subtotal, v_row.delivery_fee, v_row.total));
  -- Exactly: 4 x 625 = 2500 (the whole cart counts, not only campaign items).
  v_o := pg_temp.place(jsonb_build_array(jsonb_build_object('product_id', v_p3, 'quantity', 4)), 'outside_dhaka', NULL);
  SELECT * INTO v_row FROM orders WHERE id = v_o;
  PERFORM pg_temp.ck('2 Exactly the amount (2500, no campaign items at all): delivery 0 outside Dhaka',
    v_row.subtotal = 2500 AND v_row.delivery_fee = 0 AND v_row.total = 2500, format('%s %s %s', v_row.subtotal, v_row.delivery_fee, v_row.total));
  v_o := pg_temp.place(jsonb_build_array(jsonb_build_object('product_id', v_p1, 'quantity', 4)), 'inside_dhaka', NULL);
  SELECT * INTO v_row FROM orders WHERE id = v_o;
  PERFORM pg_temp.ck('2 Above the amount (3200): delivery 0 inside Dhaka',
    v_row.subtotal = 3200 AND v_row.delivery_fee = 0 AND v_row.total = 3200, format('%s %s %s', v_row.subtotal, v_row.delivery_fee, v_row.total));
  -- Promo code: 4 x 625 = 2500 before the code (100 off) still qualifies.
  v_o := pg_temp.place(jsonb_build_array(jsonb_build_object('product_id', v_p3, 'quantity', 4)), 'inside_dhaka', v_code);
  SELECT * INTO v_row FROM orders WHERE id = v_o;
  PERFORM pg_temp.ck('2 With a promo code the amount is checked before the code: 2500 - 100, delivery 0',
    v_row.subtotal = 2500 AND v_row.discount = 100 AND v_row.delivery_fee = 0 AND v_row.total = 2400,
    format('%s %s %s %s', v_row.subtotal, v_row.discount, v_row.delivery_fee, v_row.total));

  -- Amount empty: normal delivery.
  PERFORM set_config('request.jwt.claims', c_admin, true);
  UPDATE campaigns SET free_delivery_from = NULL WHERE id = v_camp;
  PERFORM set_config('request.jwt.claims', c_cust, true);
  v_o := pg_temp.place(jsonb_build_array(jsonb_build_object('product_id', v_p1, 'quantity', 4)), 'outside_dhaka', NULL);
  SELECT * INTO v_row FROM orders WHERE id = v_o;
  PERFORM pg_temp.ck('2 Amount empty: normal delivery outside Dhaka', v_row.delivery_fee = v_out, v_row.delivery_fee::text);

  -- Campaign over: normal delivery (and normal prices).
  PERFORM set_config('request.jwt.claims', c_admin, true);
  UPDATE campaigns SET free_delivery_from = 2500, starts_at = now() - interval '3 days', ends_at = now() - interval '1 minute' WHERE id = v_camp;
  PERFORM pg_temp.ck('2 Campaign over: no free delivery amount in force', campaign_free_delivery_from() IS NULL);
  PERFORM pg_temp.ck('2 Campaign over: link preview says ended', campaign_link_preview(v_slug) ->> 'status' = 'ended');
  PERFORM set_config('request.jwt.claims', c_cust, true);
  v_o := pg_temp.place(jsonb_build_array(jsonb_build_object('product_id', v_p3, 'quantity', 4),
                                         jsonb_build_object('product_id', v_p2, 'quantity', 1)), 'inside_dhaka', NULL);
  SELECT * INTO v_row FROM orders WHERE id = v_o;
  PERFORM pg_temp.ck('2 Order after the campaign ended (3000): normal delivery', v_row.delivery_fee = v_in, v_row.delivery_fee::text);

  -- Not started yet.
  PERFORM set_config('request.jwt.claims', c_admin, true);
  UPDATE campaigns SET starts_at = now() + interval '1 day', ends_at = now() + interval '2 days' WHERE id = v_camp;
  v_j := campaign_link_preview(v_slug);
  PERFORM pg_temp.ck('2 Not started: link preview says scheduled, still up to 20% off',
    v_j ->> 'status' = 'scheduled' AND (v_j ->> 'max_off')::integer = 20, v_j::text);
  PERFORM pg_temp.ck('2 Not started: no free delivery amount in force', campaign_free_delivery_from() IS NULL);
END
$test$;
SELECT 'TEST_RESULT' AS tag, json_agg(json_build_object('name', name, 'ok', ok, 'detail', detail) ORDER BY n)::text AS results FROM t_res;
ROLLBACK;
