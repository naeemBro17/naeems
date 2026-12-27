-- Fix 154 (expenses paid in advance, dated up to 60 days ahead), tested on
-- the database (run by e2e/fix-154.spec.ts through the Supabase command
-- line).
--
-- SAFE ON THE LIVE DATABASE: everything runs inside ONE transaction that
-- always ends with ROLLBACK. The spec puts migration-094 in front of this
-- file (same transaction, without its BEGIN / COMMIT), so it works whether
-- or not Naeem has run it yet. The test expense and entries (note "e2e
-- fix-154") exist only inside this transaction. money_position() is called
-- only here (its check-log row is rolled back too). Inventory mode is never
-- touched.
--
-- Checks:
--   A. An expense dated 10 days ahead is accepted, 61 days ahead refused;
--      every other kind still refuses a future date (added or edited).
--   B. The Balance check difference is EXACTLY the same before and after
--      the advance expense; paid_in_advance grows by its amount; with its
--      date moved to today paid_in_advance is back and the difference is
--      still the same; deleting it keeps the difference too.
--   C. The month report counts it in its own month only.
--   D. The Kaarbar import accepts a future expense and refuses a future
--      profit share.
--
-- Result: the row (tag TEST_RESULT, results = JSON list of
-- { name, ok, detail }) of the SELECT before the ROLLBACK.
CREATE TEMP TABLE t_res (n serial, name text, ok boolean, detail text) ON COMMIT DROP;
GRANT ALL ON t_res TO authenticated, anon;
GRANT ALL ON SEQUENCE t_res_n_seq TO authenticated, anon;

DO $test$
DECLARE
  v_admin   uuid;
  v_claims  text;
  v_err     text;
  v_type    text;
  v_cash    uuid;
  v_cat     uuid;
  v_inv     uuid;
  v_today   date := inventory_dhaka_today();
  v_ahead   date := inventory_dhaka_today() + 10;
  v_m_from  date := date_trunc('month', inventory_dhaka_today() + 10)::date;
  v_m_to    date := (date_trunc('month', inventory_dhaka_today() + 10) + interval '1 month - 1 day')::date;
  v_pos     jsonb;
  v_diff0   numeric;
  v_adv0    numeric;
  v_month0  numeric;
  v_today0  numeric;
  v_this0   numeric;
  v_exp     uuid;
  v_other   uuid;
  v_ans     jsonb;
  v_amount  numeric := 1234.56;
BEGIN
  SELECT id INTO v_admin FROM auth.users WHERE lower(email) = lower('{{ADMIN_EMAIL}}');
  IF v_admin IS NULL THEN
    RAISE EXCEPTION 'TEST_SETUP:the test admin account was not found';
  END IF;
  -- Staff, with the password typed again just now (the Kaarbar import asks for it).
  v_claims := json_build_object('sub', v_admin, 'role', 'authenticated', 'aal', 'aal2',
    'amr', json_build_array(json_build_object('method', 'password', 'timestamp', extract(epoch FROM now())::bigint)))::text;
  PERFORM set_config('request.jwt.claims', v_claims, true);

  EXECUTE $f$CREATE FUNCTION pg_temp.ck(p_name text, p_ok boolean, p_detail text DEFAULT '') RETURNS void
    LANGUAGE sql AS 'INSERT INTO t_res (name, ok, detail) VALUES (p_name, COALESCE(p_ok, false), COALESCE(p_detail, ''''))'$f$;

  SELECT id INTO v_cash FROM money_accounts WHERE kind = 'cash' AND NOT archived ORDER BY sort_order LIMIT 1;
  SELECT id INTO v_cat FROM money_categories WHERE NOT archived ORDER BY sort_order LIMIT 1;
  SELECT id INTO v_inv FROM parties_payable WHERE kind = 'investor' ORDER BY created_at LIMIT 1;
  IF v_cash IS NULL OR v_cat IS NULL OR money_start_date() IS NULL THEN
    RAISE EXCEPTION 'TEST_SETUP:needs a cash account, an expense category and confirmed opening balances';
  END IF;

  v_pos := money_position();
  v_diff0 := (v_pos ->> 'difference')::numeric;
  v_adv0 := (v_pos ->> 'paid_in_advance')::numeric;
  v_month0 := (money_profit_parts_cash(v_m_from, v_m_to) ->> 'expenses')::numeric;
  v_today0 := (money_profit_parts_cash(money_start_date(), v_today) ->> 'expenses')::numeric;
  v_this0 := (money_profit_parts_cash(date_trunc('month', v_today)::date, v_today) ->> 'expenses')::numeric;
  PERFORM pg_temp.ck('B money_position returns paid_in_advance', v_adv0 IS NOT NULL, COALESCE(v_pos ->> 'paid_in_advance', 'missing'));

  -- A. Dates.
  v_ans := money_add_entry('expense', v_amount, v_cash, v_ahead, 'e2e fix-154', v_cat);
  v_exp := (v_ans -> 'ids' ->> 0)::uuid;
  PERFORM pg_temp.ck('A An expense dated 10 days ahead is accepted',
    (SELECT entry_date FROM money_movements WHERE id = v_exp) = v_ahead, COALESCE(v_ans::text, 'refused'));

  v_err := NULL;
  BEGIN
    PERFORM money_add_entry('expense', 100, v_cash, v_today + 61, 'e2e fix-154', v_cat);
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLERRM;
  END;
  PERFORM pg_temp.ck('A An expense dated 61 days ahead is refused',
    v_err = format('That date is too far ahead. The latest is %s.', to_char(v_today + 60, 'DD Mon YYYY')), COALESCE(v_err, 'accepted'));

  v_ans := NULL;
  v_err := NULL;
  BEGIN
    v_ans := money_add_entry('expense', 100, v_cash, v_today + 60, 'e2e fix-154 limit', v_cat);
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLERRM;
  END;
  PERFORM pg_temp.ck('A An expense dated exactly 60 days ahead is accepted', v_err IS NULL, COALESCE(v_err, ''));
  IF v_ans IS NOT NULL THEN
    PERFORM money_delete_entry((v_ans -> 'ids' ->> 0)::uuid, 100);
  END IF;

  FOREACH v_type IN ARRAY ARRAY['transfer', 'investor_in', 'investor_profit_share', 'investor_capital_back',
                                'owner_withdrawal', 'owner_money_in', 'non_business_in', 'non_business_out',
                                'supplier_payment', 'adjustment'] LOOP
    v_err := NULL;
    BEGIN
      PERFORM money_add_entry(v_type, 100, v_cash, v_ahead, 'e2e fix-154');
    EXCEPTION WHEN OTHERS THEN
      v_err := SQLERRM;
    END;
    PERFORM pg_temp.ck(format('A %s dated 10 days ahead is still refused', v_type),
      v_err = 'The date can''t be in the future.', COALESCE(v_err, 'accepted'));
  END LOOP;

  -- Editing a non-expense can't move it into the future either.
  v_ans := money_add_entry('owner_money_in', 50, v_cash, v_today, 'e2e fix-154 other');
  v_other := (v_ans -> 'ids' ->> 0)::uuid;
  v_err := NULL;
  BEGIN
    PERFORM money_update_entry(v_other, 50, v_cash, v_ahead, 'e2e fix-154 other');
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLERRM;
  END;
  PERFORM pg_temp.ck('A Editing an owner money-in to a future date is refused',
    v_err = 'The date can''t be in the future.', COALESCE(v_err, 'accepted'));

  -- B. The Balance check.
  v_pos := money_position();
  PERFORM pg_temp.ck('B After the advance expense: difference exactly the same',
    (v_pos ->> 'difference')::numeric = v_diff0, format('%s → %s', v_diff0, v_pos ->> 'difference'));
  -- The owner money-in (today) is in both sides, so only the expense is ahead.
  PERFORM pg_temp.ck('B paid_in_advance grew by exactly the amount',
    (v_pos ->> 'paid_in_advance')::numeric = v_adv0 + v_amount, format('%s → %s', v_adv0, v_pos ->> 'paid_in_advance'));
  PERFORM pg_temp.ck('B Profit up to today does not count it yet',
    (money_profit_parts_cash(money_start_date(), v_today) ->> 'expenses')::numeric = v_today0,
    format('%s → %s', v_today0, money_profit_parts_cash(money_start_date(), v_today) ->> 'expenses'));

  -- C. Its own month.
  PERFORM pg_temp.ck('C The month report counts it in its own month',
    (money_profit_parts_cash(v_m_from, v_m_to) ->> 'expenses')::numeric = v_month0 + v_amount,
    format('%s → %s', v_month0, money_profit_parts_cash(v_m_from, v_m_to) ->> 'expenses'));
  PERFORM pg_temp.ck('C This month up to today does not count it yet',
    (money_profit_parts_cash(date_trunc('month', v_today)::date, v_today) ->> 'expenses')::numeric = v_this0,
    format('%s → %s', v_this0, money_profit_parts_cash(date_trunc('month', v_today)::date, v_today) ->> 'expenses'));

  -- B. Moved to today: no longer in advance, difference still the same.
  PERFORM money_update_entry(v_exp, v_amount, v_cash, v_today, 'e2e fix-154', v_cat);
  v_pos := money_position();
  PERFORM pg_temp.ck('B Dated today: paid_in_advance back to before',
    (v_pos ->> 'paid_in_advance')::numeric = v_adv0, format('%s → %s', v_adv0, v_pos ->> 'paid_in_advance'));
  PERFORM pg_temp.ck('B Dated today: difference still exactly the same',
    (v_pos ->> 'difference')::numeric = v_diff0, format('%s → %s', v_diff0, v_pos ->> 'difference'));
  PERFORM pg_temp.ck('B Dated today: profit up to today counts it now',
    (money_profit_parts_cash(money_start_date(), v_today) ->> 'expenses')::numeric = v_today0 + v_amount,
    format('%s → %s', v_today0, money_profit_parts_cash(money_start_date(), v_today) ->> 'expenses'));

  -- Back ahead (an edit may date an expense ahead too), then delete.
  PERFORM money_update_entry(v_exp, v_amount, v_cash, v_ahead, 'e2e fix-154', v_cat);
  PERFORM pg_temp.ck('A Editing an expense to 10 days ahead is accepted',
    (SELECT entry_date FROM money_movements WHERE id = v_exp) = v_ahead, '');
  PERFORM money_delete_entry(v_exp, v_amount);
  PERFORM money_delete_entry(v_other, 50);
  v_pos := money_position();
  PERFORM pg_temp.ck('B Deleted: gone, paid_in_advance and difference as before',
    NOT EXISTS (SELECT 1 FROM money_movements WHERE id = v_exp)
      AND (v_pos ->> 'paid_in_advance')::numeric = v_adv0 AND (v_pos ->> 'difference')::numeric = v_diff0,
    format('advance %s → %s, difference %s → %s', v_adv0, v_pos ->> 'paid_in_advance', v_diff0, v_pos ->> 'difference'));

  -- D. The Kaarbar import.
  v_err := NULL;
  BEGIN
    v_ans := kaarbar_import_expenses(jsonb_build_array(jsonb_build_object(
      'bill_no', 'e2e-f154-1', 'date', v_ahead, 'kind', 'expense', 'category', 'e2e fix-154 category',
      'account_id', v_cash, 'party_id', NULL, 'amount', 100, 'note', 'e2e fix-154')));
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLERRM;
  END;
  PERFORM pg_temp.ck('D Kaarbar import: an expense dated 10 days ahead is imported',
    v_err IS NULL AND EXISTS (SELECT 1 FROM money_movements WHERE kaarbar_bill_no = 'e2e-f154-1' AND entry_date = v_ahead),
    COALESCE(v_err, v_ans::text));
  v_pos := money_position();
  PERFORM pg_temp.ck('D After the import: difference exactly the same',
    (v_pos ->> 'difference')::numeric = v_diff0, format('%s → %s', v_diff0, v_pos ->> 'difference'));

  v_err := NULL;
  BEGIN
    PERFORM kaarbar_import_expenses(jsonb_build_array(jsonb_build_object(
      'bill_no', 'e2e-f154-2', 'date', v_today + 61, 'kind', 'expense', 'category', 'e2e fix-154 category',
      'account_id', v_cash, 'party_id', NULL, 'amount', 100, 'note', 'e2e fix-154')));
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLERRM;
  END;
  PERFORM pg_temp.ck('D Kaarbar import: an expense 61 days ahead is refused', v_err LIKE 'That date is too far ahead.%', COALESCE(v_err, 'accepted'));

  v_err := NULL;
  BEGIN
    PERFORM kaarbar_import_expenses(jsonb_build_array(jsonb_build_object(
      'bill_no', 'e2e-f154-3', 'date', v_ahead, 'kind', 'investor_profit_share', 'category', NULL,
      'account_id', v_cash, 'party_id', v_inv, 'amount', 100, 'note', 'e2e fix-154')));
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLERRM;
  END;
  PERFORM pg_temp.ck('D Kaarbar import: a future profit share is refused',
    v_err LIKE '%future date%' AND NOT EXISTS (SELECT 1 FROM money_movements WHERE kaarbar_bill_no = 'e2e-f154-3'),
    COALESCE(v_err, 'accepted'));

  PERFORM pg_temp.ck('D kaarbar_status says 60 days ahead', (kaarbar_status() ->> 'advance_days')::integer = 60,
    COALESCE(kaarbar_status() ->> 'advance_days', 'missing'));
END
$test$;
SELECT 'TEST_RESULT' AS tag, json_agg(json_build_object('name', name, 'ok', ok, 'detail', detail) ORDER BY n)::text AS results FROM t_res;
ROLLBACK;
