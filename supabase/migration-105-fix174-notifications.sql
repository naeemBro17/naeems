-- Fix 174: phone notifications and the bell on Home.
-- Paste all of this in the Supabase SQL Editor and Run.
--
-- It only ADDS things: new tables, new functions, one extra trigger on
-- orders, one on the courier updates and one timer. No price, order, stock
-- or payment is changed. Whatever goes wrong in a notification can never
-- stop an order (both triggers swallow their own errors).
--
-- Safe to run more than once. All or nothing.
-- Undo: migration-105-fix174-notifications-undo.sql.

BEGIN;

-- ------------------------------------------------------------------
-- 1. Tables. None of them can be read or written from the website
--    directly: only the functions below touch them.
-- ------------------------------------------------------------------

-- The shop's own pair of sending keys. Made by the push-send function the
-- first time it runs; the private half never leaves the server.
CREATE TABLE IF NOT EXISTS public.push_config (
  id           integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  public_key   text NOT NULL,
  private_jwk  jsonb NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);

-- One row per phone (browser) that said yes.
CREATE TABLE IF NOT EXISTS public.push_devices (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key_hash        text NOT NULL UNIQUE,
  endpoint        text NOT NULL UNIQUE,
  p256dh          text NOT NULL,
  auth            text NOT NULL,
  user_id         uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  order_updates   boolean NOT NULL DEFAULT true,
  offers          boolean NOT NULL DEFAULT false,
  cart_items      integer NOT NULL DEFAULT 0,
  cart_at         timestamptz,
  cart_notice_at  timestamptz,
  away_notice_at  timestamptz,
  last_seen_at    timestamptz NOT NULL DEFAULT now(),
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS push_devices_user_idx ON public.push_devices (user_id);

-- Which orders a phone follows without an account.
CREATE TABLE IF NOT EXISTS public.push_device_orders (
  device_id  uuid NOT NULL REFERENCES public.push_devices(id) ON DELETE CASCADE,
  order_id   uuid NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  PRIMARY KEY (device_id, order_id)
);
CREATE INDEX IF NOT EXISTS push_device_orders_order_idx ON public.push_device_orders (order_id);

-- "Tell me when it's back": one product (or one size of it) per row.
CREATE TABLE IF NOT EXISTS public.push_waits (
  device_id   uuid NOT NULL REFERENCES public.push_devices(id) ON DELETE CASCADE,
  product_id  uuid NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  variant_id  uuid REFERENCES public.product_variants(id) ON DELETE CASCADE,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS push_waits_once
  ON public.push_waits (device_id, product_id, COALESCE(variant_id, '00000000-0000-0000-0000-000000000000'::uuid));

-- A short code that carries "follow this order" from Messenger to Chrome.
CREATE TABLE IF NOT EXISTS public.push_follow_codes (
  code_hash   text PRIMARY KEY,
  order_id    uuid NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- Every message, for the list behind the bell. About an order, or for one phone.
CREATE TABLE IF NOT EXISTS public.push_notices (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind        text NOT NULL,
  order_id    uuid REFERENCES public.orders(id) ON DELETE CASCADE,
  device_id   uuid REFERENCES public.push_devices(id) ON DELETE SET NULL,
  title       text NOT NULL,
  body        text NOT NULL,
  url         text NOT NULL DEFAULT '/',
  dedupe_key  text NOT NULL UNIQUE,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS push_notices_order_idx ON public.push_notices (order_id, created_at DESC);
CREATE INDEX IF NOT EXISTS push_notices_device_idx ON public.push_notices (device_id, created_at DESC);

-- One row per message per phone: waiting, sent, tapped.
CREATE TABLE IF NOT EXISTS public.push_sends (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  notice_id   uuid NOT NULL REFERENCES public.push_notices(id) ON DELETE CASCADE,
  device_id   uuid REFERENCES public.push_devices(id) ON DELETE SET NULL,
  kind        text NOT NULL,
  url         text NOT NULL DEFAULT '/',
  state       text NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting', 'sending', 'sent', 'failed', 'expired')),
  attempts    integer NOT NULL DEFAULT 0,
  send_after  timestamptz NOT NULL DEFAULT now(),
  claimed_at  timestamptz,
  sent_at     timestamptz,
  tapped_at   timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (notice_id, device_id)
);
CREATE INDEX IF NOT EXISTS push_sends_open_idx ON public.push_sends (send_after) WHERE state IN ('waiting', 'sending');
CREATE INDEX IF NOT EXISTS push_sends_device_idx ON public.push_sends (device_id, created_at);

-- The admin's on/off switches.
CREATE TABLE IF NOT EXISTS public.push_switches (
  kind   text PRIMARY KEY,
  is_on  boolean NOT NULL DEFAULT true
);
INSERT INTO public.push_switches (kind) VALUES
  ('confirmed'), ('courier'), ('out_for_delivery'), ('delivered'),
  ('cart'), ('back_in_stock'), ('campaign'), ('away')
ON CONFLICT (kind) DO NOTHING;

DO $lock$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['push_config', 'push_devices', 'push_device_orders', 'push_waits',
                           'push_follow_codes', 'push_notices', 'push_sends', 'push_switches'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated', t);
  END LOOP;
END
$lock$;
GRANT SELECT, INSERT ON public.push_config TO service_role;

-- ------------------------------------------------------------------
-- 2. Talking to the push-send function (the same way order alerts reach
--    Telegram): a random secret in Vault that only the two sides know.
-- ------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM vault.secrets WHERE name = 'push_send_secret') THEN
    PERFORM vault.create_secret(
      encode(extensions.gen_random_bytes(32), 'hex'),
      'push_send_secret',
      'Fix 174: shared secret the database sends to push-send'
    );
  END IF;
END
$$;

CREATE OR REPLACE FUNCTION public.push_send_secret()
RETURNS text
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'push_send_secret';
$$;

CREATE OR REPLACE FUNCTION public.push_kick()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_secret text := push_send_secret();
BEGIN
  IF v_secret IS NULL THEN
    RETURN;
  END IF;
  PERFORM net.http_post(
    url := 'https://afkgkpuppmwmkyrbheew.supabase.co/functions/v1/push-send',
    body := '{}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-push-secret', v_secret),
    timeout_milliseconds := 20000
  );
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'push_kick failed: %', SQLERRM;
END;
$$;

-- ------------------------------------------------------------------
-- 3. Helpers
-- ------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.push_hash(p_key text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT CASE WHEN length(COALESCE(p_key, '')) BETWEEN 32 AND 200
              THEN encode(sha256(convert_to(p_key, 'UTF8')), 'hex') END;
$$;

CREATE OR REPLACE FUNCTION public.push_is_on(p_kind text)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE((SELECT is_on FROM push_switches WHERE kind = p_kind), false);
$$;

-- Offers never leave between 9 pm and 10 am in Bangladesh.
CREATE OR REPLACE FUNCTION public.push_offer_hours(p_at timestamptz DEFAULT now())
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT extract(hour FROM p_at AT TIME ZONE 'Asia/Dhaka') BETWEEN 10 AND 20;
$$;

-- Offers: at most two in seven days for one phone.
CREATE OR REPLACE FUNCTION public.push_offer_room(p_device uuid)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT count(*) < 2 FROM push_sends s
  WHERE s.device_id = p_device AND s.kind IN ('cart', 'campaign', 'away')
    AND s.state <> 'expired' AND s.created_at > now() - interval '7 days';
$$;

-- The shop's own rule for "can be bought" (src/lib/buyRule.ts).
CREATE OR REPLACE FUNCTION public.push_can_buy(p_product uuid, p_variant uuid)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE((
    SELECT p.is_active AND (
      p.keep_selling
      OR CASE
           WHEN p_variant IS NOT NULL THEN COALESCE((
             SELECT CASE WHEN v.stock_quantity IS NOT NULL THEN v.stock_quantity > 0 ELSE v.in_stock END
             FROM product_variants v WHERE v.id = p_variant AND v.product_id = p.id), false)
           WHEN p.stock_quantity IS NOT NULL THEN p.stock_quantity > 0
           ELSE p.stock_status <> 'out_of_stock'
         END)
    FROM products p WHERE p.id = p_product), false);
$$;

-- The guest orders this browser can prove are its own (Fix 170's keys).
CREATE OR REPLACE FUNCTION public.push_claimed_orders(p_claims jsonb)
RETURNS SETOF uuid
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT g.order_id
  FROM jsonb_array_elements(
         CASE WHEN jsonb_typeof(p_claims) = 'array' AND jsonb_array_length(p_claims) <= 20 THEN p_claims ELSE '[]'::jsonb END) c
  JOIN guest_orders g ON g.order_id::text = lower(c->>'order_id')
  WHERE g.token_hash = encode(sha256(convert_to(COALESCE(c->>'token', ''), 'UTF8')), 'hex');
$$;

-- One message for one phone (cart, back in stock, campaign, away, test).
CREATE OR REPLACE FUNCTION public.push_to_device(
  p_device uuid, p_kind text, p_title text, p_body text, p_url text, p_dedupe text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_notice uuid;
BEGIN
  INSERT INTO push_notices (kind, device_id, title, body, url, dedupe_key)
  VALUES (p_kind, p_device, p_title, p_body, p_url, p_dedupe)
  ON CONFLICT (dedupe_key) DO NOTHING
  RETURNING id INTO v_notice;
  IF v_notice IS NULL THEN
    RETURN false;
  END IF;
  INSERT INTO push_sends (notice_id, device_id, kind, url) VALUES (v_notice, p_device, p_kind, p_url);
  RETURN true;
END;
$$;

-- One step of one order: written once for the bell, then to every phone
-- that follows the order.
CREATE OR REPLACE FUNCTION public.push_order_step(p_order orders, p_kind text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_title  text;
  v_body   text;
  v_notice uuid;
  v_sends  integer := 0;
BEGIN
  IF p_kind = 'confirmed' THEN
    v_title := 'Your order is confirmed';
    v_body := 'We''re packing it with care. Your skin can start getting excited.';
  ELSIF p_kind = 'courier' THEN
    v_title := 'Your parcel left our shop';
    v_body := CASE WHEN p_order.steadfast_consignment_id IS NOT NULL
                   THEN 'It''s with Steadfast now. Tap to follow it.'
                   ELSE 'It''s with the courier now. Tap to follow it.' END;
  ELSIF p_kind = 'out_for_delivery' THEN
    v_title := 'Today is the day!';
    v_body := 'Your parcel is on the way. Keep your phone close, the rider will call.'
      -- The amount Steadfast was told to collect; left out when there is
      -- nothing to pay or the order was edited after booking.
      || CASE WHEN COALESCE(p_order.steadfast_cod_amount, 0) > 0 AND cardinality(p_order.steadfast_outdated) = 0
              THEN ' Please keep ৳' || trim(to_char(round(p_order.steadfast_cod_amount), 'FM999,999,990')) || ' ready.' ELSE '' END;
  ELSIF p_kind = 'delivered' THEN
    v_title := 'It''s home!';
    v_body := 'Open it, love it. And do a patch test first, please.';
  ELSE
    RETURN;
  END IF;

  INSERT INTO push_notices (kind, order_id, title, body, url, dedupe_key)
  VALUES (p_kind, p_order.id, v_title, v_body, '/orders/' || p_order.id, 'order:' || p_order.id || ':' || p_kind)
  ON CONFLICT (dedupe_key) DO NOTHING
  RETURNING id INTO v_notice;
  IF v_notice IS NULL OR NOT push_is_on(p_kind) THEN
    RETURN;
  END IF;

  -- The owner opens the order; a visitor without login has no order page,
  -- so the bell's list opens.
  INSERT INTO push_sends (notice_id, device_id, kind, url)
  SELECT v_notice, d.id, p_kind,
         CASE WHEN d.user_id IS NOT NULL AND d.user_id = p_order.customer_id THEN '/orders/' || p_order.id ELSE '/?inbox=1' END
  FROM push_devices d
  WHERE d.order_updates
    AND ((d.user_id IS NOT NULL AND d.user_id = p_order.customer_id)
         OR EXISTS (SELECT 1 FROM push_device_orders o WHERE o.device_id = d.id AND o.order_id = p_order.id));
  GET DIAGNOSTICS v_sends = ROW_COUNT;
  IF v_sends > 0 THEN
    PERFORM push_kick();
  END IF;
END;
$$;

-- ------------------------------------------------------------------
-- 4. The two places a parcel step is born
-- ------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.push_on_order_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- Old orders being tidied up do not wake anybody.
  IF NEW.status IS DISTINCT FROM OLD.status AND NEW.created_at > now() - interval '60 days' THEN
    IF NEW.status = 'confirmed' AND OLD.status = 'pending' THEN
      PERFORM push_order_step(NEW, 'confirmed');
    ELSIF NEW.status = 'shipped' AND OLD.status IN ('pending', 'confirmed') AND NEW.delivery_zone <> 'hand_delivered' THEN
      PERFORM push_order_step(NEW, 'courier');
    ELSIF NEW.status = 'delivered' AND OLD.status IN ('pending', 'confirmed', 'shipped') THEN
      PERFORM push_order_step(NEW, 'delivered');
    END IF;
  END IF;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'push_on_order_change failed: %', SQLERRM;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS push_order_change ON public.orders;
CREATE TRIGGER push_order_change
  AFTER UPDATE OF status ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public.push_on_order_change();

CREATE OR REPLACE FUNCTION public.push_on_tracking_event()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order orders%ROWTYPE;
BEGIN
  IF NEW.step = 'out_for_delivery' AND COALESCE(NEW.happened_at, now()) > now() - interval '12 hours' THEN
    SELECT * INTO v_order FROM orders WHERE id = NEW.order_id;
    IF v_order.status = 'shipped' THEN
      PERFORM push_order_step(v_order, 'out_for_delivery');
    END IF;
  END IF;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'push_on_tracking_event failed: %', SQLERRM;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS push_tracking_event ON public.order_tracking_events;
CREATE TRIGGER push_tracking_event
  AFTER INSERT ON public.order_tracking_events
  FOR EACH ROW EXECUTE FUNCTION public.push_on_tracking_event();

-- ------------------------------------------------------------------
-- 5. What the website may call. Every call proves the phone with a long
--    random key that only that browser has (the database keeps its hash).
-- ------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.push_public_key()
RETURNS text
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT public_key FROM push_config WHERE id = 1;
$$;

CREATE OR REPLACE FUNCTION public.push_save_device(p_key text, p_endpoint text, p_p256dh text, p_auth text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_hash text := push_hash(p_key);
  v_row  push_devices%ROWTYPE;
BEGIN
  -- Only the real push services of Chrome, Firefox, Edge and Safari.
  IF v_hash IS NULL
     OR length(COALESCE(p_endpoint, '')) NOT BETWEEN 20 AND 1000
     OR p_endpoint !~ '^https://(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|[a-z0-9-]+\.notify\.windows\.com|web\.push\.apple\.com|[a-z0-9-]+\.push\.apple\.com)/[^[:space:]]+$'
     OR COALESCE(p_p256dh, '') !~ '^[A-Za-z0-9_-]{86,88}$'
     OR COALESCE(p_auth, '') !~ '^[A-Za-z0-9_-]{21,24}$' THEN
    RAISE EXCEPTION 'Notifications could not be turned on.';
  END IF;

  SELECT * INTO v_row FROM push_devices WHERE key_hash = v_hash OR endpoint = p_endpoint
  ORDER BY (key_hash = v_hash) DESC LIMIT 1;
  IF FOUND THEN
    DELETE FROM push_devices WHERE id <> v_row.id AND (key_hash = v_hash OR endpoint = p_endpoint);
    UPDATE push_devices
       SET key_hash = v_hash, endpoint = p_endpoint, p256dh = p_p256dh, auth = p_auth,
           user_id = auth.uid(), last_seen_at = now()
     WHERE id = v_row.id
    RETURNING * INTO v_row;
  ELSE
    IF (SELECT count(*) FROM push_devices WHERE created_at > now() - interval '1 hour') >= 300 THEN
      RAISE EXCEPTION 'Please try again a little later.';
    END IF;
    INSERT INTO push_devices (key_hash, endpoint, p256dh, auth, user_id)
    VALUES (v_hash, p_endpoint, p_p256dh, p_auth, auth.uid())
    RETURNING * INTO v_row;
  END IF;
  RETURN jsonb_build_object('order_updates', v_row.order_updates, 'offers', v_row.offers);
END;
$$;

-- The app was opened: who is signed in now, and "seen today". NULL = this
-- phone is not on the list (any more).
CREATE OR REPLACE FUNCTION public.push_touch(p_key text)
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  UPDATE push_devices SET user_id = auth.uid(), last_seen_at = now()
  WHERE key_hash = push_hash(p_key)
  RETURNING jsonb_build_object('order_updates', order_updates, 'offers', offers);
$$;

CREATE OR REPLACE FUNCTION public.push_set(p_key text, p_order_updates boolean, p_offers boolean)
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  UPDATE push_devices
     SET order_updates = COALESCE(p_order_updates, order_updates),
         offers = COALESCE(p_offers, offers),
         cart_items = CASE WHEN p_offers IS FALSE THEN 0 ELSE cart_items END
  WHERE key_hash = push_hash(p_key)
  RETURNING jsonb_build_object('order_updates', order_updates, 'offers', offers);
$$;

-- Orders placed without login on this browser.
CREATE OR REPLACE FUNCTION public.push_link_orders(p_key text, p_claims jsonb)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_done integer := 0;
BEGIN
  INSERT INTO push_device_orders (device_id, order_id)
  SELECT d.id, c FROM push_devices d CROSS JOIN push_claimed_orders(p_claims) c
  WHERE d.key_hash = push_hash(p_key)
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS v_done = ROW_COUNT;
  RETURN v_done;
END;
$$;

-- Inside Messenger: a code for one order of this visitor, good for a day.
CREATE OR REPLACE FUNCTION public.push_follow_code(p_order_id uuid, p_token text DEFAULT NULL)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_code text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM orders o WHERE o.id = p_order_id AND auth.uid() IS NOT NULL AND o.customer_id = auth.uid())
     AND NOT EXISTS (SELECT 1 FROM push_claimed_orders(
           jsonb_build_array(jsonb_build_object('order_id', p_order_id, 'token', p_token)))) THEN
    RETURN NULL;
  END IF;
  IF (SELECT count(*) FROM push_follow_codes WHERE order_id = p_order_id) >= 20 THEN
    RETURN NULL;
  END IF;
  v_code := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  INSERT INTO push_follow_codes (code_hash, order_id) VALUES (push_hash(v_code), p_order_id);
  RETURN v_code;
END;
$$;

-- In Chrome: this phone follows that order. The code works once.
CREATE OR REPLACE FUNCTION public.push_follow(p_key text, p_code text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_device uuid;
  v_order  uuid;
BEGIN
  SELECT id INTO v_device FROM push_devices WHERE key_hash = push_hash(p_key);
  IF v_device IS NULL THEN
    RETURN false;
  END IF;
  DELETE FROM push_follow_codes
   WHERE code_hash = push_hash(p_code) AND created_at > now() - interval '1 day'
  RETURNING order_id INTO v_order;
  IF v_order IS NULL THEN
    RETURN false;
  END IF;
  INSERT INTO push_device_orders (device_id, order_id) VALUES (v_device, v_order) ON CONFLICT DO NOTHING;
  RETURN true;
END;
$$;

-- The bell's list: this customer's orders, this browser's own orders and
-- the messages for this phone. Nobody else's.
CREATE OR REPLACE FUNCTION public.my_notices(p_key text DEFAULT NULL, p_claims jsonb DEFAULT '[]'::jsonb)
RETURNS jsonb
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = public
AS $$
  WITH dev AS (
    SELECT id FROM push_devices WHERE key_hash = push_hash(p_key)
  ), mine AS (
    SELECT o.id, true AS own FROM orders o WHERE auth.uid() IS NOT NULL AND o.customer_id = auth.uid()
    UNION
    SELECT c, false FROM push_claimed_orders(p_claims) c
    UNION
    SELECT x.order_id, false FROM push_device_orders x JOIN dev ON dev.id = x.device_id
  ), list AS (
    SELECT n.id, n.kind, n.title, n.body, n.created_at, o.order_number,
           CASE WHEN n.order_id IS NULL THEN n.url
                WHEN bool_or(m.own) THEN '/orders/' || n.order_id
                WHEN o.steadfast_tracking_link LIKE 'https://steadfast.com.bd/%' THEN o.steadfast_tracking_link
                ELSE '' END AS url
    FROM push_notices n
    LEFT JOIN orders o ON o.id = n.order_id
    LEFT JOIN mine m ON m.id = n.order_id
    WHERE n.created_at > now() - interval '90 days'
      AND (m.id IS NOT NULL OR (n.order_id IS NULL AND n.device_id IN (SELECT id FROM dev)))
    GROUP BY n.id, o.id
    ORDER BY n.created_at DESC
    LIMIT 30
  )
  SELECT COALESCE(jsonb_agg(to_jsonb(list) ORDER BY list.created_at DESC), '[]'::jsonb) FROM list;
$$;

CREATE OR REPLACE FUNCTION public.push_tapped(p_id uuid)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  UPDATE push_sends SET tapped_at = now() WHERE id = p_id AND tapped_at IS NULL AND state = 'sent';
$$;

-- How many things are in this phone's cart (only a number, never what).
CREATE OR REPLACE FUNCTION public.push_cart(p_key text, p_items integer)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  UPDATE push_devices
     SET cart_items = LEAST(GREATEST(COALESCE(p_items, 0), 0), 999), cart_at = now()
   WHERE key_hash = push_hash(p_key) AND offers;
$$;

-- "Tell me when it's back": p_on true asks, false stops, NULL only looks.
CREATE OR REPLACE FUNCTION public.push_wait(p_key text, p_product uuid, p_variant uuid DEFAULT NULL, p_on boolean DEFAULT NULL)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_device uuid;
BEGIN
  SELECT id INTO v_device FROM push_devices WHERE key_hash = push_hash(p_key);
  IF v_device IS NULL THEN
    RETURN false;
  END IF;
  IF p_on IS TRUE THEN
    IF (SELECT count(*) FROM push_waits WHERE device_id = v_device) >= 50 THEN
      RAISE EXCEPTION 'That is a long list already. Please try later.';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM products WHERE id = p_product AND is_active) THEN
      RETURN false;
    END IF;
    IF p_variant IS NOT NULL AND NOT EXISTS (SELECT 1 FROM product_variants WHERE id = p_variant AND product_id = p_product) THEN
      RETURN false;
    END IF;
    INSERT INTO push_waits (device_id, product_id, variant_id) VALUES (v_device, p_product, p_variant) ON CONFLICT DO NOTHING;
  ELSIF p_on IS FALSE THEN
    DELETE FROM push_waits WHERE device_id = v_device AND product_id = p_product AND variant_id IS NOT DISTINCT FROM p_variant;
  END IF;
  RETURN EXISTS (SELECT 1 FROM push_waits
                 WHERE device_id = v_device AND product_id = p_product AND variant_id IS NOT DISTINCT FROM p_variant);
END;
$$;

-- ------------------------------------------------------------------
-- 6. The admin page (Super Admin only)
-- ------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_push_overview()
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'Not authorized.';
  END IF;
  RETURN jsonb_build_object(
    'ready', EXISTS (SELECT 1 FROM push_config),
    'phones', (SELECT count(*) FROM push_devices),
    'offer_phones', (SELECT count(*) FROM push_devices WHERE offers),
    'sent_week', (SELECT count(*) FROM push_sends WHERE state = 'sent' AND kind <> 'test' AND sent_at > now() - interval '7 days'),
    'kinds', (SELECT jsonb_object_agg(w.kind, jsonb_build_object('on', w.is_on,
                'sent', (SELECT count(*) FROM push_sends s WHERE s.kind = w.kind AND s.state = 'sent'),
                'tapped', (SELECT count(*) FROM push_sends s WHERE s.kind = w.kind AND s.tapped_at IS NOT NULL)))
              FROM push_switches w));
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_push_switch(p_kind text, p_on boolean)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'Not authorized.';
  END IF;
  UPDATE push_switches SET is_on = p_on WHERE kind = p_kind;
  RETURN FOUND;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_push_test(p_key text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_device uuid;
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'Not authorized.';
  END IF;
  SELECT id INTO v_device FROM push_devices WHERE key_hash = push_hash(p_key);
  IF v_device IS NULL THEN
    RETURN false;
  END IF;
  PERFORM push_to_device(v_device, 'test', 'It works!', 'This is how your customers will see a message from NAEEM''S.',
                         '/admin?tab=notifications', 'test:' || gen_random_uuid());
  PERFORM push_kick();
  RETURN true;
END;
$$;

-- ------------------------------------------------------------------
-- 7. For the push-send function only
-- ------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.push_claim(p_limit integer DEFAULT 100)
RETURNS TABLE (id uuid, endpoint text, p256dh text, auth text, title text, body text, url text, tag text)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  WITH pick AS (
    SELECT s.id FROM push_sends s
    WHERE s.device_id IS NOT NULL AND s.attempts < 3
      AND ((s.state = 'waiting' AND s.send_after <= now())
        OR (s.state = 'sending' AND s.claimed_at < now() - interval '10 minutes'))
    ORDER BY s.created_at
    LIMIT LEAST(GREATEST(p_limit, 1), 200)
    FOR UPDATE SKIP LOCKED
  ), took AS (
    UPDATE push_sends s SET state = 'sending', claimed_at = now(), attempts = s.attempts + 1
    FROM pick WHERE s.id = pick.id
    RETURNING s.id, s.device_id, s.notice_id, s.url
  )
  SELECT t.id, d.endpoint, d.p256dh, d.auth, n.title, n.body,
         t.url || CASE WHEN position('?' IN t.url) > 0 THEN '&' ELSE '?' END || 'n=' || t.id,
         CASE WHEN n.order_id IS NOT NULL THEN 'order-' || n.order_id ELSE n.kind END
  FROM took t JOIN push_devices d ON d.id = t.device_id JOIN push_notices n ON n.id = t.notice_id;
$$;

-- p_result: 'sent', 'retry', 'failed' or 'gone' (the phone took its yes back).
CREATE OR REPLACE FUNCTION public.push_result(p_id uuid, p_result text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_device uuid;
BEGIN
  UPDATE push_sends SET
    state = CASE WHEN p_result = 'sent' THEN 'sent'
                 WHEN p_result = 'retry' AND attempts < 3 THEN 'waiting'
                 ELSE 'failed' END,
    sent_at = CASE WHEN p_result = 'sent' THEN now() ELSE sent_at END,
    send_after = CASE WHEN p_result = 'retry' THEN now() + interval '10 minutes' ELSE send_after END
  WHERE id = p_id
  RETURNING device_id INTO v_device;
  IF p_result = 'gone' AND v_device IS NOT NULL THEN
    DELETE FROM push_devices WHERE id = v_device;
  END IF;
END;
$$;

-- ------------------------------------------------------------------
-- 8. The timer, every 15 minutes: works out who should get a cart
--    reminder, "it's back", a campaign start or a "we miss you", and wakes
--    the sender only when something is waiting.
-- ------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.push_tick(p_now timestamptz DEFAULT now())
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  r record;
BEGIN
  DELETE FROM push_follow_codes WHERE created_at < now() - interval '1 day';
  -- A parcel message a day late helps nobody.
  UPDATE push_sends SET state = 'expired'
   WHERE state IN ('waiting', 'sending') AND created_at < now() - interval '1 day';

  IF push_offer_hours(p_now) THEN
    IF push_is_on('back_in_stock') THEN
      FOR r IN SELECT w.device_id, w.product_id, w.variant_id, w.created_at, p.slug
               FROM push_waits w JOIN products p ON p.id = w.product_id
               WHERE push_can_buy(w.product_id, w.variant_id) LOOP
        PERFORM push_to_device(r.device_id, 'back_in_stock', 'It''s back! 🎉',
          'The one you asked for is in stock again. It may not wait long.', '/product/' || r.slug,
          'back:' || r.device_id || ':' || r.product_id || ':' || COALESCE(r.variant_id::text, '') || ':' || extract(epoch FROM r.created_at));
        DELETE FROM push_waits WHERE device_id = r.device_id AND product_id = r.product_id AND variant_id IS NOT DISTINCT FROM r.variant_id;
      END LOOP;
    END IF;

    IF push_is_on('campaign') THEN
      FOR r IN SELECT c.id AS campaign_id, c.name, c.slug, d.id AS device_id
               FROM campaigns c CROSS JOIN push_devices d
               WHERE c.is_enabled AND c.starts_at <= p_now AND c.starts_at > p_now - interval '1 day' AND p_now < c.ends_at
                 AND d.offers
                 AND NOT EXISTS (SELECT 1 FROM push_notices n WHERE n.dedupe_key = 'campaign:' || c.id || ':' || d.id)
               ORDER BY c.starts_at LOOP
        IF push_offer_room(r.device_id) THEN
          PERFORM push_to_device(r.device_id, 'campaign', r.name || ' is live ✨',
            'Special prices are open now. Come and take a look before they go.', '/campaign/' || r.slug,
            'campaign:' || r.campaign_id || ':' || r.device_id);
        END IF;
      END LOOP;
    END IF;

    IF push_is_on('cart') THEN
      FOR r IN SELECT d.id FROM push_devices d
               WHERE d.offers AND d.cart_items > 0
                 AND d.cart_at <= p_now - interval '3 hours' AND d.cart_at > p_now - interval '1 day'
                 AND (d.cart_notice_at IS NULL OR d.cart_notice_at < p_now - interval '7 days') LOOP
        IF push_offer_room(r.id) THEN
          PERFORM push_to_device(r.id, 'cart', 'Your cart is waiting 🛒',
            'You picked some good things and left them here. They are starting to feel lonely.', '/cart',
            'cart:' || r.id || ':' || extract(epoch FROM p_now));
          UPDATE push_devices SET cart_notice_at = p_now WHERE id = r.id;
        END IF;
      END LOOP;
    END IF;

    IF push_is_on('away') THEN
      FOR r IN SELECT d.id FROM push_devices d
               WHERE d.offers AND d.last_seen_at < p_now - interval '45 days'
                 AND (d.away_notice_at IS NULL OR d.away_notice_at < d.last_seen_at) LOOP
        IF push_offer_room(r.id) THEN
          PERFORM push_to_device(r.id, 'away', 'Did we do something wrong? 🥀',
            'We haven''t seen you in 45 days. By our maths, the bottle is empty.', '/shop',
            'away:' || r.id || ':' || extract(epoch FROM p_now));
          UPDATE push_devices SET away_notice_at = p_now WHERE id = r.id;
        END IF;
      END LOOP;
    END IF;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM push_config)
     OR EXISTS (SELECT 1 FROM push_sends s WHERE s.device_id IS NOT NULL AND s.attempts < 3
                AND ((s.state = 'waiting' AND s.send_after <= now())
                  OR (s.state = 'sending' AND s.claimed_at < now() - interval '10 minutes'))) THEN
    PERFORM push_kick();
    RETURN 1;
  END IF;
  RETURN 0;
END;
$$;

-- ------------------------------------------------------------------
-- 9. Who may call what
-- ------------------------------------------------------------------
DO $grants$
DECLARE
  f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig, p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
           WHERE n.nspname = 'public' AND (p.proname LIKE 'push\_%' OR p.proname LIKE 'admin\_push\_%' OR p.proname = 'my_notices') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f.sig);
    IF f.proname IN ('push_public_key', 'push_save_device', 'push_touch', 'push_set', 'push_link_orders', 'push_follow_code',
                     'push_follow', 'my_notices', 'push_tapped', 'push_cart', 'push_wait') THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO anon, authenticated', f.sig);
    ELSIF f.proname LIKE 'admin\_push\_%' THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f.sig);
    ELSIF f.proname IN ('push_send_secret', 'push_claim', 'push_result') THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f.sig);
    END IF;
  END LOOP;
END
$grants$;

CREATE EXTENSION IF NOT EXISTS pg_cron;
SELECT cron.schedule('push-tick', '*/15 * * * *', 'SELECT public.push_tick()');

COMMIT;

-- Wakes the sender once now, so it makes its keys.
SELECT public.push_tick();
NOTIFY pgrst, 'reload schema';

SELECT 'Fix 174: notifications ready' AS result;
