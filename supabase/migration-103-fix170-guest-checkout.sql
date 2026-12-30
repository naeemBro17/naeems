-- Fix 170: order without logging in, and add that order to an account later.
-- Safe to run more than once. Run the whole file.
--
-- What it does:
--   1. guest_orders: which orders were placed without login (staff cannot
--      read or write it from the app; only the two functions below use it).
--   2. place_order_core() learns one exception: a call from
--      place_guest_order() may have no signed-in user. Nothing else in it
--      changes (price, stock, campaigns, promo are checked as before).
--   3. place_guest_order(): the only door for a visitor, with limits.
--   4. claim_guest_orders(): after login, the same phone/browser can add its
--      own order to the account, using a secret key only that browser has.
--   5. Switch: app_settings 'guest_checkout' = 'on'. To turn it off later:
--      UPDATE app_settings SET value = 'off' WHERE key = 'guest_checkout';

BEGIN;

CREATE TABLE IF NOT EXISTS guest_orders (
  order_id    uuid PRIMARY KEY REFERENCES orders(id) ON DELETE CASCADE,
  token_hash  text NOT NULL,
  phone_key   text NOT NULL,
  ip_hash     text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  claimed_by  uuid,
  claimed_at  timestamptz
);
CREATE INDEX IF NOT EXISTS guest_orders_phone_idx ON guest_orders (phone_key, created_at);
CREATE INDEX IF NOT EXISTS guest_orders_time_idx ON guest_orders (created_at);
ALTER TABLE guest_orders ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE guest_orders FROM PUBLIC, anon, authenticated;

DO $patch$
DECLARE
  v_def text;
  v_new text;
  v_count int;
