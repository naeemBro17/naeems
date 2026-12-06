-- Batch 77: Suppliers tab and Pay supplier (reports/batch-77.txt).
--
-- What already existed and is REUSED (nothing copied):
--   suppliers          (Batch 39) one row per supplier; lots.supplier_id
--                      links every lot to it.
--   money_movements    type 'supplier_payment' with supplier_id is a
--                      supplier payment ("Paid what I owe"). It is money
--                      out of Cash / bKash / Bank, never an expense, so the
--                      Money page balance check and profit treat it exactly
--                      as before.
--   money_lot_owed()   what a lot still owes (landed total − "Paid for this
--                      lot"; 0 for the opening stock and old lots).
--
-- What this adds:
--   suppliers.phone                optional phone.
--   suppliers_overview()           everything the Suppliers tab shows.
--   supplier_add()                 Add supplier (name, country, phone).
--   supplier_set_details()         Set country / phone of a supplier.
--   pay_supplier()                 one supplier payment (money out).
--   delete_supplier_payment()      removes it (type the amount to confirm).
--   lots_country_from_supplier     a new lot with no country gets its
--                                  supplier's country.
-- All new functions: Super Admin only (is_admin()), fixed search_path.
-- No lot price, date, stock or money entry is changed by this file.
-- Paste all of this in the Supabase SQL Editor and Run.
BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Supplier phone
-- ---------------------------------------------------------------------------
ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS phone text;

-- Any lot that still has only a typed supplier name gets its supplier row
-- (Batch 39 already did this; this only catches lots typed since without
-- one). Prices, dates and stock are not touched.
INSERT INTO suppliers (name, country)
SELECT DISTINCT ON (lower(btrim(supplier))) btrim(supplier), country
FROM lots
WHERE btrim(supplier) <> '' AND supplier_id IS NULL
ORDER BY lower(btrim(supplier)), lot_date DESC, created_at DESC
ON CONFLICT ((lower(btrim(name)))) DO NOTHING;

UPDATE lots l SET supplier_id = s.id
FROM suppliers s
WHERE l.supplier_id IS NULL AND btrim(l.supplier) <> '' AND lower(btrim(l.supplier)) = lower(btrim(s.name));

-- ---------------------------------------------------------------------------
-- 2. Countries
-- ---------------------------------------------------------------------------
-- The supplier countries (the Suppliers tab's chips). Bangladesh is in the
-- list because live suppliers already buy there.
CREATE OR REPLACE FUNCTION supplier_country_ok(p_country text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT COALESCE(p_country IN ('Australia', 'USA', 'Canada', 'Korea', 'Japan', 'India', 'UK', 'Bangladesh'), false);
$$;

-- The same country as the lot form writes it ("USA" → "United States").
CREATE OR REPLACE FUNCTION supplier_lot_country(p_country text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT CASE btrim(COALESCE(p_country, ''))
    WHEN 'USA' THEN 'United States'
    WHEN 'UK' THEN 'United Kingdom'
    WHEN 'Korea' THEN 'South Korea'
    ELSE btrim(COALESCE(p_country, ''))
  END;
$$;

-- A new lot with a supplier and no country takes the supplier's country.
-- A country typed on the lot always wins (the lot form keeps it editable).
CREATE OR REPLACE FUNCTION lots_country_from_supplier()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_country text;
BEGIN
  IF NEW.kind <> 'opening' AND NEW.supplier_id IS NOT NULL AND btrim(COALESCE(NEW.country, '')) = '' THEN
    SELECT country INTO v_country FROM suppliers WHERE id = NEW.supplier_id;
    IF supplier_country_ok(v_country) THEN
      NEW.country := supplier_lot_country(v_country);
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS lots_country_from_supplier ON lots;
CREATE TRIGGER lots_country_from_supplier BEFORE INSERT ON lots
  FOR EACH ROW EXECUTE FUNCTION lots_country_from_supplier();

REVOKE ALL ON FUNCTION lots_country_from_supplier() FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. What the Suppliers tab shows
-- ---------------------------------------------------------------------------
-- Per supplier: its lots with what each still owes before any supplier
-- payment (money_lot_owed, the same number "To give" uses), what was owed
-- on the start date, and its supplier payments. The screen pours the
-- payments into the lots oldest first; the totals are the same as
-- money_to_give_rows(), so Home, Money and Suppliers never disagree.
CREATE OR REPLACE FUNCTION suppliers_overview()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_start date := money_start_date();
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'Not authorized.';
  END IF;
  RETURN jsonb_build_object(
    'suppliers', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', s.id,
        'name', s.name,
        'country', s.country,
        'phone', s.phone,
        'opening', COALESCE((SELECT sum(o.amount) FROM money_opening_payables o WHERE o.supplier_id = s.id), 0),
        'lots', COALESCE((
          SELECT jsonb_agg(jsonb_build_object('id', l.id, 'code', l.code, 'lot_date', l.lot_date,
                                              'due', money_lot_owed(l.id), 'landed', money_lot_landed(l.id))
                           ORDER BY l.lot_date, l.code)
          FROM lots l WHERE l.supplier_id = s.id AND l.kind <> 'opening'), '[]'::jsonb),
        'payments', COALESCE((
          SELECT jsonb_agg(jsonb_build_object('id', m.id, 'amount', -m.amount, 'paid_on', m.entry_date,
                                              'account_id', m.account_id, 'account', a.name, 'note', m.note,
                                              'created_at', m.created_at)
                           ORDER BY m.entry_date, m.created_at, m.id)
          FROM money_movements m JOIN money_accounts a ON a.id = m.account_id
          WHERE m.supplier_id = s.id AND m.type = 'supplier_payment'
            AND (v_start IS NULL OR m.entry_date >= v_start)), '[]'::jsonb)
      ) ORDER BY lower(s.name))
      FROM suppliers s), '[]'::jsonb),
    'unlinked', jsonb_build_object(
      'owed', COALESCE((SELECT sum(money_lot_owed(l.id)) FROM lots l WHERE l.supplier_id IS NULL), 0),
      'lots', (SELECT count(*) FROM lots l WHERE l.supplier_id IS NULL AND money_lot_owed(l.id) <> 0))
  );
