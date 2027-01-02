-- ============================================================================
-- Fix 179: one book. Every order works the same way, old or new.
--
-- Run the whole file once in the Supabase SQL Editor. It is safe to run again.
-- The last line must say: Fix 179 is ready.
--
-- What it does:
--   1. The Super Admin can change the date of any order, back to the first
--      one. (Until now no date before the day he counted his stock and cash,
--      13 Nov 2026, was accepted, for any order.)
--   2. An older order can be deleted like any other (Safety Lock open), and
--      what was paid on it before the count can be corrected.
--   3. An older order can't be paid more than it asks (that made the Money
--      check red).
--   4. No order can be deleted while a part of a customer payment
--      ("Payment #12") sits on it.
--
-- What it does NOT do: no order, payment, stock, cost or balance changes when
-- this file runs. Older orders still never touch stock, and money paid
-- before the count is still not counted again as new money: both were inside
-- the count. Order numbers stay as they are. Customers still don't see the
-- older orders.
--
-- Undo: migration-108-fix179-one-book-undo.sql
-- ============================================================================

BEGIN;

DO $$
BEGIN
  IF to_regclass('public.kaarbar_bills') IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'kaarbar_covered_by_customer')
     OR NOT EXISTS (SELECT 1 FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'customer_receive_payment') THEN
    RAISE EXCEPTION 'Fix 179 stopped, nothing was changed: an earlier update (migration-070 or 092) is missing.';
  END IF;
END $$;

-- Every customer's figure, to compare at the end.
CREATE TEMP TABLE fix179_before ON COMMIT DROP AS SELECT * FROM kaarbar_covered_by_customer();

-- What was paid on the order before the count, once it was corrected here.
-- NULL = as the receipt said (bill_total / paid_amount, which stay as the
-- record of the old receipt).
ALTER TABLE kaarbar_bills ADD COLUMN IF NOT EXISTS paid_before numeric;

-- ---------------------------------------------------------------------------
-- 1. Helpers
-- ---------------------------------------------------------------------------

-- Changes what a customer owed on the day of the count, by p_change (no money
-- moves). The Money check already reads these rows on both sides.
CREATE OR REPLACE FUNCTION old_order_shift_due(p_customer_key text, p_change numeric, p_note text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_change numeric := round(p_change, 2);
  v_pk     text;
  v_left   numeric;
BEGIN
  IF COALESCE(v_change, 0) = 0 THEN
    RETURN;
  END IF;
  -- The number that already holds this customer's figures, else the main one.
  SELECT x.phone_key INTO v_pk
  FROM (SELECT phone_key FROM customer_opening_dues
        UNION SELECT phone_key FROM customer_previous_corrections
        UNION SELECT phone_key FROM customer_due_payments) x
  WHERE money_customer_key_for_phone(x.phone_key) = p_customer_key
  ORDER BY money_previous_left(x.phone_key) DESC, x.phone_key
  LIMIT 1;
  IF v_pk IS NULL THEN
    SELECT k.pk INTO v_pk
    FROM (SELECT customer_main_phone_key(p_customer_key) AS pk
          UNION ALL
          SELECT bd_phone_key(o.customer_phone) FROM order_customer_keys() c JOIN orders o ON o.id = c.order_id
          WHERE c.customer_key = p_customer_key) k
    WHERE k.pk IS NOT NULL AND money_customer_key_for_phone(k.pk) = p_customer_key
    LIMIT 1;
  END IF;
  IF v_pk IS NULL THEN
    RAISE EXCEPTION 'This customer has no phone number. Add one on the customer''s profile, then try again.';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('previous_balance:' || v_pk));
  v_left := round(money_previous_left(v_pk), 2);
  INSERT INTO customer_previous_corrections (phone_key, amount_change, old_amount, new_amount, note, created_by, created_by_username)
  VALUES (v_pk, v_change, v_left, GREATEST(v_left + v_change, 0), p_note, auth.uid(), current_actor_username());
END;
$$;
REVOKE ALL ON FUNCTION old_order_shift_due(text, numeric, text) FROM PUBLIC, anon, authenticated;

