-- Fix 153 + Fix 154: ONE block for the Supabase SQL Editor. Safe to run twice.
-- (migration-093 and migration-094 together; see reports/fix-154.txt.)

BEGIN;

-- ============================================================
-- Fix 153 — remember which shop product a supplier's invoice line is
-- ============================================================
-- Run ONCE in the Supabase SQL Editor. Safe to run twice.
--
-- Inventory → New lot → "Import from PDF" reads a supplier's invoice and
-- asks Naeem which shop product each invoice line is ("Match the
-- products"). This table remembers his choice per supplier, so the next
-- invoice from the same supplier has those lines already picked.
--
-- Staff only, the same rule as the lots themselves (staff_can
-- ('view_profit_costs'), like lot_receipts). Anonymous visitors and
-- customers can neither read nor write it.
--
-- Before this is run the PDF import still works; it just does not
-- remember the matches.
--
-- (Fix 153 Part A, expenses dated ahead, needs no SQL here: it was stopped,
-- see reports/fix-153.txt.)
-- ============================================================


CREATE TABLE IF NOT EXISTS public.lot_pdf_aliases (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- The supplier's name, lower case, trimmed, spaces collapsed.
  supplier_key text NOT NULL CHECK (supplier_key <> ''),
  -- The invoice line's name as the app normalises it (size included).
  alias_key    text NOT NULL CHECK (alias_key <> ''),
  product_id   uuid NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  variant_id   uuid REFERENCES public.product_variants(id) ON DELETE CASCADE,
  created_at   timestamptz NOT NULL DEFAULT now(),
  created_by   uuid DEFAULT auth.uid(),
  CONSTRAINT lot_pdf_aliases_key UNIQUE (supplier_key, alias_key)
);

ALTER TABLE public.lot_pdf_aliases ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS lot_pdf_aliases_read ON public.lot_pdf_aliases;
DROP POLICY IF EXISTS lot_pdf_aliases_insert ON public.lot_pdf_aliases;
DROP POLICY IF EXISTS lot_pdf_aliases_update ON public.lot_pdf_aliases;
CREATE POLICY lot_pdf_aliases_read ON public.lot_pdf_aliases
  FOR SELECT TO authenticated USING (staff_can('view_profit_costs'));
CREATE POLICY lot_pdf_aliases_insert ON public.lot_pdf_aliases
  FOR INSERT TO authenticated WITH CHECK (staff_can('view_profit_costs'));
CREATE POLICY lot_pdf_aliases_update ON public.lot_pdf_aliases
  FOR UPDATE TO authenticated USING (staff_can('view_profit_costs')) WITH CHECK (staff_can('view_profit_costs'));

-- New tables on this project get no table rights by default.
REVOKE ALL ON public.lot_pdf_aliases FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.lot_pdf_aliases TO authenticated;
GRANT ALL ON public.lot_pdf_aliases TO service_role;

-- ============================================================
-- Fix 154 — expenses paid in advance (dated up to 60 days ahead)
-- ============================================================
-- Run ONCE in the Supabase SQL Editor. Safe to run twice.
--
-- An expense (only an expense) may now be dated up to 60 days ahead:
--   - its money leaves the account the moment it is saved;
--   - it counts in profit on its own date (its own month), as before;
--   - until that date the Balance check shows it as "Paid in advance",
--     so the check gives exactly the same difference as without it.
-- Every other kind of entry (profit share, owner withdrawal, transfer…)
-- still refuses a future date. Profit is calculated exactly as before.
--
-- Functions changed (each copied from its newest version, which is the
-- same as the live one, with only the Fix 154 lines added):
--   money_check_expense_date (new), money_add_entry, money_update_entry,
--   kaarbar_import_expenses, kaarbar_status ('advance_days'),
--   money_position ('paid_in_advance').
-- ============================================================


CREATE OR REPLACE FUNCTION public.money_check_expense_date(p_date date)
 RETURNS void
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF p_date IS NULL THEN
    RAISE EXCEPTION 'Pick a date.';
  END IF;
  -- Fix 154: an expense may be paid in advance, up to 60 days ahead.
  IF p_date > inventory_dhaka_today() + 60 THEN
    RAISE EXCEPTION 'That date is too far ahead. The latest is %.', to_char(inventory_dhaka_today() + 60, 'DD Mon YYYY');
  END IF;
  IF money_start_date() IS NOT NULL AND p_date < money_start_date() THEN
    RAISE EXCEPTION 'The date is before your start date (%). Everything before it is in the opening balances.',
      to_char(money_start_date(), 'DD Mon YYYY');
  END IF;
END;
$function$;

REVOKE ALL ON FUNCTION money_check_expense_date(date) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.money_add_entry(p_type text, p_amount numeric, p_account uuid, p_date date, p_note text DEFAULT NULL::text, p_category uuid DEFAULT NULL::uuid, p_party uuid DEFAULT NULL::uuid, p_supplier uuid DEFAULT NULL::uuid, p_to_account uuid DEFAULT NULL::uuid, p_bill_path text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_acc      money_accounts%ROWTYPE;
  v_to       money_accounts%ROWTYPE;
  v_amount   numeric := round(p_amount, 2);
  v_note     text := NULLIF(btrim(COALESCE(p_note, '')), '');
  v_row      money_movements%ROWTYPE;
  v_pair     uuid;
  v_ids      uuid[] := '{}';
  v_kind     text;
  v_in_id    uuid;
BEGIN
  IF p_type IN ('expense', 'transfer') THEN
    IF NOT money_can_add() THEN
      RAISE EXCEPTION 'Not authorized.';
    END IF;
  ELSIF NOT money_can_view() THEN
    RAISE EXCEPTION 'Not authorized.';
  END IF;
  IF p_type NOT IN ('expense', 'transfer', 'investor_in', 'investor_profit_share', 'investor_capital_back',
                    'owner_withdrawal', 'owner_money_in', 'non_business_in', 'non_business_out',
                    'supplier_payment', 'adjustment') THEN
    RAISE EXCEPTION 'Unknown kind of money entry.';
  END IF;
  IF v_amount IS NULL OR v_amount = 0 OR (p_type <> 'adjustment' AND v_amount < 0) THEN
    RAISE EXCEPTION 'Type an amount above 0.';
  END IF;
  IF abs(v_amount) > 1000000000 THEN
    RAISE EXCEPTION 'That amount is too large.';
  END IF;
  -- Fix 154: only an expense may be dated ahead (paid in advance).
  IF p_type = 'expense' THEN
    PERFORM money_check_expense_date(p_date);
  ELSE
    PERFORM money_check_entry_date(p_date);
  END IF;
  v_acc := money_check_account(p_account);

  IF p_type = 'expense' THEN
    IF p_category IS NULL OR NOT EXISTS (SELECT 1 FROM money_categories WHERE id = p_category AND NOT archived) THEN
      RAISE EXCEPTION 'Pick a category.';
    END IF;
  END IF;
  IF p_type IN ('investor_in', 'investor_profit_share', 'investor_capital_back') THEN
    SELECT kind INTO v_kind FROM parties_payable WHERE id = p_party;
    IF v_kind IS DISTINCT FROM 'investor' THEN
      RAISE EXCEPTION 'Pick the investor.';
    END IF;
  END IF;
  IF p_type = 'supplier_payment' THEN
    IF (p_supplier IS NULL) = (p_party IS NULL) THEN
      RAISE EXCEPTION 'Pick who you paid.';
    END IF;
    IF p_supplier IS NOT NULL AND NOT EXISTS (SELECT 1 FROM suppliers WHERE id = p_supplier) THEN
      RAISE EXCEPTION 'Supplier not found.';
    END IF;
    IF p_party IS NOT NULL AND NOT EXISTS (SELECT 1 FROM parties_payable WHERE id = p_party) THEN
      RAISE EXCEPTION 'Not found.';
    END IF;
  END IF;

  IF p_type = 'transfer' THEN
    v_to := money_check_account(p_to_account);
    IF v_to.id = v_acc.id THEN
      RAISE EXCEPTION 'Pick two different accounts.';
    END IF;
    v_pair := gen_random_uuid();
    INSERT INTO money_movements (entry_date, account_id, amount, type, transfer_id, note, created_by, created_by_username)
    VALUES (p_date, v_acc.id, -v_amount, 'transfer_out', v_pair, v_note, auth.uid(), current_actor_username())
    RETURNING * INTO v_row;
    v_ids := v_ids || v_row.id;
    INSERT INTO money_movements (entry_date, account_id, amount, type, transfer_id, note, created_by, created_by_username)
    VALUES (p_date, v_to.id, v_amount, 'transfer_in', v_pair, v_note, auth.uid(), current_actor_username())
    RETURNING id INTO v_in_id;
    v_ids := v_ids || v_in_id;
    PERFORM write_activity('money.add', 'money', v_pair::text, 'Move money',
      format('Moved %s from %s to %s, %s%s', money_short(v_amount), v_acc.name, v_to.name,
             to_char(p_date, 'DD Mon YYYY'), COALESCE(' · ' || v_note, '')),
      jsonb_build_object('type', 'transfer', 'amount', v_amount, 'from', v_acc.name, 'to', v_to.name, 'date', p_date));
    RETURN jsonb_build_object('ids', to_jsonb(v_ids), 'transfer_id', v_pair);
  END IF;

  INSERT INTO money_movements (entry_date, account_id, amount, type, category_id, party_id, supplier_id,
                               note, bill_path, created_by, created_by_username)
  VALUES (p_date, v_acc.id,
          CASE WHEN p_type = 'adjustment' THEN v_amount ELSE money_type_sign(p_type) * v_amount END,
          p_type,
          CASE WHEN p_type = 'expense' THEN p_category END,
          CASE WHEN p_type IN ('investor_in', 'investor_profit_share', 'investor_capital_back', 'supplier_payment') THEN p_party END,
          CASE WHEN p_type = 'supplier_payment' THEN p_supplier END,
          v_note, NULLIF(btrim(COALESCE(p_bill_path, '')), ''), auth.uid(), current_actor_username())
  RETURNING * INTO v_row;

  PERFORM write_activity('money.add', 'money', v_row.id::text, money_type_label(v_row.type),
    'Added ' || money_entry_text(v_row), to_jsonb(v_row));
  RETURN jsonb_build_object('ids', to_jsonb(ARRAY[v_row.id]));
END;
$function$;

REVOKE ALL ON FUNCTION money_add_entry(text, numeric, uuid, date, text, uuid, uuid, uuid, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION money_add_entry(text, numeric, uuid, date, text, uuid, uuid, uuid, uuid, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.money_update_entry(p_id uuid, p_amount numeric, p_account uuid, p_date date, p_note text DEFAULT NULL::text, p_category uuid DEFAULT NULL::uuid, p_party uuid DEFAULT NULL::uuid, p_supplier uuid DEFAULT NULL::uuid, p_to_account uuid DEFAULT NULL::uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_old     money_movements%ROWTYPE;
  v_new     money_movements%ROWTYPE;
  v_other   money_movements%ROWTYPE;
  v_amount  numeric := round(p_amount, 2);
  v_note    text := NULLIF(btrim(COALESCE(p_note, '')), '');
  v_kind    text;
BEGIN
  IF NOT money_can_view() THEN
    RAISE EXCEPTION 'Not authorized.';
  END IF;
  SELECT * INTO v_old FROM money_movements WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Entry not found.';
  END IF;
  IF v_old.type IN ('opening_balance') THEN
    RAISE EXCEPTION 'Opening balances change only by undoing the opening (Careful actions).';
  END IF;
  IF v_old.type IN ('steadfast_payout_in') THEN
    RAISE EXCEPTION 'Change the account of a payout on the Money page (Steadfast payouts).';
  END IF;
  IF v_old.type = 'lot_payment' THEN
    RAISE EXCEPTION 'Change a lot payment on the lot.';
  END IF;
  IF v_old.type = 'courier_bill_payment' AND v_amount IS DISTINCT FROM abs(v_old.amount) THEN
    RAISE EXCEPTION 'The amount is the Steadfast bill. To change it, delete this payment and record it again on the order.';
  END IF;
  IF money_start_date() IS NOT NULL AND v_old.entry_date < money_start_date() THEN
    RAISE EXCEPTION 'This entry is before your start date and is not part of the books.';
  END IF;
  IF v_amount IS NULL OR v_amount = 0 OR (v_old.type <> 'adjustment' AND v_amount < 0) THEN
    RAISE EXCEPTION 'Type an amount above 0.';
  END IF;
  IF abs(v_amount) > 1000000000 THEN
    RAISE EXCEPTION 'That amount is too large.';
  END IF;
  -- Fix 154: only an expense may be dated ahead (paid in advance). An
  -- entry keeps its kind when edited, so no other kind can get a future date.
  IF v_old.type = 'expense' THEN
    PERFORM money_check_expense_date(p_date);
  ELSE
    PERFORM money_check_entry_date(p_date);
  END IF;
  PERFORM money_check_account(p_account);

  IF v_old.type = 'expense' AND (p_category IS NULL OR NOT EXISTS (SELECT 1 FROM money_categories WHERE id = p_category)) THEN
    RAISE EXCEPTION 'Pick a category.';
  END IF;
  IF v_old.type IN ('investor_in', 'investor_profit_share', 'investor_capital_back') THEN
    SELECT kind INTO v_kind FROM parties_payable WHERE id = p_party;
    IF v_kind IS DISTINCT FROM 'investor' THEN
      RAISE EXCEPTION 'Pick the investor.';
    END IF;
  END IF;
  IF v_old.type = 'supplier_payment' AND (p_supplier IS NULL) = (p_party IS NULL) THEN
    RAISE EXCEPTION 'Pick who you paid.';
  END IF;

  IF v_old.type IN ('transfer_out', 'transfer_in') THEN
    SELECT * INTO v_other FROM money_movements
    WHERE transfer_id = v_old.transfer_id AND id <> v_old.id FOR UPDATE;
    IF p_to_account IS NULL THEN
      p_to_account := v_other.account_id;
    END IF;
    PERFORM money_check_account(p_to_account);
    IF p_to_account = p_account THEN
      RAISE EXCEPTION 'Pick two different accounts.';
    END IF;
    UPDATE money_movements
    SET entry_date = p_date, note = v_note, updated_at = now(), updated_by_username = current_actor_username(),
        account_id = CASE WHEN id = v_old.id THEN p_account ELSE p_to_account END,
        amount = CASE WHEN type = 'transfer_out' THEN -v_amount ELSE v_amount END
    WHERE transfer_id = v_old.transfer_id;
    -- The row that was edited keeps its side: an edit of the "in" row
    -- with account A and "to" B means money came into A from B.
    SELECT * INTO v_new FROM money_movements WHERE id = v_old.id;
    PERFORM write_activity('money.edit', 'money', v_old.transfer_id::text, 'Move money',
      format('Changed a move between accounts: %s → %s', money_entry_text(v_old), money_entry_text(v_new)),
      jsonb_build_object('before', to_jsonb(v_old), 'after', to_jsonb(v_new)));
    RETURN true;
  END IF;

  UPDATE money_movements
  SET entry_date = p_date, account_id = p_account,
      amount = CASE WHEN type = 'adjustment' THEN v_amount ELSE money_type_sign(type) * v_amount END,
      note = v_note,
      category_id = CASE WHEN type = 'expense' THEN p_category END,
      party_id = CASE WHEN type IN ('investor_in', 'investor_profit_share', 'investor_capital_back', 'supplier_payment') THEN p_party END,
      supplier_id = CASE WHEN type = 'supplier_payment' THEN p_supplier END,
      updated_at = now(), updated_by_username = current_actor_username()
  WHERE id = p_id
  RETURNING * INTO v_new;

  PERFORM write_activity('money.edit', 'money', v_old.id::text, money_type_label(v_old.type),
    format('Changed %s → %s', money_entry_text(v_old), money_entry_text(v_new)),
    jsonb_build_object('before', to_jsonb(v_old), 'after', to_jsonb(v_new)));
  RETURN true;
END;
$function$;

REVOKE ALL ON FUNCTION money_update_entry(uuid, numeric, uuid, date, text, uuid, uuid, uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION money_update_entry(uuid, numeric, uuid, date, text, uuid, uuid, uuid, uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.kaarbar_import_expenses(p_rows jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_import   uuid;
  v_row      jsonb;
  v_bill     text;
  v_date     date;
  v_kind     text;
  v_amount   numeric;
  v_acc      money_accounts%ROWTYPE;
  v_cat      uuid;
  v_cat_name text;
  v_party    uuid;
  v_created  uuid[] := '{}';
  v_added    integer := 0;
  v_skipped  integer := 0;
  v_total    numeric := 0;
BEGIN
  PERFORM kaarbar_require(true);
  IF money_start_date() IS NULL THEN
    RAISE EXCEPTION 'Confirm your opening balances in Money first.';
  END IF;
  IF jsonb_typeof(p_rows) IS DISTINCT FROM 'array' OR jsonb_array_length(p_rows) = 0 THEN
    RAISE EXCEPTION 'There is nothing to import.';
  END IF;

  INSERT INTO kaarbar_imports (kind, created_by, created_by_username)
  VALUES ('expenses', auth.uid(), current_actor_username())
  RETURNING id INTO v_import;

  FOR v_row IN SELECT * FROM jsonb_array_elements(p_rows) LOOP
    v_bill := NULLIF(btrim(COALESCE(v_row ->> 'bill_no', '')), '');
    v_date := NULLIF(v_row ->> 'date', '')::date;
    v_kind := v_row ->> 'kind';
    v_amount := round(NULLIF(v_row ->> 'amount', '')::numeric, 2);
    IF v_bill IS NULL THEN
      RAISE EXCEPTION 'A row has no Bill No. Preview the file again.';
    END IF;
    -- Fix 154: an expense may be dated up to 60 days ahead (paid in
    -- advance); a profit share or withdrawal never.
    IF v_date IS NULL OR (v_kind IS DISTINCT FROM 'expense' AND v_date > inventory_dhaka_today()) THEN
      RAISE EXCEPTION 'Bill No % has no date or a future date.', v_bill;
    END IF;
    IF v_kind = 'expense' AND v_date > inventory_dhaka_today() THEN
      PERFORM money_check_expense_date(v_date);
    END IF;
    IF v_amount IS NULL OR v_amount <= 0 OR v_amount > 1000000000 THEN
      RAISE EXCEPTION 'Bill No % has no amount above 0.', v_bill;
    END IF;
    IF v_kind NOT IN ('expense', 'investor_profit_share', 'owner_withdrawal') THEN
      RAISE EXCEPTION 'Bill No % is not an expense.', v_bill;
    END IF;
    IF money_month_locked(v_date) THEN
      RAISE EXCEPTION '% is locked: Bill No % can''t be added. Preview the file again.', to_char(v_date, 'FMMonth YYYY'), v_bill;
    END IF;
    IF EXISTS (SELECT 1 FROM money_movements WHERE kaarbar_bill_no = v_bill) THEN
      v_skipped := v_skipped + 1;
      CONTINUE;
    END IF;
    v_acc := money_check_account(NULLIF(v_row ->> 'account_id', '')::uuid);

    v_cat := NULL;
    v_party := NULL;
    IF v_kind = 'expense' THEN
      v_cat_name := regexp_replace(btrim(COALESCE(v_row ->> 'category', '')), '\s+', ' ', 'g');
      IF v_cat_name = '' THEN
        RAISE EXCEPTION 'Bill No % has no category.', v_bill;
      END IF;
      SELECT id INTO v_cat FROM money_categories
      WHERE kaarbar_name_key(name) = kaarbar_name_key(v_cat_name)
      ORDER BY archived, sort_order LIMIT 1;
      IF v_cat IS NULL THEN
        INSERT INTO money_categories (name, sort_order)
        VALUES (v_cat_name, COALESCE((SELECT max(sort_order) FROM money_categories), 0) + 1)
        RETURNING id INTO v_cat;
        v_created := v_created || v_cat;
      END IF;
    ELSIF v_kind = 'investor_profit_share' THEN
      v_party := NULLIF(v_row ->> 'party_id', '')::uuid;
      IF NOT EXISTS (SELECT 1 FROM parties_payable WHERE id = v_party AND kind = 'investor') THEN
        RAISE EXCEPTION 'Pick the investor for Bill No %.', v_bill;
      END IF;
    END IF;

    INSERT INTO money_movements (entry_date, account_id, amount, type, category_id, party_id, note,
                                 kaarbar_import_id, kaarbar_bill_no, created_by, created_by_username)
    VALUES (v_date, v_acc.id, -v_amount, v_kind, v_cat, v_party,
            NULLIF(COALESCE(v_row ->> 'note', ''), ''),
            v_import, v_bill, auth.uid(), current_actor_username());
    v_added := v_added + 1;
    v_total := v_total + v_amount;
  END LOOP;

  UPDATE kaarbar_imports SET row_count = v_added, total_amount = v_total, created_categories = v_created
  WHERE id = v_import;
  PERFORM write_activity('kaarbar.expenses_imported', 'kaarbar_import', v_import::text, 'Kaarbar expenses',
    format('Imported %s expenses from Kaarbar (%s)%s', v_added, money_short(v_total),
           CASE WHEN v_skipped > 0 THEN format(', %s already on the site skipped', v_skipped) ELSE '' END),
    jsonb_build_object('added', v_added, 'skipped', v_skipped, 'total', v_total,
                       'new_categories', cardinality(v_created)));
  RETURN jsonb_build_object('import_id', v_import, 'added', v_added, 'skipped', v_skipped,
                            'total', v_total, 'new_categories', cardinality(v_created));
END;
$function$;

REVOKE ALL ON FUNCTION kaarbar_import_expenses(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION kaarbar_import_expenses(jsonb) TO authenticated;

CREATE OR REPLACE FUNCTION public.kaarbar_status()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  PERFORM kaarbar_require(false);
  RETURN jsonb_build_object(
    'start_date', money_start_date(),
    'today', inventory_dhaka_today(),
    -- Fix 154: how many days ahead an expense may be dated (absent before).
    'advance_days', 60,
    'locked_months', COALESCE((SELECT jsonb_agg(to_char(month, 'YYYY-MM') ORDER BY month)
                               FROM money_month_locks WHERE locked), '[]'::jsonb),
    'bill_nos', COALESCE((SELECT jsonb_agg(kaarbar_bill_no) FROM money_movements
                          WHERE kaarbar_bill_no IS NOT NULL), '[]'::jsonb),
    'last_customers', kaarbar_last_import('customers'),
    'last_expenses', kaarbar_last_import('expenses'));
END;
$function$;

REVOKE ALL ON FUNCTION kaarbar_status() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION kaarbar_status() TO authenticated;

CREATE OR REPLACE FUNCTION public.money_position()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_start     date := money_start_date();
  v_ts        timestamptz := money_start_ts();
  v_today     date := inventory_dhaka_today();
  v_accounts  jsonb;
  v_acc_sum   numeric;
  v_sf        numeric;
  v_recv      numeric;
  v_adv       numeric;
  v_prev      numeric;
  v_stock     numeric;
  v_goods     numeric;
  v_goods_old numeric;
  v_open_val  numeric;
  v_short     numeric;
  v_give      numeric;
  v_give_inv  numeric;
  v_give_sup  numeric;
  v_give_oth  numeric;
  v_give_cour numeric;
  v_give_wal  numeric;
  v_wal_corr  numeric := 0;
  v_have      numeric;
  v_owe       numeric;
  v_open      jsonb;
  v_parts     jsonb;
  v_outside   numeric := 0;
  v_out_orders numeric := 0;
  v_out_unm   numeric := 0;
  v_rhs       numeric;
  v_diff      numeric;
  v_first     date;
  v_last_ok   date;
  v_sf_reported numeric;
  v_sf_at     timestamptz;
  v_unplaced  jsonb;
  v_corr      numeric := 0;
  v_k         record;
  v_round_sold numeric := 0;
  v_round_lots numeric := 0;
  v_advance   numeric := 0;
BEGIN
  SELECT COALESCE(jsonb_agg(jsonb_build_object('account_id', b.account_id, 'name', b.name, 'kind', b.kind,
                    'archived', b.archived, 'balance', b.balance)), '[]'::jsonb),
         COALESCE(sum(b.balance) FILTER (WHERE b.kind <> 'steadfast'), 0),
         COALESCE(sum(b.balance) FILTER (WHERE b.kind = 'steadfast'), 0)
  INTO v_accounts, v_acc_sum, v_sf
  FROM money_account_balances() b;

  -- Customers (per order: owed − paid; Cancelled / Returned owe nothing),
  -- open orders, and orders whose sale is inside the opening balances.
  WITH per AS (
    SELECT o.id, o.status, o.total, money_order_opening_kind(o.id) AS kind,
           (CASE WHEN o.status IN ('cancelled', 'returned') THEN 0 ELSE o.total END) AS basis,
           COALESCE((SELECT sum(CASE WHEN p.kind = 'refund' THEN -p.amount ELSE p.amount END)
                     FROM order_payments p WHERE p.order_id = o.id), 0) AS paid
    FROM orders o
    WHERE o.source <> 'kaarbar'  -- Batch 74: counted in previous balances
  ), per2 AS (
    SELECT per.*, CASE WHEN per.kind = 'open' THEN money_order_goods_cost(per.id) ELSE 0 END AS goods
    FROM per
  )
  SELECT COALESCE(sum(GREATEST(basis - paid, 0)), 0),
         COALESCE(sum(GREATEST(paid - basis, 0)), 0),
         COALESCE(sum(total) FILTER (WHERE status IN ('pending', 'confirmed', 'shipped') AND kind NOT IN ('sold', 'closed')), 0),
         COALESCE(sum(goods) FILTER (WHERE status IN ('pending', 'confirmed', 'shipped')), 0),
         -- A sale inside the opening that changed later (e.g. returned).
         COALESCE(sum(basis - total) FILTER (WHERE kind = 'sold'), 0)
         -- Goods of an "open" order that never came back to a lot.
         - COALESCE(sum(goods) FILTER (WHERE status IN ('cancelled', 'returned')), 0)
  INTO v_recv, v_adv, v_open_val, v_goods_old, v_out_orders
  FROM per2;

  SELECT COALESCE(sum(amount), 0) INTO v_prev FROM customer_opening_dues;
  v_prev := v_prev - COALESCE((SELECT sum(amount) FROM customer_due_payments), 0);
  -- Batch 50: previous balances corrected later (no money moved).
  v_corr := COALESCE((SELECT sum(amount_change) FROM customer_previous_corrections), 0);
  v_prev := v_prev + v_corr;
  -- Batch 74: old Kaarbar orders are part of the previous balances: an edit
  -- of one (a sale inside the opening that changed) and money received on
  -- one since the start date change them. Both are 0 when converted.
  SELECT * INTO v_k FROM kaarbar_cash_parts();
  v_prev := v_prev + v_k.changed - v_k.paid_since;
  v_out_orders := v_out_orders + v_k.changed;

  -- Fix 99: the two stock totals stay unrounded inside the sums; they are
  -- rounded to the paisa only where they are shown (the return below).
  SELECT COALESCE(sum(qty_remaining * landed_unit_cost_bdt), 0) INTO v_stock FROM lot_items;

  -- Goods on orders not delivered yet, at the lot row's landed cost (the
  -- same value the stock had before they were taken).
  SELECT COALESCE(sum((x.units - x.units_back) * li.landed_unit_cost_bdt), 0) INTO v_goods
  FROM order_item_lots x
  JOIN lot_items li ON li.id = x.lot_item_id
  JOIN orders o ON o.id = x.order_id
  WHERE o.status IN ('pending', 'confirmed', 'shipped');
  v_goods := v_goods + v_goods_old;

  -- Sold without stock: the same cost profit uses for those units.
  SELECT COALESCE(sum(round(s.units * COALESCE(c.unit_cost_bdt, 0) / GREATEST(inventory_item_factor(oi), 1), 2)), 0)
  INTO v_short
  FROM (SELECT order_item_id, sum(units) AS units FROM stock_shortfalls WHERE status = 'open' GROUP BY order_item_id) s
  JOIN order_items oi ON oi.id = s.order_item_id
  JOIN orders o ON o.id = oi.order_id
  LEFT JOIN order_item_costs c ON c.order_item_id = oi.id
  WHERE o.status = 'delivered';

  SELECT COALESCE(sum(owed) FILTER (WHERE kind = 'investor'), 0),
         COALESCE(sum(owed) FILTER (WHERE kind = 'supplier'), 0),
         COALESCE(sum(owed) FILTER (WHERE kind = 'other'), 0),
         COALESCE(sum(owed) FILTER (WHERE kind = 'courier'), 0),
         COALESCE(sum(owed) FILTER (WHERE kind = 'wallet'), 0)
  INTO v_give_inv, v_give_sup, v_give_oth, v_give_cour, v_give_wal
  FROM money_to_give_rows();
  v_give := v_give_inv + v_give_sup + v_give_oth + v_give_cour + v_give_wal;

  v_have := v_acc_sum + v_sf + v_recv + v_prev + v_stock + v_goods;
  v_owe := v_give + v_adv + v_open_val + v_short;

  SELECT current_balance, balance_at INTO v_sf_reported, v_sf_at FROM steadfast_sync_state WHERE id = 1;

  SELECT COALESCE(jsonb_agg(jsonb_build_object('payout_id', p.id, 'paid_at', p.paid_at, 'amount', p.total_amount,
                    'parcels', p.parcel_count) ORDER BY p.paid_at), '[]'::jsonb)
  INTO v_unplaced
  FROM steadfast_payouts p
  WHERE p.total_amount > 0
    AND NOT EXISTS (SELECT 1 FROM money_movements m WHERE m.payout_id = p.id)
    AND (v_start IS NULL OR p.paid_at >= v_ts);

  IF v_start IS NOT NULL THEN
    v_open := money_opening_net_worth();
    v_parts := money_profit_parts_cash(v_start, v_today);
    -- Fix 154: expenses paid in advance. Their money has left the accounts,
    -- but profit counts them only on their own date. These are exactly the
    -- rows money_profit_parts_cash will count later (same table, type,
    -- start date and sign), so the check stays the same before and after.
    SELECT COALESCE(-sum(amount), 0) INTO v_advance
    FROM money_movements
    WHERE type = 'expense' AND entry_date > v_today AND entry_date >= v_start;
    -- Outside profit: sales inside the opening that changed later, and
    -- Steadfast parcels that match no order.
    SELECT COALESCE(sum(l.amount), 0) INTO v_out_unm
    FROM money_ledger l WHERE l.type IN ('steadfast_unmatched', 'steadfast_courier_only');
    v_outside := v_out_orders + v_out_unm;
    -- Batch 60: wallet corrections (Super Admin) change what is owed with
    -- no money moving, like Batch 50's previous-balance corrections.
    v_wal_corr := COALESCE((SELECT sum(amount) FROM store_wallet_entries
                            WHERE kind = 'correction' AND entry_date >= v_start), 0);

    -- Fix 99: paisa rounding. Unit costs are kept to 6 decimals in stock,
    -- but profit books each sold line's cost rounded to the paisa
    -- (inventory_item_costs), and a lot's other costs are shared in whole
    -- paisa. The sub-paisa leftovers are counted here, like an accountant's
    -- rounding account. Only rows whose stored cost agrees with the lots to
    -- within a paisa count, so a real cost mismatch still shows as a
    -- difference.
    -- Sold lines: cost booked in profit minus (what left the lots + the
    -- sold-without-stock part, both as profit and "to give" count them).
    SELECT COALESCE(sum(t.crumb) FILTER (WHERE abs(t.gap) < 0.01), 0) INTO v_round_sold
    FROM (
      SELECT round(COALESCE(c.unit_cost_bdt, 0) * oi.quantity, 2)
             - round(COALESCE(sf.units, 0) * COALESCE(c.unit_cost_bdt, 0) / GREATEST(inventory_item_factor(oi), 1), 2)
             - lx.cost AS crumb,
             COALESCE(c.unit_cost_bdt, 0) * oi.quantity
             - COALESCE(sf.units, 0) * COALESCE(c.unit_cost_bdt, 0) / GREATEST(inventory_item_factor(oi), 1)
             - lx.cost AS gap
      FROM order_items oi
      JOIN orders o ON o.id = oi.order_id
      LEFT JOIN order_item_costs c ON c.order_item_id = oi.id
      JOIN (SELECT x.order_item_id, sum((x.units - x.units_back) * li.landed_unit_cost_bdt) AS cost
            FROM order_item_lots x JOIN lot_items li ON li.id = x.lot_item_id
            GROUP BY x.order_item_id) lx ON lx.order_item_id = oi.id
      LEFT JOIN (SELECT order_item_id, sum(units) AS units FROM stock_shortfalls
                 WHERE status = 'open' GROUP BY order_item_id) sf ON sf.order_item_id = oi.id
      WHERE o.status = 'delivered' AND o.source <> 'kaarbar'
        AND inventory_order_counted_at(o.id, o.status) >= v_ts
    ) t;
    -- Lots: units x stored unit cost minus what the lot row really cost.
    SELECT COALESCE(sum(t.crumb) FILTER (WHERE abs(t.crumb) < 0.01), 0) INTO v_round_lots
    FROM (
      SELECT li.qty * li.landed_unit_cost_bdt
             - CASE WHEN li.buy_value_bdt > 0 THEN li.buy_value_bdt ELSE li.qty * li.unit_price_bdt END
             - (li.alloc_other_paisa + li.alloc_weight_paisa)::numeric / 100 AS crumb
      FROM lot_items li
    ) t;

    v_rhs := (v_open ->> 'total')::numeric + (v_parts ->> 'net_profit')::numeric
             - (v_parts ->> 'profit_share')::numeric - (v_parts ->> 'withdrawals')::numeric
             + (v_parts ->> 'owner_money_in')::numeric + (v_parts ->> 'not_shop_money')::numeric
             + (v_parts ->> 'count_differences')::numeric + v_outside + v_corr - v_wal_corr
             + v_round_sold + v_round_lots;
    v_rhs := v_rhs - v_advance;
    v_diff := round((v_have - v_owe) - v_rhs, 2);

    INSERT INTO money_check_log (check_date, difference, checked_at) VALUES (v_today, v_diff, now())
    ON CONFLICT (check_date) DO UPDATE SET difference = EXCLUDED.difference, checked_at = now();
    -- Batch 58: to the paisa (was ±৳1).
    IF abs(v_diff) > 0.01 THEN
      SELECT max(check_date) INTO v_last_ok FROM money_check_log WHERE abs(difference) < 0.01 AND check_date < v_today;
      SELECT min(check_date) INTO v_first FROM money_check_log
      WHERE abs(difference) >= 0.01 AND (v_last_ok IS NULL OR check_date > v_last_ok);
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'start_date', v_start,
    'accounts', v_accounts,
    'accounts_total', v_acc_sum,
    'with_steadfast', v_sf,
    'steadfast_reported', v_sf_reported,
    'steadfast_reported_at', v_sf_at,
    'unplaced_payouts', v_unplaced,
    'to_receive', v_recv,
    'previous_balances', v_prev,
    'previous_corrections', v_corr,
    'customer_advances', v_adv,
    'stock_value', round(v_stock, 2),
    'goods_on_open_orders', round(v_goods, 2),
    'open_orders_value', v_open_val,
    'sold_without_stock', v_short,
    'to_give', v_give,
    'to_give_investors', v_give_inv,
    'to_give_suppliers', v_give_sup,
    'to_give_others', v_give_oth,
    'to_give_courier', v_give_cour,
    'to_give_wallets', v_give_wal,
    'wallet_corrections', v_wal_corr,
    'have', round(v_have, 2),
    'owe', v_owe,
    'net_worth', round(v_have - v_owe, 2),
    'opening', v_open,
    'since_start', v_parts,
    'outside_orders', v_out_orders,
    'outside_fees', 0,
    'outside_unmatched', v_out_unm,
    'outside', v_outside,
    'expected', round(v_rhs, 2),
    -- Fix 99: paisa rounding inside 'expected' (the Money page shows it).
    'rounding', round(v_round_sold + v_round_lots, 4),
    -- Fix 154: inside 'expected' (the Money page shows it when above 0).
    'paid_in_advance', v_advance,
    'difference', v_diff,
    'balanced', CASE WHEN v_start IS NULL THEN NULL ELSE abs(v_diff) <= 0.01 END,
    'first_wrong', v_first);
END;
$function$;

REVOKE ALL ON FUNCTION money_position() FROM PUBLIC, anon, authenticated;

COMMIT;

-- Check: both columns should say true.
SELECT to_regclass('public.lot_pdf_aliases') IS NOT NULL AS fix153_installed,
       to_regprocedure('public.money_check_expense_date(date)') IS NOT NULL AS fix154_installed;
