-- Fix 175: ৳50 off the first order, orders that find their own account,
-- and campaign messages that leave the moment a campaign starts.
-- Paste all of this in the Supabase SQL Editor and Run.
--
-- It adds: one promo code row (FIRST-ORDER), one small table, one extra
-- column on two tables, two triggers and a few functions. It replaces three
-- functions: claim_guest_orders and push_claimed_orders (a second key is
-- accepted) and push_tick (campaign messages also at night). No saved
-- order, price, stock or payment is changed.
--
-- Safe to run more than once. All or nothing.
-- Undo: migration-106-fix175-first-order-undo.sql.

BEGIN;

-- ------------------------------------------------------------------
-- 1. ৳50 off the first order
--    An ordinary promo code, so the price check, the invoice, the order
--    page and cancelling all treat it like any other code. Amount and
--    on/off: Admin → Promo codes → FIRST-ORDER. Smallest order and days:
--    first_order_rule() below.
-- ------------------------------------------------------------------
INSERT INTO promo_codes (code, discount_amount, discount_type, max_uses, active)
VALUES ('FIRST-ORDER', 50, 'fixed', NULL, true)
ON CONFLICT (code) DO NOTHING;

CREATE OR REPLACE FUNCTION public.first_order_rule(OUT code text, OUT min_total numeric, OUT days integer)
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$ SELECT 'FIRST-ORDER'::text, 1500::numeric, 7 $$;

