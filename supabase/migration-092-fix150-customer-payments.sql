-- Fix 150: one payment, spread over the customer's oldest unpaid orders.
--
-- Until now "Receive payment" on a customer page put one payment on ONE
-- order. Customers pay one lump sum for several orders (Mursalin Alam paid
-- ৳5,000 for many SS and NM- orders). Now:
--
--   * customer_payments: the "Payment #N" header (what the customer handed
--     over, how, when). It holds NO money of its own.
--   * Each part of it is an ordinary order payment (order_payments, source
--     'manual', same method and date, note "Part of Payment #N") with
--     customer_payment_id pointing at the header. Because they are ordinary
--     order payments, the Money page counts the money once, in the right
--     account, exactly like a payment typed on an order today.
--   * customer_receive_payment(): pays the oldest due orders first (website
--     and old Kaarbar orders), or the orders Naeem chose. Money above
--     everything due goes on the customer's newest WEBSITE order, and the
--     existing wallet sync moves it into the customer's wallet (the same
--     way an over-payment does today). Never on an old Kaarbar order: the
--     Money check counts an over-payment on one of those wrongly (see
--     reports/fix-150.txt).
--   * customer_delete_payment(): undoes the whole payment in one step. It
--     removes the parts one at a time, so the Fix 147 guard checks each one:
--     if the wallet part was already used or taken out, nothing changes.
--   * admin_delete_order_payment / admin_update_order_payment refuse to
--     change one part alone (it would leave the payment unbalanced).
--     Nothing else in them changes.
--
-- Not touched: previous-balance payments (money_add_due_payment, the
-- Batch 74 spreading), money_ledger, money_position(), profit, stock,
-- lots, Inventory mode, the wallet "Use wallet" button.
--
-- One transaction, safe to run twice.
-- Undo: migration-092-fix150-customer-payments-undo.sql
BEGIN;

-- ---------------------------------------------------------------------------
-- 1. The header table
-- ---------------------------------------------------------------------------
CREATE SEQUENCE IF NOT EXISTS public.customer_payment_number_seq;

CREATE TABLE IF NOT EXISTS public.customer_payments (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  number              integer NOT NULL UNIQUE DEFAULT nextval('public.customer_payment_number_seq'),
  customer_key        text NOT NULL,
  amount              numeric(12,2) NOT NULL CHECK (amount > 0),
  method              text NOT NULL,
  paid_at             timestamptz NOT NULL,
  note                text,
  mode                text NOT NULL CHECK (mode IN ('oldest', 'chosen')),
  created_at          timestamptz NOT NULL DEFAULT now(),
  created_by          uuid,
  created_by_username text
);
ALTER SEQUENCE public.customer_payment_number_seq OWNED BY public.customer_payments.number;
CREATE INDEX IF NOT EXISTS idx_customer_payments_customer ON public.customer_payments (customer_key);

ALTER TABLE public.customer_payments ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS customer_payments_staff_read ON public.customer_payments;
-- Same rule as the order payments they are made of (order_payments_staff_read).
CREATE POLICY customer_payments_staff_read ON public.customer_payments
  FOR SELECT TO authenticated USING (staff_can('view_orders'));
-- Written only through the functions below.
REVOKE ALL ON public.customer_payments FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.customer_payments TO authenticated;
GRANT ALL ON public.customer_payments TO service_role;
REVOKE ALL ON SEQUENCE public.customer_payment_number_seq FROM PUBLIC, anon, authenticated;
GRANT ALL ON SEQUENCE public.customer_payment_number_seq TO service_role;

