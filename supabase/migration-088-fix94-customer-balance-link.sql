-- Fix 94: the due reminder's link opens the customer's balance page
-- (/balance/<secret>), listing EVERY website order of that customer that
-- still has money due, instead of only the latest order.
--
--   1. customer_due_links: one secret link per customer (64 random
--      characters). Staff-only: nobody can read the table directly; the
--      two functions below are the only way in.
--   2. money_due_link(customer_key): the admin's "Send due reminder" asks
--      for the customer's link (made the first time, the same link after).
--      Only someone who may see Money can ask.
--   3. customer_balance(secret): what the balance page shows. Anyone with
--      the link can open it (the customer usually has no login), so it
--      returns only: the total still due, each unpaid WEBSITE order
--      (number, date, total, paid, due), and ONE "earlier balance" number.
--      Old Kaarbar orders and the opening / previous balance are never
--      itemised (only Naeem sees them). No costs, SKUs, notes or phone
--      numbers. A wrong or unknown secret returns nothing.
--
-- The totals are the same as the admin's due (money_customer_dues):
-- total = all order dues + previous balance left (less the part of it now
-- on old Kaarbar orders).
--
-- The new reminder wording is in the website code: a saved message that
-- still has the old wording ("left to pay as on") is replaced by the new
-- one there, so this file does not change any setting.
--
-- Safe to run more than once. Undo: migration-088-fix94-customer-balance-link-undo.sql

BEGIN;

CREATE TABLE IF NOT EXISTS public.customer_due_links (
  token        text PRIMARY KEY CHECK (length(token) >= 48),
  customer_key text NOT NULL UNIQUE,
  created_at   timestamptz NOT NULL DEFAULT now(),
  created_by   uuid DEFAULT auth.uid()
);

ALTER TABLE public.customer_due_links ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.customer_due_links FROM anon, authenticated;

CREATE OR REPLACE FUNCTION public.money_due_link(p_customer_key text)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_token text;
BEGIN
  IF NOT money_can_view() THEN
    RAISE EXCEPTION 'Not authorized.';
  END IF;
  IF p_customer_key IS NULL OR btrim(p_customer_key) = '' THEN
    RETURN NULL;
  END IF;
  SELECT token INTO v_token FROM customer_due_links WHERE customer_key = p_customer_key;
  IF v_token IS NOT NULL THEN
    RETURN v_token;
  END IF;
  v_token := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
  INSERT INTO customer_due_links (token, customer_key) VALUES (v_token, p_customer_key)
  ON CONFLICT (customer_key) DO NOTHING;
  SELECT token INTO v_token FROM customer_due_links WHERE customer_key = p_customer_key;
  RETURN v_token;
END;
$function$;

REVOKE ALL ON FUNCTION public.money_due_link(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.money_due_link(text) TO authenticated;

CREATE OR REPLACE FUNCTION public.customer_balance(p_token text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_key     text;
  v_orders  jsonb;
  v_site    numeric;
  v_old     numeric;
  v_prev    numeric;
  v_cov     numeric;
  v_earlier numeric;
BEGIN
  IF p_token IS NULL OR length(p_token) < 48 THEN
    RETURN NULL;
  END IF;
  SELECT customer_key INTO v_key FROM customer_due_links WHERE token = p_token;
  IF v_key IS NULL THEN
    RETURN NULL;
  END IF;

  WITH k AS (
    SELECT k.due, o.order_number, o.created_at, o.total, o.source,
           COALESCE((SELECT sum(CASE WHEN p.kind = 'refund' THEN -p.amount ELSE p.amount END)
                     FROM order_payments p WHERE p.order_id = o.id), 0) AS paid
    FROM order_customer_keys() k JOIN orders o ON o.id = k.order_id
    WHERE k.customer_key = v_key
  )
  SELECT
    COALESCE(jsonb_agg(jsonb_build_object(
               'order_number', k.order_number,
               'created_at', k.created_at,
               'total', k.total,
               'paid', k.paid,
               'due', k.due) ORDER BY k.created_at DESC)
             FILTER (WHERE k.due > 0 AND k.source IS DISTINCT FROM 'kaarbar'), '[]'::jsonb),
    COALESCE(sum(k.due) FILTER (WHERE k.source IS DISTINCT FROM 'kaarbar'), 0),
    COALESCE(sum(k.due) FILTER (WHERE k.source = 'kaarbar'), 0)
  INTO v_orders, v_site, v_old
  FROM k;

  SELECT COALESCE(sum(money_previous_left(d.phone_key)), 0) INTO v_prev
  FROM (SELECT phone_key FROM customer_opening_dues
        UNION SELECT phone_key FROM customer_previous_corrections) d
  WHERE money_customer_key_for_phone(d.phone_key) = v_key;

  SELECT COALESCE(sum(c.covered), 0) INTO v_cov
  FROM kaarbar_covered_by_customer() c WHERE c.customer_key = v_key;

  v_earlier := v_old + v_prev - v_cov;

  RETURN jsonb_build_object(
    'total', v_site + v_earlier,
    'earlier', v_earlier,
    'orders', v_orders
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.customer_balance(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.customer_balance(text) TO anon, authenticated;

COMMIT;
