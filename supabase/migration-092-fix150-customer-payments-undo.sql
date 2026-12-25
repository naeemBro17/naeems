-- Undo Fix 150 (migration-092-fix150-customer-payments.sql).
--
-- WARNING: undoing deletes the record of which payment paid which order
-- (the "Payment #N" headers and the link on each order payment). The order
-- payments themselves STAY, as ordinary payments on their orders, so no
-- order's due, no wallet, no Money figure and no profit changes. Their
-- note still says "Part of Payment #N".
--
-- admin_delete_order_payment and admin_update_order_payment go back to
-- their exact text before Fix 150 (migration-033; the same text the live
-- database had on 26 Dec 2026, taken with pg_get_functiondef).
-- Safe to run twice.
BEGIN;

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

DROP FUNCTION IF EXISTS public.customer_receive_payment(text, numeric, text, timestamptz, text, jsonb);
DROP FUNCTION IF EXISTS public.customer_delete_payment(uuid);

DROP INDEX IF EXISTS public.idx_order_payments_customer_payment;
ALTER TABLE public.order_payments DROP COLUMN IF EXISTS customer_payment_id;
DROP TABLE IF EXISTS public.customer_payments;
DROP SEQUENCE IF EXISTS public.customer_payment_number_seq;

COMMIT;