-- What was paid on an older order before the count, as its payments say now.
CREATE OR REPLACE FUNCTION old_order_paid_before(p_order_id uuid)
RETURNS numeric
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(sum(CASE WHEN p.kind = 'refund' THEN -p.amount ELSE p.amount END), 0)
  FROM order_payments p
  WHERE p.order_id = p_order_id AND p.source <> 'previous_payment'
    AND (p.source = 'kaarbar_bill' OR (money_start_ts() IS NOT NULL AND p.paid_at < money_start_ts()));
$$;
REVOKE ALL ON FUNCTION old_order_paid_before(uuid) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. What a customer's older orders still asked on the day of the count:
--    the same sum as before, with the corrected figure where there is one.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION kaarbar_covered_by_customer()
RETURNS TABLE(customer_key text, covered numeric)
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT k.customer_key,
         sum(b.bill_total - COALESCE(b.paid_before, LEAST(COALESCE(b.paid_amount, b.bill_total), b.bill_total)) - COALESCE(pp.parts, 0))
  FROM kaarbar_bills b
  JOIN order_customer_keys() k ON k.order_id = b.order_id
  LEFT JOIN (SELECT p.order_id, sum(p.amount) AS parts FROM order_payments p
             WHERE p.due_payment_id IS NOT NULL GROUP BY p.order_id) pp ON pp.order_id = b.order_id
  GROUP BY k.customer_key;
$$;
REVOKE ALL ON FUNCTION kaarbar_covered_by_customer() FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. Guards
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION kaarbar_order_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.source = 'kaarbar' AND COALESCE(current_setting('app.kaarbar_convert', true), '') <> 'on' THEN
      RAISE EXCEPTION 'Use New order to make an order.';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    -- Fix 179: admin_delete_orders (Safety Lock) settles the due first.
    IF OLD.source = 'kaarbar' AND COALESCE(current_setting('app.kaarbar_remove', true), '') <> 'on' THEN
      RAISE EXCEPTION 'Delete this order from its own page.';
    END IF;
    RETURN OLD;
  END IF;
  IF NEW.source IS DISTINCT FROM OLD.source AND (OLD.source = 'kaarbar' OR NEW.source = 'kaarbar') THEN
    RAISE EXCEPTION 'Where this order came from can''t be changed.';
  END IF;
  IF OLD.source = 'kaarbar' THEN
    IF NEW.status IS DISTINCT FROM OLD.status OR NEW.stock_released IS DISTINCT FROM OLD.stock_released THEN
      RAISE EXCEPTION 'This order is from before you counted your stock, so it stays Delivered. If it is wrong, edit it or delete it.';
    END IF;
    IF NEW.steadfast_consignment_id IS DISTINCT FROM OLD.steadfast_consignment_id THEN
      RAISE EXCEPTION 'This order was delivered long ago, so it can''t be booked on Steadfast.';
    END IF;
    IF NEW.customer_id IS DISTINCT FROM OLD.customer_id OR NEW.admin_customer_id IS DISTINCT FROM OLD.admin_customer_id
       OR NEW.customer_phone IS DISTINCT FROM OLD.customer_phone THEN
      RAISE EXCEPTION 'This older order stays with its customer. To join two customers, use Merge with another customer.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

-- The payment an older order came with can now be corrected by the Super
-- Admin. A share of a balance payment still can't: that payment is changed
-- where it was recorded.
CREATE OR REPLACE FUNCTION kaarbar_payment_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF OLD.source NOT IN ('kaarbar_bill', 'previous_payment')
     OR COALESCE(current_setting('app.kaarbar_remove', true), '') = 'on'
     OR COALESCE(current_setting('app.kaarbar_shares', true), '') = 'on' THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  IF TG_OP = 'DELETE'
     AND (NOT EXISTS (SELECT 1 FROM orders o WHERE o.id = OLD.order_id)
          OR (OLD.due_payment_id IS NOT NULL
              AND NOT EXISTS (SELECT 1 FROM customer_due_payments d WHERE d.id = OLD.due_payment_id))) THEN
    RETURN OLD;
  END IF;
  IF OLD.source = 'kaarbar_bill' AND is_admin() THEN
    IF TG_OP = 'DELETE' THEN
      RETURN OLD;
    END IF;
    IF NEW.order_id IS DISTINCT FROM OLD.order_id OR NEW.source IS DISTINCT FROM OLD.source OR NEW.kind IS DISTINCT FROM OLD.kind THEN
      RAISE EXCEPTION 'Only the amount, the method, the date and the note of this payment can change.';
    END IF;
    IF money_start_ts() IS NOT NULL AND NEW.paid_at >= money_start_ts() THEN
      RAISE EXCEPTION 'This payment was inside your cash count of %. Pick an earlier date. For money that came later, use Add payment.',
        to_char(money_start_date(), 'FMDD Mon YYYY');
    END IF;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'This is a share of a balance payment. Change that payment on the customer''s profile.';
