-- Undo of Fix 179 (migration-108). Run the whole file once.
-- It stops, changing nothing, if a payment from before the count was already
-- corrected with Fix 179: the old version can't read those corrections.
-- Orders already deleted or moved to another date stay as they are.
BEGIN;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'kaarbar_bills' AND column_name = 'paid_before')
     AND (SELECT count(*) FROM kaarbar_bills b WHERE to_jsonb(b) ->> 'paid_before' IS NOT NULL) > 0 THEN
    RAISE EXCEPTION 'Undo stopped, nothing was changed: some payments were already corrected with Fix 179.';
  END IF;
END $$;
DROP TRIGGER IF EXISTS old_order_payment_limit ON order_payments;
DROP TRIGGER IF EXISTS old_order_payment_changed ON order_payments;
CREATE OR REPLACE FUNCTION kaarbar_covered_by_customer()
RETURNS TABLE(customer_key text, covered numeric)
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT k.customer_key,
         sum(b.bill_total - LEAST(COALESCE(b.paid_amount, b.bill_total), b.bill_total) - COALESCE(pp.parts, 0))
  FROM kaarbar_bills b
  JOIN order_customer_keys() k ON k.order_id = b.order_id
  LEFT JOIN (SELECT p.order_id, sum(p.amount) AS parts FROM order_payments p
             WHERE p.due_payment_id IS NOT NULL GROUP BY p.order_id) pp ON pp.order_id = b.order_id
  GROUP BY k.customer_key;
$$;

CREATE OR REPLACE FUNCTION kaarbar_order_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.source = 'kaarbar' AND COALESCE(current_setting('app.kaarbar_convert', true), '') <> 'on' THEN
      RAISE EXCEPTION 'Kaarbar orders are made only from merged Kaarbar bills.';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF OLD.source = 'kaarbar' AND COALESCE(current_setting('app.kaarbar_remove', true), '') <> 'on' THEN
      RAISE EXCEPTION 'Use Undo merge on the customer to remove old Kaarbar bills.';
    END IF;
    RETURN OLD;
  END IF;
  IF NEW.source IS DISTINCT FROM OLD.source AND (OLD.source = 'kaarbar' OR NEW.source = 'kaarbar') THEN
    RAISE EXCEPTION 'The source of an old Kaarbar order can''t change, and no order can become one.';
  END IF;
  IF OLD.source = 'kaarbar' THEN
    IF NEW.status IS DISTINCT FROM OLD.status OR NEW.stock_released IS DISTINCT FROM OLD.stock_released THEN
      RAISE EXCEPTION 'Old Kaarbar orders stay Delivered.';
    END IF;
    IF NEW.steadfast_consignment_id IS DISTINCT FROM OLD.steadfast_consignment_id THEN
      RAISE EXCEPTION 'Old Kaarbar orders can''t be booked on Steadfast.';
    END IF;
    IF NEW.customer_id IS DISTINCT FROM OLD.customer_id OR NEW.admin_customer_id IS DISTINCT FROM OLD.admin_customer_id
       OR NEW.customer_phone IS DISTINCT FROM OLD.customer_phone THEN
      RAISE EXCEPTION 'An old Kaarbar order stays with its customer. Use Undo merge on the customer to remove it.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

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
  RAISE EXCEPTION 'This payment comes from the old Kaarbar bill or a previous-balance payment, so it can''t be changed here.';
END;
$$;

CREATE OR REPLACE FUNCTION admin_set_order_date(p_order_id uuid, p_date date)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_old timestamptz;
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'Only the Super Admin can set the order date.';
  END IF;
  SELECT created_at INTO v_old FROM orders WHERE id = p_order_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order not found.';
  END IF;
  IF money_dhaka_date(v_old) <> p_date THEN
    PERFORM order_date_refuse(p_date, 'an order');
    PERFORM admin_order_date_apply(p_order_id, p_date);
  END IF;
  RETURN jsonb_build_object('created_at', (SELECT created_at FROM orders WHERE id = p_order_id));
END;
$$;

DO $patch$
DECLARE
  v_def text := replace(pg_get_functiondef('admin_delete_orders(uuid[])'::regprocedure), chr(13), '');
BEGIN
  IF position('old_order_remove' IN v_def) > 0 THEN
    v_def := replace(v_def, $a$    -- Fix 179: a part of a customer payment would vanish with the order.
    IF EXISTS (SELECT 1 FROM order_payments p WHERE p.order_id = v_id AND p.customer_payment_id IS NOT NULL) THEN
      order_id := v_id; order_number := v_order.order_number; deleted := false;
      reason := format('Payment #%s is partly on this order. Delete that payment on the customer''s page first.',
        (SELECT min(c.number) FROM order_payments p JOIN customer_payments c ON c.id = p.customer_payment_id WHERE p.order_id = v_id));
      RETURN NEXT;
      CONTINUE;
    END IF;

$a$, '');
    v_def := replace(v_def, $b$    IF v_order.source = 'kaarbar' THEN
      PERFORM old_order_remove(v_id);  -- Fix 179
    ELSE
      DELETE FROM order_status_history h WHERE h.order_id = v_id;
      DELETE FROM order_items oi WHERE oi.order_id = v_id;
      DELETE FROM orders o WHERE o.id = v_id;
    END IF;
$b$, $c$    DELETE FROM order_status_history h WHERE h.order_id = v_id;
    DELETE FROM order_items oi WHERE oi.order_id = v_id;
    DELETE FROM orders o WHERE o.id = v_id;
$c$);
    EXECUTE v_def;
  END IF;
END $patch$;
DROP FUNCTION IF EXISTS old_order_remove(uuid);
DROP FUNCTION IF EXISTS old_order_payment_changed();
DROP FUNCTION IF EXISTS old_order_payment_limit();
DROP FUNCTION IF EXISTS old_order_paid_before(uuid);
DROP FUNCTION IF EXISTS old_order_shift_due(text, numeric, text);
ALTER TABLE kaarbar_bills DROP COLUMN IF EXISTS paid_before;
COMMIT;
SELECT 'Fix 179 is undone.' AS result;