END;
$$;

REVOKE ALL ON FUNCTION suppliers_overview() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION suppliers_overview() TO authenticated;

-- ---------------------------------------------------------------------------
-- 4. Add supplier / set country
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION supplier_add(p_name text, p_country text, p_phone text DEFAULT NULL)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_id    uuid;
  v_name  text := btrim(COALESCE(p_name, ''));
  v_phone text := NULLIF(btrim(COALESCE(p_phone, '')), '');
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'Not authorized.';
  END IF;
  IF v_name = '' THEN
    RAISE EXCEPTION 'Type the supplier''s name.';
  END IF;
  IF length(v_name) > 120 THEN
    RAISE EXCEPTION 'The supplier''s name is too long.';
  END IF;
  IF NOT supplier_country_ok(p_country) THEN
    RAISE EXCEPTION 'Pick the country.';
  END IF;
  IF v_phone IS NOT NULL AND length(v_phone) > 30 THEN
    RAISE EXCEPTION 'The phone number is too long.';
  END IF;
  IF EXISTS (SELECT 1 FROM suppliers WHERE lower(btrim(name)) = lower(v_name)) THEN
    RAISE EXCEPTION 'A supplier called "%" already exists.', v_name;
  END IF;
  INSERT INTO suppliers (name, country, phone, created_by)
  VALUES (v_name, p_country, v_phone, auth.uid())
  RETURNING id INTO v_id;
  PERFORM write_activity('inventory.supplier_added', 'supplier', v_id::text, v_name,
    format('Added supplier "%s" (%s)', v_name, p_country), jsonb_build_object('country', p_country));
  RETURN v_id;
END;
$$;

