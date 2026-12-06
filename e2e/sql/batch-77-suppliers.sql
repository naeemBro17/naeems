-- Batch 77, tested on the database: Pay supplier and Delete a supplier
-- payment.
--
-- SAFE ON THE LIVE DATABASE: everything runs inside ONE transaction that
-- always ends with ROLLBACK. Only made-up rows are added (supplier "B77 …",
-- product "B77 …"). Until Naeem has run migration-077 the runner puts the
-- migration in front of this file (same transaction, without its BEGIN /
-- COMMIT), so nothing of it stays either.
--
-- What it checks: a supplier with two lots; one payment poured over both;
-- the account, the supplier's owed figure and the Money page balance check
-- after paying; the payment deleted: every lot, the account and the
-- balance check exactly back to the start. Also an overpayment (credit),
-- the refused amounts and that a customer is refused.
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
  v_today    date := inventory_dhaka_today();
  v_acc      uuid;
  v_bal0     numeric;
  d0         numeric;
  v_sup      uuid;
  v_prod     uuid;
  v_lot_a    uuid;
  v_lot_b    uuid;
  v_lots0    jsonb;
  v_pay      uuid;
  v_err      text;
  v_ov       jsonb;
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
  EXECUTE $f$CREATE FUNCTION pg_temp.bal(p_acc uuid) RETURNS numeric LANGUAGE sql AS
    'SELECT balance FROM money_account_balances() WHERE account_id = p_acc'$f$;
  EXECUTE $f$CREATE FUNCTION pg_temp.owed(p_sup uuid) RETURNS numeric LANGUAGE sql AS
    'SELECT owed FROM money_to_give_rows() WHERE kind = ''supplier'' AND id = p_sup'$f$;
  -- Everything about the two lots that a payment must never change.
  EXECUTE $f$CREATE FUNCTION pg_temp.lots(p_sup uuid) RETURNS jsonb LANGUAGE sql AS
    'SELECT jsonb_agg(jsonb_build_object(''code'', l.code, ''date'', l.lot_date, ''country'', l.country,
        ''landed'', money_lot_landed(l.id), ''owed'', money_lot_owed(l.id),
        ''items'', (SELECT jsonb_agg(jsonb_build_object(''qty'', li.qty, ''left'', li.qty_remaining, ''price'', li.unit_price_bdt) ORDER BY li.id)
                    FROM lot_items li WHERE li.lot_id = l.id)) ORDER BY l.code)
     FROM lots l WHERE l.supplier_id = p_sup'$f$;

  PERFORM set_config('request.jwt.claims', c_admin, true);
  SELECT id INTO v_acc FROM money_accounts WHERE kind <> 'steadfast' AND NOT archived ORDER BY sort_order, created_at LIMIT 1;
  v_bal0 := pg_temp.bal(v_acc);
  d0 := pg_temp.diff();
  PERFORM pg_temp.ck('0 Balance check difference before the test', d0 IS NOT NULL, d0::text);

  -- ---------------------------------------------------------- 1. SETUP
  v_sup := supplier_add('B77 Supplier ' || v_tag, 'Australia', NULL);
  PERFORM pg_temp.ck('1 Supplier added with its country', (SELECT country FROM suppliers WHERE id = v_sup) = 'Australia');
  v_err := NULL;
  BEGIN
    PERFORM supplier_add('b77 supplier ' || v_tag, 'India', NULL);
  EXCEPTION WHEN OTHERS THEN v_err := SQLERRM;
  END;
  PERFORM pg_temp.ck('1 Same name in other capitals is refused', v_err LIKE 'A supplier called%', COALESCE(v_err, 'it ran'));
  v_err := NULL;
  BEGIN
    PERFORM supplier_add('B77 Other ' || v_tag, 'France', NULL);
  EXCEPTION WHEN OTHERS THEN v_err := SQLERRM;
  END;
  PERFORM pg_temp.ck('1 A country not in the list is refused', v_err = 'Pick the country.', COALESCE(v_err, 'it ran'));

  INSERT INTO products (sku, slug, name, retail_price, stock_status, stock_quantity, is_active, stock_unit, pack_size)
  VALUES ('B77-' || v_tag, 'b77-' || v_tag, 'B77 Test product', 2000, 'in_stock', 0, false, 'pcs', 1)
  RETURNING id INTO v_prod;
  PERFORM inventory_save_lot(jsonb_build_object('source_type', 'import', 'country', '', 'lot_date', (v_today - 1)::text,
    'costs_pending', false, 'notes', 'B77 lot A', 'supplier_id', v_sup,
    'items', jsonb_build_array(jsonb_build_object('product_id', v_prod, 'qty', 10, 'unit_price_foreign', '300', 'expiry_date', '2028-06-01'))));
  PERFORM inventory_save_lot(jsonb_build_object('source_type', 'import', 'country', '', 'lot_date', v_today::text,
    'costs_pending', false, 'notes', 'B77 lot B', 'supplier_id', v_sup,
    'items', jsonb_build_array(jsonb_build_object('product_id', v_prod, 'qty', 10, 'unit_price_foreign', '1000', 'expiry_date', '2028-06-01'))));
  SELECT id INTO v_lot_a FROM lots WHERE supplier_id = v_sup AND notes = 'B77 lot A';
  SELECT id INTO v_lot_b FROM lots WHERE supplier_id = v_sup AND notes = 'B77 lot B';
  PERFORM pg_temp.ck('1 Both lots got the supplier''s country by themselves',
    (SELECT count(*) FROM lots WHERE supplier_id = v_sup AND country = 'Australia') = 2,
    (SELECT string_agg(country, ',') FROM lots WHERE supplier_id = v_sup));
  PERFORM pg_temp.ck('1 Lot A owes ৳3,000 and lot B ৳10,000',
    money_lot_owed(v_lot_a) = 3000 AND money_lot_owed(v_lot_b) = 10000,
    money_lot_owed(v_lot_a)::text || ' / ' || money_lot_owed(v_lot_b)::text);
  PERFORM pg_temp.ck('1 Supplier owes ৳13,000', pg_temp.owed(v_sup) = 13000, pg_temp.owed(v_sup)::text);
  v_lots0 := pg_temp.lots(v_sup);
  d0 := pg_temp.diff();
  v_bal0 := pg_temp.bal(v_acc);

  -- ---------------------------------------------------------- 2. PAY
  v_err := NULL;
  BEGIN
    PERFORM pay_supplier(v_sup, 0, v_acc, v_today, NULL);
  EXCEPTION WHEN OTHERS THEN v_err := SQLERRM;
  END;
  PERFORM pg_temp.ck('2 Amount 0 is refused', v_err = 'Type an amount above 0.', COALESCE(v_err, 'it ran'));
  v_err := NULL;
  BEGIN
    PERFORM pay_supplier(v_sup, -5, v_acc, v_today, NULL);
  EXCEPTION WHEN OTHERS THEN v_err := SQLERRM;
  END;
  PERFORM pg_temp.ck('2 A negative amount is refused', v_err = 'Type an amount above 0.', COALESCE(v_err, 'it ran'));
  v_err := NULL;
  BEGIN
    PERFORM pay_supplier(v_sup, 10.555, v_acc, v_today, NULL);
  EXCEPTION WHEN OTHERS THEN v_err := SQLERRM;
  END;
  PERFORM pg_temp.ck('2 More than 2 decimals is refused', v_err LIKE 'Use at most 2 decimals%', COALESCE(v_err, 'it ran'));

  v_pay := pay_supplier(v_sup, 5000, v_acc, v_today, 'B77 part payment');
  PERFORM pg_temp.ck('2 One money-out entry of −৳5,000 (Paid what I owe)',
    (SELECT amount = -5000 AND type = 'supplier_payment' AND supplier_id = v_sup AND account_id = v_acc FROM money_movements WHERE id = v_pay));
  PERFORM pg_temp.ck('2 The account is ৳5,000 lower', pg_temp.bal(v_acc) = v_bal0 - 5000, (pg_temp.bal(v_acc) - v_bal0)::text);
  PERFORM pg_temp.ck('2 Supplier owes ৳8,000', pg_temp.owed(v_sup) = 8000, pg_temp.owed(v_sup)::text);
  PERFORM pg_temp.ck('2 Balance check unchanged after paying', abs(pg_temp.diff() - d0) < 0.01, (pg_temp.diff() - d0)::text);
  PERFORM pg_temp.ck('2 The lots themselves are untouched', pg_temp.lots(v_sup) = v_lots0);
  v_ov := suppliers_overview();
  PERFORM pg_temp.ck('2 The Suppliers tab gets the supplier, its two lots and the payment',
    (SELECT jsonb_array_length(s -> 'lots') = 2 AND jsonb_array_length(s -> 'payments') = 1
            AND (s -> 'payments' -> 0 ->> 'amount')::numeric = 5000
     FROM jsonb_array_elements(v_ov -> 'suppliers') s WHERE (s ->> 'id')::uuid = v_sup));

  -- ---------------------------------------------------------- 3. DELETE
  v_err := NULL;
  BEGIN
    PERFORM delete_supplier_payment(v_pay, 4000);
  EXCEPTION WHEN OTHERS THEN v_err := SQLERRM;
  END;
  PERFORM pg_temp.ck('3 Delete with the wrong amount typed is refused', v_err LIKE 'Type the amount%', COALESCE(v_err, 'it ran'));
  PERFORM delete_supplier_payment(v_pay, 5000);
  PERFORM pg_temp.ck('3 The entry is gone', NOT EXISTS (SELECT 1 FROM money_movements WHERE id = v_pay));
  PERFORM pg_temp.ck('3 The account is back exactly', pg_temp.bal(v_acc) = v_bal0, (pg_temp.bal(v_acc) - v_bal0)::text);
  PERFORM pg_temp.ck('3 Supplier owes ৳13,000 again', pg_temp.owed(v_sup) = 13000, pg_temp.owed(v_sup)::text);
  PERFORM pg_temp.ck('3 Every lot exactly as at the start', pg_temp.lots(v_sup) = v_lots0);
  PERFORM pg_temp.ck('3 Balance check back exactly', abs(pg_temp.diff() - d0) < 0.01, (pg_temp.diff() - d0)::text);

  -- ---------------------------------------------------------- 4. CREDIT
  v_pay := pay_supplier(v_sup, 14000.50, v_acc, v_today, NULL);
  PERFORM pg_temp.ck('4 Paying ৳14,000.50 leaves a credit of ৳1,000.50', pg_temp.owed(v_sup) = -1000.50, pg_temp.owed(v_sup)::text);
  PERFORM pg_temp.ck('4 Balance check unchanged with a credit', abs(pg_temp.diff() - d0) < 0.01, (pg_temp.diff() - d0)::text);
  PERFORM delete_supplier_payment(v_pay, 14001);
  PERFORM pg_temp.ck('4 Deleted: owed and account back', pg_temp.owed(v_sup) = 13000 AND pg_temp.bal(v_acc) = v_bal0);

  -- ---------------------------------------------------------- 5. ONLY THE ADMIN
  PERFORM set_config('request.jwt.claims', c_cust, true);
  v_err := NULL;
  BEGIN
    PERFORM suppliers_overview();
  EXCEPTION WHEN OTHERS THEN v_err := SQLERRM;
  END;
  PERFORM pg_temp.ck('5 A customer can''t read the Suppliers tab', v_err = 'Not authorized.', COALESCE(v_err, 'it ran'));
  v_err := NULL;
  BEGIN
    PERFORM pay_supplier(v_sup, 100, v_acc, v_today, NULL);
  EXCEPTION WHEN OTHERS THEN v_err := SQLERRM;
  END;
  PERFORM pg_temp.ck('5 A customer can''t pay a supplier', v_err = 'Not authorized.', COALESCE(v_err, 'it ran'));
  PERFORM set_config('request.jwt.claims', c_admin, true);

  PERFORM pg_temp.ck('9 Balance check at the end equals the start', abs(pg_temp.diff() - d0) < 0.01, pg_temp.diff()::text);
END
$test$;
SELECT 'TEST_RESULT' AS tag, json_agg(json_build_object('name', name, 'ok', ok, 'detail', detail) ORDER BY n)::text AS results FROM t_res;
ROLLBACK;
