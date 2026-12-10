-- Batch 80 (campaign bundles, part 1: store and show), tested on the database.
--
-- SAFE ON THE LIVE DATABASE: everything runs inside ONE transaction that
-- always ends with ROLLBACK. Only made-up rows are added (products "B80 ...",
-- a campaign "B80 ...", its bundles). Every other campaign is switched off
-- inside the transaction only.
--
-- Before Naeem has run migration-080 the migration is put in front of this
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
  v_p1       uuid;
  v_p2       uuid;
  v_p3       uuid;
  v_p4       uuid;  -- never in the campaign
  v_v3       uuid;  -- a size of p3
  v_camp     uuid;
  v_j        jsonb;
  v_b        jsonb;
  v_err      text;
  v_n        integer;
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

  -- ------------------------------------------------------------ 0. who may do what
  PERFORM pg_temp.ck('0 Nobody reads or writes the bundle tables directly',
    NOT has_table_privilege('anon', 'campaign_bundles', 'SELECT')
    AND NOT has_table_privilege('authenticated', 'campaign_bundles', 'SELECT')
    AND NOT has_table_privilege('authenticated', 'campaign_bundles', 'INSERT')
    AND NOT has_table_privilege('anon', 'campaign_bundle_items', 'SELECT')
    AND NOT has_table_privilege('authenticated', 'campaign_bundle_items', 'UPDATE'));
  PERFORM pg_temp.ck('0 Anyone may read live bundles; only signed-in users may call the admin functions',
    has_function_privilege('anon', 'live_campaign_bundles()', 'EXECUTE')
    AND has_function_privilege('authenticated', 'live_campaign_bundles()', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'admin_campaign_bundles(uuid)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'admin_save_campaign_bundles(uuid, jsonb)', 'EXECUTE')
    AND has_function_privilege('authenticated', 'admin_save_campaign_bundles(uuid, jsonb)', 'EXECUTE'));

  -- ------------------------------------------------------------ setup (rolled back)
  PERFORM set_config('request.jwt.claims', c_admin, true);
  UPDATE campaigns SET is_enabled = false WHERE is_enabled;

  INSERT INTO products (sku, slug, name, retail_price, offer_price, stock_status, stock_quantity, is_active) VALUES
    ('B80-1-' || v_tag, 'b80-1-' || v_tag, 'B80 Shampoo ' || v_tag, 1800, 1499, 'in_stock', 50, true) RETURNING id INTO v_p1;
  INSERT INTO products (sku, slug, name, retail_price, offer_price, stock_status, stock_quantity, is_active) VALUES
    ('B80-2-' || v_tag, 'b80-2-' || v_tag, 'B80 Conditioner ' || v_tag, 1800, 1499, 'in_stock', 50, true) RETURNING id INTO v_p2;
  INSERT INTO products (sku, slug, name, retail_price, offer_price, stock_status, stock_quantity, is_active) VALUES
    ('B80-3-' || v_tag, 'b80-3-' || v_tag, 'B80 Hair Mask ' || v_tag, 1800, 1499, 'in_stock', 50, true) RETURNING id INTO v_p3;
  INSERT INTO products (sku, slug, name, retail_price, offer_price, stock_status, stock_quantity, is_active) VALUES
    ('B80-4-' || v_tag, 'b80-4-' || v_tag, 'B80 Outside ' || v_tag, 900, NULL, 'in_stock', 50, true) RETURNING id INTO v_p4;
  INSERT INTO product_variants (product_id, region, size, retail_price, offer_price, in_stock, stock_quantity)
  VALUES (v_p3, '', '500 ml', 2600, NULL, true, 10) RETURNING id INTO v_v3;

  v_camp := admin_save_campaign(jsonb_build_object(
    'name', 'B80 Fest ' || v_tag, 'discount_mode', 'own_price',
    'starts_at', now() - interval '1 hour', 'ends_at', now() + interval '2 days', 'is_enabled', true,
    'items', jsonb_build_array(
      jsonb_build_object('product_id', v_p1, 'campaign_price', 1499, 'sort_order', 0),
      jsonb_build_object('product_id', v_p2, 'campaign_price', 1499, 'sort_order', 100),
      jsonb_build_object('product_id', v_p3, 'variant_id', v_v3, 'campaign_price', 2400, 'sort_order', 200))));

  -- ------------------------------------------------------------ 1. save and read back
  PERFORM pg_temp.ck('1 A campaign without bundles has an empty list', admin_campaign_bundles(v_camp) = '[]'::jsonb);
  PERFORM admin_save_campaign_bundles(v_camp, jsonb_build_array(
    jsonb_build_object('name', '  Hair Care Bundle  ', 'bundle_price', 4199, 'is_live', false, 'items', jsonb_build_array(
      jsonb_build_object('product_id', v_p1, 'variant_id', NULL, 'quantity', 1),
      jsonb_build_object('product_id', v_p2, 'variant_id', NULL, 'quantity', 1),
      jsonb_build_object('product_id', v_p3, 'variant_id', v_v3, 'quantity', 1))),
    jsonb_build_object('name', 'Duo', 'bundle_price', 2800, 'items', jsonb_build_array(
      jsonb_build_object('product_id', v_p1, 'variant_id', '', 'quantity', 1),
      jsonb_build_object('product_id', v_p2, 'quantity', 1)))));
  v_j := admin_campaign_bundles(v_camp);
  v_b := v_j -> 0;
  PERFORM pg_temp.ck('1 Two bundles saved, in the order sent',
    jsonb_array_length(v_j) = 2 AND v_b ->> 'name' = 'Hair Care Bundle' AND v_j -> 1 ->> 'name' = 'Duo', v_j::text);
  PERFORM pg_temp.ck('1 Name trimmed, price 4199, not live, 3 items in order with the size',
    (v_b ->> 'bundle_price')::numeric = 4199 AND (v_b ->> 'is_live')::boolean = false
    AND jsonb_array_length(v_b -> 'items') = 3
    AND (v_b -> 'items' -> 0 ->> 'product_id')::uuid = v_p1
    AND (v_b -> 'items' -> 2 ->> 'variant_id')::uuid = v_v3
    AND (v_b -> 'items' -> 0 -> 'variant_id') = 'null'::jsonb
    AND (v_b -> 'items' -> 0 ->> 'quantity')::integer = 1, v_b::text);
  PERFORM pg_temp.ck('1 is_live left out means not live; an empty size means none',
    (v_j -> 1 ->> 'is_live')::boolean = false AND (v_j -> 1 -> 'items' -> 0 -> 'variant_id') = 'null'::jsonb, (v_j -> 1)::text);

  -- ------------------------------------------------------------ 2. who sees them on the shop
  v_j := live_campaign_bundles();
  PERFORM pg_temp.ck('2 The admin sees bundles still switched off (preview)',
    (SELECT count(*) FROM jsonb_array_elements(v_j) e WHERE (e ->> 'campaign_id')::uuid = v_camp) = 2, v_j::text);
  PERFORM set_config('request.jwt.claims', c_cust, true);
  v_j := live_campaign_bundles();
  PERFORM pg_temp.ck('2 A customer sees none of them (is_live = false)',
    (SELECT count(*) FROM jsonb_array_elements(v_j) e WHERE (e ->> 'campaign_id')::uuid = v_camp) = 0, v_j::text);
  PERFORM set_config('request.jwt.claims', '', true);
  v_j := live_campaign_bundles();
  PERFORM pg_temp.ck('2 A visitor (not signed in) sees none of them',
    (SELECT count(*) FROM jsonb_array_elements(v_j) e WHERE (e ->> 'campaign_id')::uuid = v_camp) = 0, v_j::text);
  UPDATE campaign_bundles SET is_live = true WHERE campaign_id = v_camp AND name = 'Duo';
  PERFORM set_config('request.jwt.claims', c_cust, true);
  v_j := live_campaign_bundles();
  PERFORM pg_temp.ck('2 A bundle switched on (Batch 81) shows to the customer, alone',
    (SELECT count(*) FROM jsonb_array_elements(v_j) e WHERE (e ->> 'campaign_id')::uuid = v_camp) = 1
    AND (SELECT e ->> 'name' FROM jsonb_array_elements(v_j) e WHERE (e ->> 'campaign_id')::uuid = v_camp) = 'Duo', v_j::text);

  -- ------------------------------------------------------------ 3. a customer may not manage bundles
  BEGIN
    PERFORM admin_campaign_bundles(v_camp);
    v_err := 'read';
  EXCEPTION WHEN others THEN v_err := SQLERRM;
  END;
  PERFORM pg_temp.ck('3 A customer may not read the admin list', v_err = 'Only the Super Admin can manage campaigns.', v_err);
  BEGIN
    PERFORM admin_save_campaign_bundles(v_camp, '[]'::jsonb);
    v_err := 'saved';
  EXCEPTION WHEN others THEN v_err := SQLERRM;
  END;
  PERFORM pg_temp.ck('3 A customer may not save bundles', v_err = 'Only the Super Admin can manage campaigns.', v_err);
  PERFORM set_config('request.jwt.claims', c_admin, true);
  SELECT count(*) INTO v_n FROM campaign_bundles WHERE campaign_id = v_camp;
  PERFORM pg_temp.ck('3 ... and nothing changed', v_n = 2, v_n::text);

  -- ------------------------------------------------------------ 4. the rules
  BEGIN
    PERFORM admin_save_campaign_bundles(v_camp, jsonb_build_array(
      jsonb_build_object('name', 'One', 'bundle_price', 1000, 'items', jsonb_build_array(
        jsonb_build_object('product_id', v_p1, 'quantity', 1)))));
    v_err := 'saved';
  EXCEPTION WHEN others THEN v_err := SQLERRM;
  END;
  PERFORM pg_temp.ck('4 A bundle with 1 product is refused', v_err = 'A bundle needs at least 2 products.', v_err);
  BEGIN
    PERFORM admin_save_campaign_bundles(v_camp, jsonb_build_array(
      jsonb_build_object('name', 'Outside', 'bundle_price', 2000, 'items', jsonb_build_array(
        jsonb_build_object('product_id', v_p1, 'quantity', 1),
        jsonb_build_object('product_id', v_p4, 'quantity', 1)))));
    v_err := 'saved';
  EXCEPTION WHEN others THEN v_err := SQLERRM;
  END;
  PERFORM pg_temp.ck('4 A product that is not in the campaign is refused', v_err = 'Every bundle product must be part of this campaign.', v_err);
  BEGIN
    PERFORM admin_save_campaign_bundles(v_camp, jsonb_build_array(
      jsonb_build_object('name', '   ', 'bundle_price', 2000, 'items', jsonb_build_array(
        jsonb_build_object('product_id', v_p1, 'quantity', 1),
        jsonb_build_object('product_id', v_p2, 'quantity', 1)))));
    v_err := 'saved';
  EXCEPTION WHEN others THEN v_err := 'refused';
  END;
  PERFORM pg_temp.ck('4 An empty name is refused', v_err = 'refused', v_err);
  BEGIN
    PERFORM admin_save_campaign_bundles(v_camp, jsonb_build_array(
      jsonb_build_object('name', 'Free', 'bundle_price', 0, 'items', jsonb_build_array(
        jsonb_build_object('product_id', v_p1, 'quantity', 1),
        jsonb_build_object('product_id', v_p2, 'quantity', 1)))));
    v_err := 'saved';
  EXCEPTION WHEN others THEN v_err := 'refused';
  END;
  PERFORM pg_temp.ck('4 A price of 0 is refused', v_err = 'refused', v_err);
  BEGIN
    PERFORM admin_save_campaign_bundles(v_camp, '{}'::jsonb);
    v_err := 'saved';
  EXCEPTION WHEN others THEN v_err := SQLERRM;
  END;
  PERFORM pg_temp.ck('4 Bundles that are not a list are refused', v_err = 'Bundles must be a list.', v_err);
  BEGIN
    PERFORM admin_save_campaign_bundles(gen_random_uuid(), '[]'::jsonb);
    v_err := 'saved';
  EXCEPTION WHEN others THEN v_err := SQLERRM;
  END;
  PERFORM pg_temp.ck('4 An unknown campaign is refused', v_err = 'Campaign not found.', v_err);
  SELECT count(*) INTO v_n FROM campaign_bundles WHERE campaign_id = v_camp;
  PERFORM pg_temp.ck('4 A refused save changes nothing (both bundles still there)', v_n = 2, v_n::text);

  -- ------------------------------------------------------------ 5. replace all, campaign over, delete
  PERFORM admin_save_campaign_bundles(v_camp, '[]'::jsonb);
  SELECT count(*) INTO v_n FROM campaign_bundle_items i JOIN campaign_bundles b ON b.id = i.bundle_id WHERE b.campaign_id = v_camp;
  PERFORM pg_temp.ck('5 Saving an empty list removes every bundle and its items',
    admin_campaign_bundles(v_camp) = '[]'::jsonb AND v_n = 0, v_n::text);

  PERFORM admin_save_campaign_bundles(v_camp, jsonb_build_array(
    jsonb_build_object('name', 'Duo', 'bundle_price', 2800, 'items', jsonb_build_array(
      jsonb_build_object('product_id', v_p1, 'quantity', 1),
      jsonb_build_object('product_id', v_p2, 'quantity', 1)))));
  UPDATE campaigns SET starts_at = now() - interval '3 days', ends_at = now() - interval '1 minute' WHERE id = v_camp;
  v_j := live_campaign_bundles();
  PERFORM pg_temp.ck('5 Campaign over: its bundles leave the shop, even for the admin',
    (SELECT count(*) FROM jsonb_array_elements(v_j) e WHERE (e ->> 'campaign_id')::uuid = v_camp) = 0, v_j::text);
  PERFORM pg_temp.ck('5 ... but the admin list still has them', jsonb_array_length(admin_campaign_bundles(v_camp)) = 1);
  UPDATE campaigns SET starts_at = now() - interval '1 hour', ends_at = now() + interval '1 day', is_enabled = false WHERE id = v_camp;
  v_j := live_campaign_bundles();
  PERFORM pg_temp.ck('5 Campaign switched off: its bundles leave the shop',
    (SELECT count(*) FROM jsonb_array_elements(v_j) e WHERE (e ->> 'campaign_id')::uuid = v_camp) = 0, v_j::text);

  DELETE FROM campaigns WHERE id = v_camp;
  SELECT count(*) INTO v_n FROM campaign_bundles WHERE campaign_id = v_camp;
  PERFORM pg_temp.ck('5 Deleting the campaign deletes its bundles', v_n = 0, v_n::text);
END
$test$;
SELECT 'TEST_RESULT' AS tag, json_agg(json_build_object('name', name, 'ok', ok, 'detail', detail) ORDER BY n)::text AS results FROM t_res;
ROLLBACK;
