-- =====================================================================
-- EMERGENCY ONLY — reverses Fix 74.2b (migration-073-borsha-kaarbar-bill.sql).
-- Do not run unless asked. Puts the number 01811509597 and the note
-- "From Borsha (01811509597): From Kaarbar" back on
-- sathiaktersathi123@gmail.com. One transaction; ends with
-- "Fix 74.2b undone".
-- =====================================================================

BEGIN;

SELECT set_config('request.jwt.claims',
                  json_build_object('sub', (SELECT id FROM profiles WHERE role = 'admin' AND status = 'approved'
                                            ORDER BY created_at LIMIT 1),
                                    'role', 'authenticated', 'aal', 'aal2')::text, true);

DO $undo$
DECLARE
  c_main      constant text := 'asbarsha4@gmail.com';
  c_other     constant text := 'sathiaktersathi123@gmail.com';
  c_phone     constant text := '01811509597';
  c_note      constant text := E'From Borsha (01811509597):\nFrom Kaarbar';
  v_main_id   uuid;
  v_other_id  uuid;
  v_main_key  text;
  v_other_key text;
  v_note_done text := 'left';
  v_money0    jsonb;
  v_dues0     numeric;
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'Stopped: the Super Admin login was not found. Nothing was changed.';
  END IF;

  SELECT u.id INTO v_main_id FROM auth.users u JOIN profiles p ON p.id = u.id
  WHERE lower(u.email) = c_main AND p.role = 'customer';
  SELECT u.id INTO v_other_id FROM auth.users u JOIN profiles p ON p.id = u.id
  WHERE lower(u.email) = c_other AND p.role = 'customer';
  IF v_main_id IS NULL OR v_other_id IS NULL THEN
    RAISE EXCEPTION 'Stopped: one of the two Borsha logins was not found. Nothing was changed.';
  END IF;
  v_main_key := 'p:' || v_main_id;
  v_other_key := 'p:' || v_other_id;
  PERFORM pg_advisory_xact_lock(hashtext('customer_phones'));

  IF NOT EXISTS (SELECT 1 FROM customer_phones WHERE phone_key = c_phone AND customer_key = v_main_key) THEN
    RAISE EXCEPTION 'Stopped: 01811509597 is not on asbarsha4 (nothing to undo). Nothing was changed.';
  END IF;

  v_money0 := customer_money_totals();
  SELECT COALESCE(sum(d.order_due + d.previous_left), 0) INTO v_dues0 FROM money_customer_dues() d;

  UPDATE customer_phones SET customer_key = v_other_key
  WHERE phone_key = c_phone AND customer_key = v_main_key;

  -- The note goes back only if it is exactly the moved note and the second
  -- login has none.
  IF EXISTS (SELECT 1 FROM customer_notes WHERE customer_id = v_main_id AND note = c_note)
     AND NOT EXISTS (SELECT 1 FROM customer_notes WHERE customer_id = v_other_id) THEN
    UPDATE customer_notes SET customer_id = v_other_id, updated_at = now(), updated_by = current_actor_username()
    WHERE customer_id = v_main_id;
    v_note_done := 'moved back';
  END IF;

  IF customer_money_totals() IS DISTINCT FROM v_money0
     OR (SELECT COALESCE(sum(d.order_due + d.previous_left), 0) FROM money_customer_dues() d) IS DISTINCT FROM v_dues0 THEN
    RAISE EXCEPTION 'Stopped: the money numbers would change. Nothing was changed.';
  END IF;

  PERFORM write_activity('customer.number_moved', 'customer', v_other_key, 'Borsha',
    'Number 01811509597 moved back to sathiaktersathi123 (Fix 74.2b undone)',
    jsonb_build_object('phone', c_phone, 'from_login', c_main, 'to_login', c_other, 'note', v_note_done));
END;
$undo$;

COMMIT;

SELECT 'Fix 74.2b undone' AS result;