END;
$$;

-- An older order can't be paid more than it asks. Extra money belongs in the
-- customer's wallet (Receive payment does that by itself).
CREATE OR REPLACE FUNCTION old_order_payment_limit()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_total numeric;
  v_other numeric;
BEGIN
  IF COALESCE(current_setting('app.kaarbar_convert', true), '') = 'on'
     OR COALESCE(current_setting('app.kaarbar_shares', true), '') = 'on'
     OR COALESCE(current_setting('app.kaarbar_remove', true), '') = 'on' THEN
    RETURN NEW;
  END IF;
  SELECT o.total INTO v_total FROM orders o WHERE o.id = NEW.order_id AND o.source = 'kaarbar';
  IF NOT FOUND OR NEW.kind <> 'payment' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.amount <= OLD.amount THEN
    RETURN NEW;
  END IF;
  SELECT COALESCE(sum(CASE WHEN p.kind = 'refund' THEN -p.amount ELSE p.amount END), 0) INTO v_other
  FROM order_payments p WHERE p.order_id = NEW.order_id AND p.id <> NEW.id;
  IF v_other + NEW.amount > v_total + 0.005 THEN
    RAISE EXCEPTION 'This order has only % left to pay. For more, use Receive payment on the customer''s page: the rest goes to the next order or the wallet.',
      money_short(GREATEST(v_total - v_other, 0));
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION old_order_payment_limit() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS old_order_payment_limit ON order_payments;
CREATE TRIGGER old_order_payment_limit
  BEFORE INSERT OR UPDATE ON order_payments
  FOR EACH ROW EXECUTE FUNCTION old_order_payment_limit();

-- When what was paid before the count changes, the customer's figure on the
-- day of the count follows. So the order, the customer's total due and the
-- Money check keep saying the same thing.
CREATE OR REPLACE FUNCTION old_order_payment_changed()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order uuid := COALESCE(NEW.order_id, OLD.order_id);
  v_b     kaarbar_bills%ROWTYPE;
  v_no    text;
  v_was   numeric;
  v_now   numeric;
  v_key   text;
BEGIN
  IF COALESCE(current_setting('app.kaarbar_convert', true), '') = 'on'
     OR COALESCE(current_setting('app.kaarbar_shares', true), '') = 'on'
     OR COALESCE(current_setting('app.kaarbar_remove', true), '') = 'on' THEN
    RETURN NULL;
  END IF;
  SELECT o.order_number INTO v_no FROM orders o WHERE o.id = v_order AND o.source = 'kaarbar';
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  SELECT * INTO v_b FROM kaarbar_bills b WHERE b.order_id = v_order FOR UPDATE;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  v_was := COALESCE(v_b.paid_before, LEAST(COALESCE(v_b.paid_amount, v_b.bill_total), v_b.bill_total));
  v_now := old_order_paid_before(v_order);
  IF v_now = v_was THEN
    RETURN NULL;
  END IF;
  SELECT k.customer_key INTO v_key FROM order_customer_keys() k WHERE k.order_id = v_order;
  PERFORM old_order_shift_due(v_key, v_was - v_now,
    format('%s: paid before the count changed from %s to %s', v_no, money_short(v_was), money_short(v_now)));
  UPDATE kaarbar_bills SET paid_before = v_now WHERE id = v_b.id;
  PERFORM kaarbar_apply_due_payments(v_key);
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION old_order_payment_changed() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS old_order_payment_changed ON order_payments;
CREATE TRIGGER old_order_payment_changed
  AFTER INSERT OR UPDATE OR DELETE ON order_payments
  FOR EACH ROW EXECUTE FUNCTION old_order_payment_changed();