REVOKE ALL ON FUNCTION supplier_add(text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION supplier_add(text, text, text) TO authenticated;

-- Country and phone of a supplier. Its lots with no country get it too;
-- a lot that already has a country keeps it.
CREATE OR REPLACE FUNCTION supplier_set_details(p_id uuid, p_country text, p_phone text DEFAULT NULL)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_old   suppliers%ROWTYPE;
  v_phone text := NULLIF(btrim(COALESCE(p_phone, '')), '');
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'Not authorized.';
  END IF;
  SELECT * INTO v_old FROM suppliers WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Supplier not found.';
  END IF;
  IF NOT supplier_country_ok(p_country) THEN
    RAISE EXCEPTION 'Pick the country.';
  END IF;
  IF v_phone IS NOT NULL AND length(v_phone) > 30 THEN
    RAISE EXCEPTION 'The phone number is too long.';
  END IF;
  UPDATE suppliers SET country = p_country, phone = v_phone WHERE id = p_id;
  UPDATE lots SET country = supplier_lot_country(p_country)
  WHERE supplier_id = p_id AND kind <> 'opening' AND btrim(country) = '';
  PERFORM write_activity('inventory.supplier_changed', 'supplier', p_id::text, v_old.name,
    format('Supplier "%s": country %s → %s', v_old.name, COALESCE(NULLIF(v_old.country, ''), 'not set'), p_country),
    jsonb_build_object('before', jsonb_build_object('country', v_old.country, 'phone_set', v_old.phone IS NOT NULL),
                       'after', jsonb_build_object('country', p_country, 'phone_set', v_phone IS NOT NULL)));
  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION supplier_set_details(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION supplier_set_details(uuid, text, text) TO authenticated;

-- ---------------------------------------------------------------------------
-- 5. Pay a supplier / delete a payment
-- ---------------------------------------------------------------------------
-- One supplier payment: money out of the account, written by the same
-- money_add_entry that "Add money → Pay what I owe" uses (same checks: the
-- date, the account, the month lock, the Activity Log). One row, so one
-- transaction. Returns the new entry's id.
CREATE OR REPLACE FUNCTION pay_supplier(p_supplier uuid, p_amount numeric, p_paid_from uuid, p_paid_on date, p_note text DEFAULT NULL)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_answer jsonb;
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'Not authorized.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM suppliers WHERE id = p_supplier) THEN
    RAISE EXCEPTION 'Supplier not found.';
  END IF;
  IF p_amount IS NULL OR p_amount <= 0 THEN
    RAISE EXCEPTION 'Type an amount above 0.';
  END IF;
  IF round(p_amount, 2) <> p_amount THEN
    RAISE EXCEPTION 'Use at most 2 decimals (paisa).';
  END IF;
  v_answer := money_add_entry('supplier_payment', p_amount, p_paid_from, p_paid_on, p_note, NULL, NULL, p_supplier, NULL, NULL);
  RETURN (v_answer -> 'ids' ->> 0)::uuid;
END;
$$;

REVOKE ALL ON FUNCTION pay_supplier(uuid, numeric, uuid, date, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION pay_supplier(uuid, numeric, uuid, date, text) TO authenticated;

-- Removes one supplier payment (type its amount to confirm, like every
-- money entry). The money is back in its account at once and the lots are
-- worked out again from the payments left, so they are exactly as before.
CREATE OR REPLACE FUNCTION delete_supplier_payment(p_id uuid, p_confirm_amount numeric)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'Not authorized.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM money_movements WHERE id = p_id AND type = 'supplier_payment' AND supplier_id IS NOT NULL) THEN
    RAISE EXCEPTION 'Supplier payment not found.';
  END IF;
  RETURN money_delete_entry(p_id, p_confirm_amount);
END;
$$;

REVOKE ALL ON FUNCTION delete_supplier_payment(uuid, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION delete_supplier_payment(uuid, numeric) TO authenticated;

COMMIT;
SELECT 'Batch 77 suppliers ready' AS result;