BEGIN
  SELECT count(*) INTO v_count FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public' AND p.proname = 'place_order_core';
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'Fix 170 stopped: expected one place_order_core, found %. Nothing was changed.', v_count;
  END IF;
  SELECT pg_get_functiondef(p.oid) INTO v_def FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public' AND p.proname = 'place_order_core';
  IF position('app.guest_order' IN v_def) > 0 THEN
    RETURN;
  END IF;
  v_new := regexp_replace(
    v_def,
    'IF\s+v_uid\s+IS\s+NULL\s+THEN',
    'IF v_uid IS NULL AND COALESCE(current_setting(''app.guest_order'', true), '''') <> ''on'' THEN'
  );
  IF v_new = v_def THEN
    RAISE EXCEPTION 'Fix 170 stopped: the login check was not found in place_order_core. Nothing was changed.';
  END IF;
  EXECUTE v_new;
END
$patch$;

-- The core stays closed: only the wrapper functions may call it.
DO $lock$
DECLARE
  v_sig text;
BEGIN
  SELECT p.oid::regprocedure::text INTO v_sig FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public' AND p.proname = 'place_order_core';
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', v_sig);
END
$lock$;

CREATE OR REPLACE FUNCTION place_guest_order(
  p_items          jsonb,
  p_full_name      text,
  p_phone          text,
  p_division       text,
  p_district       text,
  p_thana          text,
  p_address_line   text,
  p_delivery_zone  text,
  p_payment_method text,
  p_bkash_trx_id   text DEFAULT NULL,
  p_bkash_sender   text DEFAULT NULL,
  p_promo_code     text DEFAULT NULL,
  p_customer_note  text DEFAULT NULL
)
RETURNS TABLE (order_id uuid, order_number text, total numeric, discount numeric, advance_discount numeric, claim_token text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
DECLARE
  v_phone   text := bd_phone_key(p_phone);
  v_pieces  numeric;
  v_headers json;
  v_ip      text;
  v_ip_hash text;
  v_token   text := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  v_row     record;
BEGIN
  IF auth.uid() IS NOT NULL THEN
    RAISE EXCEPTION 'You are signed in. Please refresh the page and place the order again.';
  END IF;
  IF COALESCE((SELECT s.value FROM app_settings s WHERE s.key = 'guest_checkout'), 'off') <> 'on' THEN
    RAISE EXCEPTION 'Please sign in to place your order.';
  END IF;
  IF v_phone IS NULL OR v_phone !~ '^01[0-9]{9}$' THEN
    RAISE EXCEPTION 'A valid Bangladesh mobile number is required (01XXXXXXXXX).';
  END IF;
  IF length(COALESCE(p_full_name, '')) > 100 OR length(COALESCE(p_address_line, '')) > 500
     OR length(COALESCE(p_thana, '')) > 100 OR length(COALESCE(p_district, '')) > 100
     OR length(COALESCE(p_division, '')) > 100 OR length(COALESCE(p_customer_note, '')) > 500
     OR length(COALESCE(p_bkash_trx_id, '')) > 60 OR length(COALESCE(p_bkash_sender, '')) > 30 THEN
    RAISE EXCEPTION 'Invalid details. Please shorten the text and try again.';
  END IF;
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) > 50 THEN
    RAISE EXCEPTION 'Invalid cart. Please check your cart and try again.';
  END IF;
  SELECT COALESCE(sum(abs((e->>'quantity')::numeric)), 0) INTO v_pieces FROM jsonb_array_elements(p_items) e;
  IF v_pieces > 30 THEN
    RAISE EXCEPTION 'Limit 30 items per order. For more, please message us on WhatsApp.';
  END IF;

  -- One guest order at a time, so the counts below are exact.
  PERFORM pg_advisory_xact_lock(hashtext('guest_order'));

  IF (SELECT count(*) FROM guest_orders g WHERE g.phone_key = v_phone AND g.created_at > now() - interval '24 hours') >= 3 THEN
    RAISE EXCEPTION 'Order limit reached for this number today. Please message us on WhatsApp.';
  END IF;

  BEGIN
    v_headers := NULLIF(current_setting('request.headers', true), '')::json;
  EXCEPTION WHEN others THEN
    v_headers := NULL;
  END;
  v_ip := NULLIF(btrim(split_part(COALESCE(v_headers->>'cf-connecting-ip', v_headers->>'x-forwarded-for', ''), ',', 1)), '');
  v_ip_hash := CASE WHEN v_ip IS NULL THEN NULL ELSE md5('nph-guest:' || v_ip) END;
  IF v_ip_hash IS NOT NULL AND
     (SELECT count(*) FROM guest_orders g WHERE g.ip_hash = v_ip_hash AND g.created_at > now() - interval '24 hours') >= 10 THEN
    RAISE EXCEPTION 'Order limit reached for today. Please message us on WhatsApp.';
  END IF;

  IF (SELECT count(*) FROM guest_orders g WHERE g.created_at > now() - interval '1 hour') >= 40 THEN
    RAISE EXCEPTION 'Order limit reached for now. Please try again soon or message us on WhatsApp.';
  END IF;

  PERFORM set_config('app.guest_order', 'on', true);
  PERFORM set_config('app.actor_label', 'customer', true);
  SELECT c.order_id, c.order_number, c.total, c.discount, c.advance_discount INTO v_row
  FROM place_order_core(
    p_items, p_full_name, p_phone, p_division, p_district, p_thana, p_address_line,
    p_delivery_zone, p_payment_method, p_bkash_trx_id, p_bkash_sender, p_promo_code,
    p_customer_note, 0
  ) c;
  PERFORM set_config('app.guest_order', '', true);
  PERFORM set_config('app.actor_label', '', true);

  INSERT INTO guest_orders (order_id, token_hash, phone_key, ip_hash)
  VALUES (v_row.order_id, encode(sha256(convert_to(v_token, 'UTF8')), 'hex'), v_phone, v_ip_hash);

  RETURN QUERY SELECT v_row.order_id::uuid, v_row.order_number::text, v_row.total::numeric,
                      v_row.discount::numeric, v_row.advance_discount::numeric, v_token;
END;
$$;

REVOKE ALL ON FUNCTION place_guest_order(jsonb, text, text, text, text, text, text, text, text, text, text, text, text) FROM PUBLIC, authenticated;
GRANT EXECUTE ON FUNCTION place_guest_order(jsonb, text, text, text, text, text, text, text, text, text, text, text, text) TO anon;

CREATE OR REPLACE FUNCTION claim_guest_orders(p_claims jsonb)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid   uuid := auth.uid();
  v_claim jsonb;
  v_order uuid;
  v_done  integer := 0;
BEGIN
  IF v_uid IS NULL OR NOT EXISTS (SELECT 1 FROM profiles p WHERE p.id = v_uid AND p.role = 'customer') THEN
    RETURN 0;
  END IF;
  IF p_claims IS NULL OR jsonb_typeof(p_claims) <> 'array' OR jsonb_array_length(p_claims) > 20 THEN
    RETURN 0;
  END IF;
  FOR v_claim IN SELECT * FROM jsonb_array_elements(p_claims) LOOP
    CONTINUE WHEN COALESCE(v_claim->>'order_id', '') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
    v_order := NULL;
    UPDATE guest_orders g SET claimed_by = v_uid, claimed_at = now()
     WHERE g.order_id = (v_claim->>'order_id')::uuid
       AND g.token_hash = encode(sha256(convert_to(COALESCE(v_claim->>'token', ''), 'UTF8')), 'hex')
       AND g.claimed_by IS NULL
       AND g.created_at > now() - interval '30 days'
    RETURNING g.order_id INTO v_order;
    CONTINUE WHEN v_order IS NULL;
    UPDATE orders o SET customer_id = v_uid WHERE o.id = v_order AND o.customer_id IS NULL;
    IF FOUND THEN
      v_done := v_done + 1;
    END IF;
  END LOOP;
  RETURN v_done;
END;
$$;

REVOKE ALL ON FUNCTION claim_guest_orders(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION claim_guest_orders(jsonb) TO authenticated;

INSERT INTO app_settings (key, value) VALUES ('guest_checkout', 'on')
ON CONFLICT (key) DO NOTHING;

COMMIT;

NOTIFY pgrst, 'reload schema';

SELECT 'Fix 170 update done' AS result;