-- ---------------------------------------------------------------------------
-- 4. The date of any order (Edit order, Super Admin)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION admin_set_order_date(p_order_id uuid, p_date date)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_old   timestamptz;
  v_src   text;
  v_start date := money_start_date();
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'Only the Super Admin can set the order date.';
  END IF;
  SELECT created_at, source INTO v_old, v_src FROM orders WHERE id = p_order_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order not found.';
  END IF;
  IF p_date IS NULL THEN
    RAISE EXCEPTION 'Pick the date.';
  END IF;
  IF money_dhaka_date(v_old) <> p_date THEN
    IF p_date > inventory_dhaka_today() THEN
      RAISE EXCEPTION 'The date can''t be in the future.';
    END IF;
    IF p_date < DATE '2020-01-01' THEN
      RAISE EXCEPTION 'Check the year.';
    END IF;
    -- Fix 179: any day, on the order's own side of the count. What was sold
    -- before the count was already missing from the shelf, and what was sold
    -- after it took its goods from a lot: crossing would count it twice, or
    -- not at all.
    IF v_start IS NOT NULL AND money_dhaka_date(v_old) < v_start AND p_date >= v_start THEN
      RAISE EXCEPTION 'You counted your stock and cash on %, and this order is from before that. Its date can be any day up to %.',
        to_char(v_start, 'FMDD Mon YYYY'), to_char(v_start - 1, 'FMDD Mon YYYY');
    END IF;
    IF v_start IS NOT NULL AND money_dhaka_date(v_old) >= v_start AND p_date < v_start THEN
      RAISE EXCEPTION 'You counted your stock and cash on %, and this order came after that. Its date can be any day from % on.',
        to_char(v_start, 'FMDD Mon YYYY'), to_char(v_start, 'FMDD Mon YYYY');
    END IF;
    PERFORM money_lock_refuse(p_date, 'an order');
    IF v_src = 'kaarbar' THEN
      -- The payment it came with moves along, when it has the order's day.
      PERFORM set_config('app.kaarbar_remove', 'on', true);
      UPDATE order_payments SET paid_at = (p_date + time '12:00') AT TIME ZONE 'Asia/Dhaka'
      WHERE order_id = p_order_id AND source = 'kaarbar_bill' AND money_dhaka_date(paid_at) = money_dhaka_date(v_old);
      PERFORM set_config('app.kaarbar_remove', '', true);
      UPDATE kaarbar_bills SET bill_date = p_date WHERE order_id = p_order_id;
    END IF;
    PERFORM admin_order_date_apply(p_order_id, p_date);
  END IF;
  RETURN jsonb_build_object('created_at', (SELECT created_at FROM orders WHERE id = p_order_id));