-- When each account's days started: its first visit signed in.
CREATE TABLE IF NOT EXISTS public.first_order_offers (
  user_id     uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  started_at  timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.first_order_offers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.first_order_offers FROM PUBLIC, anon, authenticated;

-- The code cannot be looked up by typing it: checkout adds it by itself.
DROP POLICY IF EXISTS promo_codes_first_order_hidden ON promo_codes;
CREATE POLICY promo_codes_first_order_hidden ON promo_codes AS RESTRICTIVE
  FOR SELECT TO anon, authenticated
  USING (code <> 'FIRST-ORDER' OR is_admin());

-- The code's row when it can be used today: switched on, not expired, and no
-- campaign is running.
CREATE OR REPLACE FUNCTION public.first_order_live()
RETURNS promo_codes
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT p.* FROM promo_codes p
  WHERE p.code = (SELECT r.code FROM first_order_rule() r)
    AND p.active AND p.discount_type = 'fixed' AND p.discount_amount > 0
    AND (p.max_uses IS NULL OR p.times_used < p.max_uses)
    AND (p.expires_at IS NULL OR p.expires_at > now())
    AND NOT EXISTS (SELECT 1 FROM campaigns c WHERE c.is_enabled AND c.starts_at <= now() AND now() < c.ends_at);
$$;

-- Never bought before: neither this account nor this phone number has an
-- order that is not cancelled. And the account's days are not over.
CREATE OR REPLACE FUNCTION public.first_order_ok(p_user uuid, p_phone text)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT p_user IS NOT NULL
    AND EXISTS (SELECT 1 FROM profiles p WHERE p.id = p_user AND p.role = 'customer')
    AND NOT EXISTS (SELECT 1 FROM orders o WHERE o.customer_id = p_user AND o.status <> 'cancelled')
    AND (bd_phone_key(p_phone) IS NULL
         OR NOT EXISTS (SELECT 1 FROM orders o WHERE bd_phone_key(o.customer_phone) = bd_phone_key(p_phone) AND o.status <> 'cancelled'))
    AND COALESCE((SELECT f.started_at FROM first_order_offers f WHERE f.user_id = p_user), now())
        > now() - make_interval(days => (SELECT r.days FROM first_order_rule() r));
$$;

-- For the invitations ("first order ৳50 off"): only the amounts.
CREATE OR REPLACE FUNCTION public.first_order_offer()
RETURNS jsonb
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT jsonb_build_object('amount', l.discount_amount, 'min', r.min_total, 'days', r.days)
  FROM first_order_live() l CROSS JOIN first_order_rule() r
  WHERE l.code IS NOT NULL;
$$;

-- For checkout: this customer's own coupon, or NULL. The first call starts
-- the account's days. NULL never says why.
CREATE OR REPLACE FUNCTION public.my_first_order_coupon(p_phone text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid  uuid := auth.uid();
  v_live promo_codes%ROWTYPE;
  v_rule record;
BEGIN
  IF v_uid IS NULL OR NOT EXISTS (SELECT 1 FROM profiles p WHERE p.id = v_uid AND p.role = 'customer') THEN
    RETURN NULL;
  END IF;
  INSERT INTO first_order_offers (user_id) VALUES (v_uid) ON CONFLICT (user_id) DO NOTHING;
  SELECT * INTO v_live FROM first_order_live();
  IF v_live.code IS NULL OR NOT first_order_ok(v_uid, p_phone) THEN
    RETURN NULL;
  END IF;
  SELECT * INTO v_rule FROM first_order_rule();
  RETURN jsonb_build_object('code', v_live.code, 'amount', v_live.discount_amount, 'min', v_rule.min_total);
END;
$$;

-- The last word, when the order is saved: the browser is never trusted.
CREATE OR REPLACE FUNCTION public.first_order_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_rule record;
  v_live promo_codes%ROWTYPE;
BEGIN
  IF NEW.promo_code IS NULL THEN
    RETURN NEW;
  END IF;
  SELECT * INTO v_rule FROM first_order_rule();
  IF upper(trim(NEW.promo_code)) <> v_rule.code OR is_admin() THEN
    RETURN NEW;
  END IF;
  -- Two orders at the same moment: the second one waits and then sees the first.
  PERFORM pg_advisory_xact_lock(hashtext('first_order:' || COALESCE(NEW.customer_id::text, '')));
  PERFORM pg_advisory_xact_lock(hashtext('first_order:' || COALESCE(bd_phone_key(NEW.customer_phone), '')));
  -- (times_used was just counted for this very order, so the code's own row
  -- is not asked again; place_order_core has checked it.)
  IF NEW.subtotal < v_rule.min_total
     OR EXISTS (SELECT 1 FROM campaigns c WHERE c.is_enabled AND c.starts_at <= now() AND now() < c.ends_at)
     OR NOT first_order_ok(NEW.customer_id, NEW.customer_phone) THEN
    RAISE EXCEPTION 'This promo code is no longer valid.';
  END IF;
  NEW.promo_code := v_rule.code;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS first_order_guard ON public.orders;
CREATE TRIGGER first_order_guard
  BEFORE INSERT ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public.first_order_guard();

-- ------------------------------------------------------------------
-- 2. An order without login goes to the account that owns its number
--    A number belongs to an account once the shop has CONFIRMED an order of
--    that account with it, and it is the number that account uses most.
--    Typing somebody else's number never makes it yours.
-- ------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.phone_owner(p_phone_key text)
RETURNS uuid
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = public
AS $$
  WITH kept AS (
    SELECT o.customer_id, bd_phone_key(o.customer_phone) AS phone, o.created_at
    FROM orders o JOIN profiles p ON p.id = o.customer_id AND p.role = 'customer'
    WHERE o.status IN ('confirmed', 'shipped', 'delivered')
  ), mine AS (
    SELECT k.customer_id, max(k.created_at) AS last_at,
           (SELECT mode() WITHIN GROUP (ORDER BY x.phone) FROM kept x WHERE x.customer_id = k.customer_id) AS main_phone
    FROM kept k WHERE k.phone = p_phone_key
    GROUP BY k.customer_id
  )
  SELECT m.customer_id FROM mine m WHERE p_phone_key IS NOT NULL AND m.main_phone = p_phone_key
  ORDER BY m.last_at DESC LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.guest_order_to_owner()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_owner uuid := phone_owner(NEW.phone_key);
BEGIN
  IF v_owner IS NOT NULL THEN
    UPDATE orders SET customer_id = v_owner WHERE id = NEW.order_id AND customer_id IS NULL;
  END IF;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  -- Finding the account may never stop an order.
  RAISE WARNING 'guest_order_to_owner failed: %', SQLERRM;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS guest_order_to_owner ON public.guest_orders;
CREATE TRIGGER guest_order_to_owner
  AFTER INSERT ON public.guest_orders
  FOR EACH ROW EXECUTE FUNCTION public.guest_order_to_owner();

-- ------------------------------------------------------------------
-- 3. From Messenger to Chrome: the one-time code in the link also carries
--    the right to add that order to an account (a second key, so the first
--    browser keeps working too).
-- ------------------------------------------------------------------
ALTER TABLE public.guest_orders ADD COLUMN IF NOT EXISTS token_hash2 text;
ALTER TABLE public.push_follow_codes ADD COLUMN IF NOT EXISTS claimed_at timestamptz;

CREATE OR REPLACE FUNCTION public.follow_code_claim(p_code text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order uuid;
  v_token text := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
BEGIN
  UPDATE push_follow_codes SET claimed_at = now()
   WHERE code_hash = push_hash(p_code) AND claimed_at IS NULL AND created_at > now() - interval '1 day'
  RETURNING order_id INTO v_order;
  IF v_order IS NULL THEN
    RETURN NULL;
  END IF;
  UPDATE guest_orders SET token_hash2 = encode(sha256(convert_to(v_token, 'UTF8')), 'hex')
   WHERE order_id = v_order AND claimed_by IS NULL;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  RETURN jsonb_build_object('order_id', v_order, 'token', v_token);
END;
$$;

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
  WHERE encode(sha256(convert_to(COALESCE(c->>'token', ''), 'UTF8')), 'hex') IN (g.token_hash, g.token_hash2);
$$;

CREATE OR REPLACE FUNCTION public.claim_guest_orders(p_claims jsonb)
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
       AND encode(sha256(convert_to(COALESCE(v_claim->>'token', ''), 'UTF8')), 'hex') IN (g.token_hash, g.token_hash2)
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

-- ------------------------------------------------------------------
-- 4. The notification timer (Fix 174)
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

  -- Fix 175: a campaign's message leaves when the campaign starts, also at
  -- night. The other offers still wait for the day.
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
-- 5. Who may call what
-- ------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.first_order_rule() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.first_order_live() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.first_order_ok(uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.first_order_guard() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.phone_owner(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.guest_order_to_owner() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.push_claimed_orders(jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.push_tick(timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.first_order_offer() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.first_order_offer() TO anon, authenticated;
REVOKE ALL ON FUNCTION public.my_first_order_coupon(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.my_first_order_coupon(text) TO authenticated;
REVOKE ALL ON FUNCTION public.follow_code_claim(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.follow_code_claim(text) TO anon, authenticated;
REVOKE ALL ON FUNCTION public.claim_guest_orders(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.claim_guest_orders(jsonb) TO authenticated;

COMMIT;

NOTIFY pgrst, 'reload schema';

SELECT 'Fix 175: first order offer ready' AS result;
