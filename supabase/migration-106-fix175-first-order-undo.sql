-- Undo of Fix 175. Saved orders keep their ৳50. The FIRST-ORDER code is
-- switched off (not deleted: old orders name it).
BEGIN;
DROP TRIGGER IF EXISTS first_order_guard ON public.orders;
DROP TRIGGER IF EXISTS guest_order_to_owner ON public.guest_orders;
UPDATE promo_codes SET active = false WHERE code = 'FIRST-ORDER';
DROP POLICY IF EXISTS promo_codes_first_order_hidden ON promo_codes;
DROP FUNCTION IF EXISTS public.my_first_order_coupon(text);
DROP FUNCTION IF EXISTS public.first_order_offer();
DROP FUNCTION IF EXISTS public.first_order_guard();
DROP FUNCTION IF EXISTS public.first_order_ok(uuid, text);
DROP FUNCTION IF EXISTS public.first_order_live();
DROP FUNCTION IF EXISTS public.first_order_rule();
DROP FUNCTION IF EXISTS public.guest_order_to_owner();
DROP FUNCTION IF EXISTS public.phone_owner(text);
DROP FUNCTION IF EXISTS public.follow_code_claim(text);
DROP TABLE IF EXISTS public.first_order_offers;

-- The three functions as they were (Fix 170 and Fix 174).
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

ALTER TABLE public.guest_orders DROP COLUMN IF EXISTS token_hash2;
ALTER TABLE public.push_follow_codes DROP COLUMN IF EXISTS claimed_at;
COMMIT;
NOTIFY pgrst, 'reload schema';
SELECT 'Fix 175 undone' AS result;
