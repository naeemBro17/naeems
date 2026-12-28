-- ============================================================
-- Fix 161: the "COD via Steadfast" payment line keeps its method
-- ============================================================
-- Run ONCE in the Supabase SQL Editor. Safe to run twice.
--
-- Before: the payment line the system records when Steadfast delivers
-- (source steadfast_cod, "Collected by Steadfast on delivery") could be
-- edited into a bKash / cash / other payment. On NM-10172 that made the
-- courier's money vanish from the order and the Money page went wrong.
--
-- Now: admin_update_order_payment() refuses to change the method of that
-- line (it may only be put back to "COD via Steadfast"). Its amount, date,
-- TrxID and note can still be changed exactly as before. Every other
-- payment line works as before. No table changes, no rows are changed.
--
-- Undo: migration-098-fix161-cod-line-lock-undo.sql
-- ============================================================

BEGIN;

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
  -- Fix 161: the line Steadfast collected keeps its method. Amount and
  -- date can still be corrected; an advance is a payment of its own.
  IF v_pay.source = 'steadfast_cod' AND p_method <> v_pay.method AND p_method <> 'cod_steadfast' THEN
    RAISE EXCEPTION 'The method of the Steadfast COD line cannot be changed. Use Add payment for an advance.';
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

GRANT EXECUTE ON FUNCTION public.admin_update_order_payment(uuid, numeric, text, text, timestamptz, text) TO authenticated;

NOTIFY pgrst, 'reload schema';

COMMIT;

SELECT 'Fix 161 update done' AS result;