END;
$$;
REVOKE ALL ON FUNCTION admin_set_order_date(uuid, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION admin_set_order_date(uuid, date) TO authenticated;

-- ---------------------------------------------------------------------------
-- 5. Deleting
-- ---------------------------------------------------------------------------

-- An older order is going: what it still asked on the day of the count goes
-- from the customer's figure too, so it doesn't stay behind as a debt with
-- no order.
CREATE OR REPLACE FUNCTION old_order_remove(p_order_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_b    kaarbar_bills%ROWTYPE;
  v_no   text;
  v_key  text;
  v_debt numeric := 0;
  v_was  text := COALESCE(current_setting('app.kaarbar_remove', true), '');
BEGIN
  SELECT o.order_number INTO v_no FROM orders o WHERE o.id = p_order_id AND o.source = 'kaarbar';
  IF NOT FOUND THEN
    RETURN;
  END IF;
  SELECT k.customer_key INTO v_key FROM order_customer_keys() k WHERE k.order_id = p_order_id;
  SELECT * INTO v_b FROM kaarbar_bills b WHERE b.order_id = p_order_id FOR UPDATE;
  IF FOUND THEN
    v_debt := v_b.bill_total - COALESCE(v_b.paid_before, LEAST(COALESCE(v_b.paid_amount, v_b.bill_total), v_b.bill_total));
    PERFORM old_order_shift_due(v_key, -v_debt, format('%s deleted: it still asked %s', v_no, money_short(v_debt)));
  END IF;
  PERFORM set_config('app.kaarbar_remove', 'on', true);
  DELETE FROM order_status_history h WHERE h.order_id = p_order_id;
  DELETE FROM order_items oi WHERE oi.order_id = p_order_id;
  DELETE FROM orders o WHERE o.id = p_order_id;
  -- The old receipt goes too, so it can never come back as an order.
  DELETE FROM kaarbar_bills b WHERE b.id = v_b.id;
  PERFORM set_config('app.kaarbar_remove', v_was, true);
  PERFORM kaarbar_apply_due_payments(v_key);
END;
$$;
REVOKE ALL ON FUNCTION old_order_remove(uuid) FROM PUBLIC, anon, authenticated;

-- admin_delete_orders is changed in place: everything else in it stays as it
-- is on the live shop.
DO $patch$
DECLARE
  v_def text := replace(pg_get_functiondef('admin_delete_orders(uuid[])'::regprocedure), chr(13), '');
  v_a   text := $a$    IF v_order.status IN ('delivered', 'returned') THEN
      SELECT COALESCE(jsonb_agg($a$;
  v_b   text := $b$    DELETE FROM order_status_history h WHERE h.order_id = v_id;
    DELETE FROM order_items oi WHERE oi.order_id = v_id;
    DELETE FROM orders o WHERE o.id = v_id;
$b$;
BEGIN
  IF position('old_order_remove' IN v_def) > 0 THEN
    RETURN;
  END IF;
  IF (length(v_def) - length(replace(v_def, v_a, ''))) / length(v_a) <> 1
     OR (length(v_def) - length(replace(v_def, v_b, ''))) / length(v_b) <> 1 THEN
    RAISE EXCEPTION 'Fix 179 stopped, nothing was changed: admin_delete_orders is not the version this file expects.';
  END IF;
  v_def := replace(v_def, v_a, $a$    -- Fix 179: a part of a customer payment would vanish with the order.
    IF EXISTS (SELECT 1 FROM order_payments p WHERE p.order_id = v_id AND p.customer_payment_id IS NOT NULL) THEN
      order_id := v_id; order_number := v_order.order_number; deleted := false;
      reason := format('Payment #%s is partly on this order. Delete that payment on the customer''s page first.',
        (SELECT min(c.number) FROM order_payments p JOIN customer_payments c ON c.id = p.customer_payment_id WHERE p.order_id = v_id));
      RETURN NEXT;
      CONTINUE;
    END IF;

$a$ || v_a);
  v_def := replace(v_def, v_b, $b$    IF v_order.source = 'kaarbar' THEN
      PERFORM old_order_remove(v_id);  -- Fix 179
    ELSE
      DELETE FROM order_status_history h WHERE h.order_id = v_id;
      DELETE FROM order_items oi WHERE oi.order_id = v_id;
      DELETE FROM orders o WHERE o.id = v_id;
    END IF;
$b$);
  EXECUTE v_def;
END $patch$;

-- Nothing may have moved by running this file.
DO $$
BEGIN
  IF EXISTS ((SELECT * FROM kaarbar_covered_by_customer() EXCEPT SELECT * FROM fix179_before)
             UNION ALL
             (SELECT * FROM fix179_before EXCEPT SELECT * FROM kaarbar_covered_by_customer())) THEN
    RAISE EXCEPTION 'Fix 179 stopped, nothing was changed: a customer''s figure would have moved.';
  END IF;
END $$;

COMMIT;

SELECT 'Fix 179 is ready. Older orders: '
       || (SELECT count(*) FROM orders WHERE source = 'kaarbar')
       || ', all orders: ' || (SELECT count(*) FROM orders)
       || ', first order: ' || (SELECT order_number || ' on ' || to_char(created_at AT TIME ZONE 'Asia/Dhaka', 'FMDD Mon YYYY')
                                FROM orders ORDER BY created_at, order_number LIMIT 1) AS result;