-- ---------------------------------------------------------------------------
-- 2. Each part is an ordinary order payment that points at its header
-- ---------------------------------------------------------------------------
ALTER TABLE public.order_payments ADD COLUMN IF NOT EXISTS customer_payment_id uuid
  REFERENCES public.customer_payments(id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS idx_order_payments_customer_payment
  ON public.order_payments (customer_payment_id) WHERE customer_payment_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 3. Receive one payment and spread it
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.customer_receive_payment(
  p_customer_key text,
  p_amount numeric,
  p_method text,
  p_paid_at timestamptz,
  p_note text,
  p_allocations jsonb DEFAULT NULL)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_amount  numeric(12,2) := round(p_amount, 2);
  v_at      timestamptz := COALESCE(p_paid_at, now());
  v_note    text := NULLIF(btrim(COALESCE(p_note, '')), '');
  v_mode    text := CASE WHEN p_allocations IS NULL THEN 'oldest' ELSE 'chosen' END;
  v_orders  uuid[];
  v_ids     uuid[] := '{}';
  v_amts    numeric[] := '{}';
  v_o       record;
  v_e       record;
  v_oid     uuid;
  v_take    numeric;
  v_due     numeric;
  v_left    numeric;
  v_sum     numeric := 0;
  v_wallet  numeric := 0;
  v_newest  orders%ROWTYPE;
  v_id      uuid;
  v_number  integer;
  v_share   text;
  v_status  text;
  v_i       integer;
  v_count   integer;
BEGIN
  IF NOT staff_can('change_order_status') THEN
    RAISE EXCEPTION 'Not authorized.';
  END IF;
  IF p_customer_key IS NULL OR btrim(p_customer_key) = '' THEN
    RAISE EXCEPTION 'Customer not found.';
  END IF;
  IF v_amount IS NULL OR v_amount <= 0 THEN
    RAISE EXCEPTION 'Amount must be more than 0.';
  END IF;
  IF v_amount > 10000000 THEN
    RAISE EXCEPTION 'That amount is too large.';
  END IF;
  IF p_method IS NULL OR p_method NOT IN ('bkash', 'nagad', 'cash', 'bank') THEN
    RAISE EXCEPTION 'Choose how it was paid.';
  END IF;
  IF v_at > now() + interval '5 minutes' THEN
    RAISE EXCEPTION 'The date can''t be in the future.';
  END IF;
  -- Not before the Money start date (the Money page would not see it).
  PERFORM money_check_entry_date(money_dhaka_date(v_at));

  -- One payment at a time per customer, and the customer's orders locked
  -- in a fixed order, so two staff can never fill the same due twice.
  PERFORM pg_advisory_xact_lock(hashtextextended('customer_payment:' || p_customer_key, 0));
  SELECT COALESCE(array_agg(k.order_id), '{}') INTO v_orders
  FROM order_customer_keys() k WHERE k.customer_key = p_customer_key;
  IF cardinality(v_orders) = 0 THEN
    RAISE EXCEPTION 'This customer has no orders yet, so the payment has nowhere to go.';
  END IF;
  PERFORM 1 FROM orders o WHERE o.id = ANY (v_orders) ORDER BY o.created_at, o.id FOR UPDATE;

  IF v_mode = 'oldest' THEN
    -- Oldest due order first (website and old Kaarbar orders alike).
    v_left := v_amount;
    FOR v_o IN
      SELECT o.id, round(o.total - order_payment_net(o.id), 2) AS due
      FROM orders o
      WHERE o.id = ANY (v_orders) AND o.status NOT IN ('cancelled', 'returned')
      ORDER BY o.created_at, o.order_number
    LOOP
      EXIT WHEN v_left < 0.01;
      CONTINUE WHEN v_o.due < 0.01;
      v_take := LEAST(v_left, v_o.due);
      v_ids := v_ids || v_o.id;
      v_amts := v_amts || v_take;
      v_left := v_left - v_take;
    END LOOP;
    v_wallet := round(v_left, 2);
    IF v_wallet >= 0.01 THEN
      -- The extra goes on the newest website order; the wallet sync moves
      -- it into the customer's wallet as an over-payment.
      SELECT * INTO v_newest FROM orders o
      WHERE o.id = ANY (v_orders) AND o.status NOT IN ('cancelled', 'returned') AND o.source <> 'kaarbar'
      ORDER BY o.created_at DESC, o.order_number DESC LIMIT 1;
      IF NOT FOUND THEN
        RAISE EXCEPTION '% is more than this customer owes (%). Extra money goes to the wallet through a website order, and this customer has none. Type % or less.',
          money_short(v_amount), money_short(v_amount - v_wallet), money_short(v_amount - v_wallet);
      END IF;
    END IF;
  ELSE
    IF jsonb_typeof(p_allocations) IS DISTINCT FROM 'array' OR jsonb_array_length(p_allocations) = 0 THEN
      RAISE EXCEPTION 'Pick at least one order.';
    END IF;
    FOR v_e IN SELECT e.value AS item FROM jsonb_array_elements(p_allocations) e LOOP
      BEGIN
        v_oid := (v_e.item ->> 'order_id')::uuid;
        v_take := round((v_e.item ->> 'amount')::numeric, 2);
      EXCEPTION WHEN others THEN
        RAISE EXCEPTION 'One of the chosen orders is not valid.';
      END;
      IF v_oid IS NULL OR v_take IS NULL OR v_take <= 0 THEN
        RAISE EXCEPTION 'Each chosen order needs an amount above 0.';
      END IF;
      IF v_oid = ANY (v_ids) THEN
        RAISE EXCEPTION 'An order was chosen twice.';
      END IF;
      SELECT o.order_number, round(o.total - order_payment_net(o.id), 2) AS due INTO v_o
      FROM orders o
      WHERE o.id = v_oid AND o.id = ANY (v_orders) AND o.status NOT IN ('cancelled', 'returned');
      IF NOT FOUND THEN
        RAISE EXCEPTION 'One of the chosen orders is not a due order of this customer.';
      END IF;
      IF v_take > v_o.due + 0.005 THEN
        RAISE EXCEPTION 'Order % has only % due.', v_o.order_number, money_short(GREATEST(v_o.due, 0));
      END IF;
      v_ids := v_ids || v_oid;
      v_amts := v_amts || v_take;
      v_sum := v_sum + v_take;
    END LOOP;
    IF abs(v_sum - v_amount) >= 0.005 THEN
      RAISE EXCEPTION 'The chosen amounts add up to %, not %. They must match.', money_short(v_sum), money_short(v_amount);
    END IF;
  END IF;

  IF cardinality(v_ids) = 0 AND v_wallet < 0.01 THEN
    RAISE EXCEPTION 'Nothing to pay.';
  END IF;

  v_number := nextval('customer_payment_number_seq');
  INSERT INTO customer_payments (number, customer_key, amount, method, paid_at, note, mode, created_by, created_by_username)
  VALUES (v_number, p_customer_key, v_amount, p_method, v_at,
          CASE WHEN v_wallet >= 0.01
               THEN concat_ws(' · ', v_note, money_short(v_wallet) || ' went to the wallet')
               ELSE v_note END,
          v_mode, auth.uid(), current_actor_username())
  RETURNING id INTO v_id;
  v_share := 'Part of Payment #' || v_number;

  -- One ordinary order payment per order (one statement each, so every
  -- trigger sees the order as it really is).
  FOR v_i IN 1 .. COALESCE(cardinality(v_ids), 0) LOOP
    INSERT INTO order_payments (order_id, kind, amount, method, paid_at, note, source, customer_payment_id,
                                created_by, created_by_username)
    VALUES (v_ids[v_i], 'payment', v_amts[v_i], p_method, v_at, v_share, 'manual', v_id,
            auth.uid(), current_actor_username());
    SELECT status INTO v_status FROM orders WHERE id = v_ids[v_i];
    PERFORM order_history_line(v_ids[v_i], v_status,
      payment_history_text('payment', v_amts[v_i], p_method, NULL) || ' added (' || v_share || ')');
  END LOOP;
  IF v_wallet >= 0.01 THEN
    INSERT INTO order_payments (order_id, kind, amount, method, paid_at, note, source, customer_payment_id,
                                created_by, created_by_username)
    VALUES (v_newest.id, 'payment', v_wallet, p_method, v_at, v_share || ', extra to the wallet', 'manual', v_id,
            auth.uid(), current_actor_username());
    PERFORM order_history_line(v_newest.id, v_newest.status,
      payment_history_text('payment', v_wallet, p_method, NULL) || ' added (' || v_share || ', extra to the wallet)');
  END IF;

  -- Paid / unpaid on every order it touched.
  FOR v_oid IN
    SELECT DISTINCT p.order_id FROM order_payments p WHERE p.customer_payment_id = v_id
  LOOP
    PERFORM order_payments_sync(v_oid);
  END LOOP;

  v_count := COALESCE(cardinality(v_ids), 0);
  PERFORM write_activity('customer.payment_received', 'customer', p_customer_key, 'Payment #' || v_number,
    format('Payment #%s %s received (%s) spread over %s %s%s', v_number, money_short(v_amount),
           payment_method_label(p_method), v_count, CASE WHEN v_count = 1 THEN 'order' ELSE 'orders' END,
           CASE WHEN v_wallet >= 0.01 THEN ', ' || money_short(v_wallet) || ' to the wallet' ELSE '' END),
    jsonb_build_object('payment_id', v_id, 'number', v_number, 'amount', v_amount, 'method', p_method,
                       'mode', v_mode, 'orders', v_count, 'to_wallet', v_wallet));
  RETURN v_id;
END;
$function$;

REVOKE ALL ON FUNCTION public.customer_receive_payment(text, numeric, text, timestamptz, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.customer_receive_payment(text, numeric, text, timestamptz, text, jsonb) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. Delete a whole payment
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.customer_delete_payment(p_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_pay    customer_payments%ROWTYPE;
  v_s      record;
  v_orders uuid[] := '{}';
  v_oid    uuid;
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'Only the Super Admin can delete a payment.';
  END IF;
  SELECT * INTO v_pay FROM customer_payments WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Payment not found.';
  END IF;
  PERFORM 1 FROM orders o
  WHERE o.id IN (SELECT p.order_id FROM order_payments p WHERE p.customer_payment_id = p_id)
  ORDER BY o.created_at, o.id FOR UPDATE;

  -- One part at a time: the wallet trigger (Fix 147) checks each one, and
  -- refuses (undoing everything) if the wallet part is no longer there.
  FOR v_s IN
    SELECT p.id, p.order_id, p.amount, p.method, o.status
    FROM order_payments p JOIN orders o ON o.id = p.order_id
    WHERE p.customer_payment_id = p_id
    ORDER BY p.created_at DESC, p.id
  LOOP
    DELETE FROM order_payments WHERE id = v_s.id;
    PERFORM order_history_line(v_s.order_id, v_s.status,
      payment_history_text('payment', v_s.amount, v_s.method, NULL) || ' deleted (Payment #' || v_pay.number || ' deleted)');
    IF NOT v_s.order_id = ANY (v_orders) THEN
      v_orders := v_orders || v_s.order_id;
    END IF;
  END LOOP;

  DELETE FROM customer_payments WHERE id = p_id;

  FOREACH v_oid IN ARRAY v_orders LOOP
    PERFORM order_payments_sync(v_oid);
  END LOOP;

  PERFORM write_activity('customer.payment_deleted', 'customer', v_pay.customer_key, 'Payment #' || v_pay.number,
    format('Payment #%s %s (%s) deleted', v_pay.number, money_short(v_pay.amount), payment_method_label(v_pay.method)),
    jsonb_build_object('payment_id', p_id, 'number', v_pay.number, 'amount', v_pay.amount, 'method', v_pay.method,
                       'orders', cardinality(v_orders)));
  RETURN true;
END;
$function$;

REVOKE ALL ON FUNCTION public.customer_delete_payment(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.customer_delete_payment(uuid) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 5. One part can't be changed or deleted alone from the order page.
--    The latest text of both functions (migration-033) with ONE check
--    added after the payment is read; nothing else changes.
--    customer_delete_payment() deletes the parts with plain DELETE
--    statements, never through these two functions, so the check never
--    blocks it.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_delete_order_payment(p_payment_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_pay   order_payments%ROWTYPE;
  v_order orders%ROWTYPE;
  v_text  text;
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'Only the Super Admin can delete a payment.';
  END IF;
  SELECT * INTO v_pay FROM order_payments WHERE id = p_payment_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Payment not found.';
  END IF;
  -- Fix 150: a part of a customer payment.
  IF v_pay.customer_payment_id IS NOT NULL THEN
    RAISE EXCEPTION 'This is part of Payment #%. Delete the whole payment from the customer''s page.',
      (SELECT c.number FROM customer_payments c WHERE c.id = v_pay.customer_payment_id);
  END IF;
  SELECT * INTO v_order FROM orders WHERE id = v_pay.order_id FOR UPDATE;

  DELETE FROM order_payments WHERE id = p_payment_id;

  v_text := payment_history_text(v_pay.kind, v_pay.amount, v_pay.method, v_pay.trx_id) || ' deleted';
  PERFORM order_history_line(v_order.id, v_order.status, v_text);
  PERFORM write_activity('order.payment_deleted', 'order', v_order.id::text, v_order.order_number,
    format('%s: %s', v_order.order_number, v_text),
    jsonb_build_object('payment_id', p_payment_id, 'amount', v_pay.amount, 'method', v_pay.method));
  PERFORM order_payments_sync(v_order.id);
  RETURN true;
END;
$function$;

CREATE OR REPLACE FUNCTION public.admin_update_order_payment(p_payment_id uuid, p_amount numeric, p_method text, p_trx_id text, p_paid_at timestamp with time zone, p_note text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_pay    order_payments%ROWTYPE;
  v_order  orders%ROWTYPE;
  v_amount numeric(10,2) := round(p_amount, 2);
  v_trx    text := NULLIF(trim(COALESCE(p_trx_id, '')), '');
  v_note   text := NULLIF(trim(COALESCE(p_note, '')), '');
  v_parts  text[] := '{}';
  v_text   text;
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'Only the Super Admin can change a payment.';
  END IF;
  IF v_amount IS NULL OR v_amount <= 0 OR v_amount > 10000000 THEN
    RAISE EXCEPTION 'Amount must be more than 0.';
  END IF;
  IF p_method NOT IN ('bkash', 'nagad', 'cash', 'bank', 'cod_steadfast', 'other') THEN
    RAISE EXCEPTION 'Choose how it was paid.';
  END IF;
  SELECT * INTO v_pay FROM order_payments WHERE id = p_payment_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Payment not found.';
  END IF;
  -- Fix 150: a part of a customer payment.
  IF v_pay.customer_payment_id IS NOT NULL THEN
    RAISE EXCEPTION 'This is part of Payment #%. Delete the whole payment from the customer''s page.',
      (SELECT c.number FROM customer_payments c WHERE c.id = v_pay.customer_payment_id);
  END IF;
  SELECT * INTO v_order FROM orders WHERE id = v_pay.order_id FOR UPDATE;

  IF v_amount <> v_pay.amount THEN
    v_parts := v_parts || format('amount %s → %s', taka_text(v_pay.amount), taka_text(v_amount));
  END IF;
  IF p_method <> v_pay.method THEN
    v_parts := v_parts || format('method %s → %s', payment_method_label(v_pay.method), payment_method_label(p_method));
  END IF;
  IF v_trx IS DISTINCT FROM v_pay.trx_id THEN
    v_parts := v_parts || format('TrxID %s → %s', COALESCE(v_pay.trx_id, '(none)'), COALESCE(v_trx, '(none)'));
  END IF;
  IF p_paid_at IS NOT NULL AND p_paid_at <> v_pay.paid_at THEN
    v_parts := v_parts || 'date changed'::text;
  END IF;
  IF v_note IS DISTINCT FROM v_pay.note THEN
    v_parts := v_parts || 'note changed'::text;
  END IF;
  IF cardinality(v_parts) = 0 THEN
    RETURN true;
  END IF;

  UPDATE order_payments SET
    amount = v_amount, method = p_method, trx_id = v_trx,
    paid_at = COALESCE(p_paid_at, paid_at), note = v_note,
    updated_at = now(), updated_by_username = current_actor_username()
  WHERE id = p_payment_id;

  v_text := payment_history_text(v_pay.kind, v_pay.amount, v_pay.method, v_pay.trx_id)
            || ' changed: ' || array_to_string(v_parts, ', ');
  PERFORM order_history_line(v_order.id, v_order.status, v_text);
  PERFORM write_activity('order.payment_changed', 'order', v_order.id::text, v_order.order_number,
    format('%s: %s', v_order.order_number, v_text),
    jsonb_build_object('payment_id', p_payment_id, 'amount', jsonb_build_object('from', v_pay.amount, 'to', v_amount)));
  PERFORM order_payments_sync(v_order.id);
  RETURN true;
END;
$function$;

COMMIT;
