-- Fix 95: Rename a supplier (reports/fix-95.txt).
--
-- Lots point at their supplier by id (lots.supplier_id), and also keep the
-- name as text (lots.supplier) for the lot screens. Renaming changes both in
-- one transaction, so old lots show the new name at once. No other table
-- stores a supplier's name (money_movements / money_ledger /
-- money_opening_payables use supplier_id only).
--
-- Different from the Batch 45 inventory_rename_supplier (kept as it is): this
-- one renames ONE supplier by id, refuses a name another supplier already
-- has (never merges two suppliers), and is Super Admin only (is_admin(), as
-- every Batch 77 supplier function).
-- Only the name changes: no lot price, date, stock, payment or balance.
-- Paste all of this in the Supabase SQL Editor and Run.
BEGIN;

CREATE OR REPLACE FUNCTION supplier_rename(p_id uuid, p_name text)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_old  suppliers%ROWTYPE;
  v_new  text := btrim(COALESCE(p_name, ''));
  v_lots integer;
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'Not authorized.';
  END IF;
  IF v_new = '' THEN
    RAISE EXCEPTION 'Type the supplier''s name.';
  END IF;
  IF length(v_new) > 120 THEN
    RAISE EXCEPTION 'The supplier''s name is too long.';
  END IF;
  SELECT * INTO v_old FROM suppliers WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Supplier not found.';
  END IF;
  IF EXISTS (SELECT 1 FROM suppliers WHERE id <> p_id AND lower(btrim(name)) = lower(v_new)) THEN
    RAISE EXCEPTION 'A supplier with this name already exists';
  END IF;
  IF v_old.name = v_new THEN
    RETURN 0;
  END IF;
  UPDATE suppliers SET name = v_new WHERE id = p_id;
  -- Only the name text: supplier_id, dates and money stay, so the money
  -- lock (zz_money_lock) lets it through for locked months too.
  UPDATE lots SET supplier = v_new, updated_at = now()
  WHERE supplier_id = p_id AND supplier IS DISTINCT FROM v_new;
  GET DIAGNOSTICS v_lots = ROW_COUNT;
  PERFORM write_activity('inventory.supplier_renamed', 'supplier', p_id::text, v_new,
    format('Renamed supplier "%s" to "%s" (%s lots)', v_old.name, v_new, v_lots),
    jsonb_build_object('from', v_old.name, 'to', v_new, 'lots', v_lots));
  RETURN v_lots;
END;
$$;

REVOKE ALL ON FUNCTION supplier_rename(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION supplier_rename(uuid, text) TO authenticated;

COMMIT;
SELECT 'Fix 95 supplier rename ready' AS result;
