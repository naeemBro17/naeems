-- Batch 81: campaign bundles, part 2 (customers can buy a bundle).
-- Needs migration-080 (campaign_bundles). Safe to run more than once.
--
-- 1. order_items gets bundle_id and bundle_name (a copy of the name, so an
--    order still reads correctly after the bundle is renamed or deleted).
-- 2. bundle_expand_items(): the cart sends a bundle as
--    {"bundle_id": "...", "quantity": N}; this turns it into one line per
--    product with its share of the bundle price, worked out here. The
--    browser never sends a price.
-- 3. admin_save_campaign_bundles(): keeps the id of a bundle that is saved
--    again (it used to delete and re-create every bundle on each Save, which
--    would empty bundle_id on past orders and break bundles in carts).
-- 4. place_order_core(): today's live definition (Batch 78) with only the
--    Batch 81 lines added.

BEGIN;

-- 1 -------------------------------------------------------------------------
ALTER TABLE order_items ADD COLUMN IF NOT EXISTS bundle_id   uuid REFERENCES campaign_bundles(id) ON DELETE SET NULL;
ALTER TABLE order_items ADD COLUMN IF NOT EXISTS bundle_name text;
CREATE INDEX IF NOT EXISTS order_items_bundle ON order_items (bundle_id) WHERE bundle_id IS NOT NULL;

-- 2 -------------------------------------------------------------------------
-- Every refusal says the same words on purpose: never which rule failed.
CREATE OR REPLACE FUNCTION bundle_expand_items(p_items jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_out      jsonb := '[]'::jsonb;
  v_item     jsonb;
  v_bundle   campaign_bundles%ROWTYPE;
  v_qty      integer;
  v_bi       record;
  v_vid      uuid;
  v_retail   numeric(10,2);
  v_offer    numeric(10,2);
  v_camp     uuid;
  v_price    numeric(10,2);
  v_normal   numeric(10,2);
  v_pids     uuid[];
  v_vids     uuid[];
  v_prices   numeric(10,2)[];
  v_normals  numeric(10,2)[];
  v_sum      numeric(10,2);
  v_used     numeric(10,2);
  v_share    numeric(10,2);
  v_n        integer;
  v_i        integer;
BEGIN
  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items)
  LOOP
    IF NOT (v_item ? 'bundle_id') THEN
      -- A normal line passes through, minus any bundle price fields: only
      -- this function may set them, never the browser.
      v_out := v_out || jsonb_build_array(v_item - 'bundle_unit_price' - 'bundle_campaign_id' - 'bundle_normal' - 'bundle_name');
      CONTINUE;
    END IF;

    v_qty := (v_item->>'quantity')::integer;
    IF v_qty IS NULL OR v_qty <= 0 THEN
      RAISE EXCEPTION 'Invalid item in your cart.';
    END IF;

    SELECT b.* INTO v_bundle
    FROM campaign_bundles b
    JOIN campaigns c ON c.id = b.campaign_id
    WHERE b.id = (v_item->>'bundle_id')::uuid
      AND b.is_live
      AND c.is_enabled AND c.starts_at <= now() AND now() < c.ends_at;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'This bundle is no longer available.';
    END IF;

    v_pids := '{}'::uuid[];
    v_vids := '{}'::uuid[];
    v_prices := '{}'::numeric[];
    v_normals := '{}'::numeric[];
    v_sum := 0;

    FOR v_bi IN
      SELECT i.* FROM campaign_bundle_items i WHERE i.bundle_id = v_bundle.id ORDER BY i.sort_order, i.id
    LOOP
      IF v_bi.quantity <> 1 THEN
        RAISE EXCEPTION 'This bundle is no longer available.';
      END IF;
      v_vid := CASE WHEN v_bi.variant_id = v_bi.product_id THEN NULL ELSE v_bi.variant_id END;
      IF v_vid IS NOT NULL THEN
        SELECT pv.retail_price, pv.offer_price INTO v_retail, v_offer
        FROM product_variants pv WHERE pv.id = v_vid AND pv.product_id = v_bi.product_id;
      ELSE
        SELECT p.retail_price, p.offer_price INTO v_retail, v_offer
        FROM products p WHERE p.id = v_bi.product_id;
      END IF;
      -- NOT FOUND here is about the SELECT just above (either branch).
      IF NOT FOUND THEN
        RAISE EXCEPTION 'This bundle is no longer available.';
      END IF;

      SELECT s.campaign_id, s.price, s.normal INTO v_camp, v_price, v_normal
      FROM campaign_sale_price(v_bi.product_id, v_vid, v_retail, v_offer) s;
      -- Every product must still be on sale in THIS bundle's campaign.
      IF v_camp IS DISTINCT FROM v_bundle.campaign_id THEN
        RAISE EXCEPTION 'This bundle is no longer available.';
      END IF;

      v_pids := v_pids || v_bi.product_id;
      v_vids := v_vids || v_vid;
      v_prices := v_prices || v_price;
      v_normals := v_normals || v_normal;
      v_sum := v_sum + v_price;
    END LOOP;

    v_n := COALESCE(array_length(v_pids, 1), 0);
    IF v_n < 2 OR v_bundle.bundle_price >= v_sum THEN
      RAISE EXCEPTION 'This bundle is no longer available.';
    END IF;

    -- Split the bundle price over the products in proportion to their
    -- campaign prices, whole taka, and the rounding leftover goes on the
    -- LAST product so the lines add up to exactly the bundle price.
    v_used := 0;
    FOR v_i IN 1..v_n LOOP
      IF v_i < v_n THEN
        v_share := round(v_bundle.bundle_price * v_prices[v_i] / v_sum);
      ELSE
        v_share := v_bundle.bundle_price - v_used;
      END IF;
      IF v_share < 1 THEN
        RAISE EXCEPTION 'This bundle is no longer available.';
      END IF;
      v_used := v_used + v_share;
      v_out := v_out || jsonb_build_array(jsonb_build_object(
        'product_id', v_pids[v_i],
        'variant_id', v_vids[v_i],
        'quantity', v_qty,
        'bundle_id', v_bundle.id,
        'bundle_name', v_bundle.name,
        'bundle_unit_price', v_share,
        'bundle_campaign_id', v_bundle.campaign_id,
        'bundle_normal', v_normals[v_i]));
    END LOOP;
  END LOOP;
  RETURN v_out;
END;
$$;
REVOKE ALL ON FUNCTION bundle_expand_items(jsonb) FROM PUBLIC, anon, authenticated;

-- 3 -------------------------------------------------------------------------
-- Same rules and the same shape as Batch 80. New: a bundle sent with the
-- "id" of one of THIS campaign's bundles is updated in place (its id stays);
-- bundles left out of the list are deleted; any other bundle is new.
CREATE OR REPLACE FUNCTION admin_save_campaign_bundles(p_campaign_id uuid, p_bundles jsonb)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  b jsonb;
  it jsonb;
  v_bundle_id uuid;
  v_order int := 0;
  v_item_order int;
  v_count int;
  v_keep uuid[] := '{}'::uuid[];
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'Only the Super Admin can manage campaigns.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM campaigns WHERE id = p_campaign_id) THEN
    RAISE EXCEPTION 'Campaign not found.';
  END IF;
  IF jsonb_typeof(p_bundles) <> 'array' THEN
    RAISE EXCEPTION 'Bundles must be a list.';
  END IF;

  -- The ids sent that really are this campaign's bundles (each once).
  SELECT COALESCE(array_agg(DISTINCT cb.id), '{}'::uuid[]) INTO v_keep
  FROM jsonb_array_elements(p_bundles) e
  JOIN campaign_bundles cb
    ON cb.campaign_id = p_campaign_id
   AND cb.id::text = e->>'id';

  DELETE FROM campaign_bundles WHERE campaign_id = p_campaign_id AND NOT (id = ANY (v_keep));

  FOR b IN SELECT * FROM jsonb_array_elements(p_bundles) LOOP
    v_count := COALESCE(jsonb_array_length(b->'items'), 0);
    IF v_count < 2 THEN
      RAISE EXCEPTION 'A bundle needs at least 2 products.';
    END IF;

    v_bundle_id := NULL;
    IF (b->>'id') IS NOT NULL AND (b->>'id') IN (SELECT k::text FROM unnest(v_keep) k) THEN
      v_bundle_id := (b->>'id')::uuid;
      -- A second bundle with the same id in one list is saved as a new one.
      v_keep := array_remove(v_keep, v_bundle_id);
      UPDATE campaign_bundles
      SET name = btrim(b->>'name'),
          bundle_price = (b->>'bundle_price')::numeric,
          is_live = COALESCE((b->>'is_live')::boolean, false),
          sort_order = v_order
      WHERE id = v_bundle_id;
      DELETE FROM campaign_bundle_items WHERE bundle_id = v_bundle_id;
    ELSE
      INSERT INTO campaign_bundles (campaign_id, name, bundle_price, is_live, sort_order)
      VALUES (p_campaign_id,
              btrim(b->>'name'),
              (b->>'bundle_price')::numeric,
              COALESCE((b->>'is_live')::boolean, false),
              v_order)
      RETURNING id INTO v_bundle_id;
    END IF;
    v_order := v_order + 1;

    v_item_order := 0;
    FOR it IN SELECT * FROM jsonb_array_elements(b->'items') LOOP
      IF NOT EXISTS (
        SELECT 1 FROM campaign_items ci
        WHERE ci.campaign_id = p_campaign_id AND ci.product_id = (it->>'product_id')::uuid
      ) THEN
        RAISE EXCEPTION 'Every bundle product must be part of this campaign.';
      END IF;
      INSERT INTO campaign_bundle_items (bundle_id, product_id, variant_id, quantity, sort_order)
      VALUES (v_bundle_id,
              (it->>'product_id')::uuid,
              NULLIF(it->>'variant_id', '')::uuid,
              COALESCE((it->>'quantity')::int, 1),
              v_item_order);
      v_item_order := v_item_order + 1;
    END LOOP;
  END LOOP;
END;
$$;
REVOKE ALL ON FUNCTION admin_save_campaign_bundles(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION admin_save_campaign_bundles(uuid, jsonb) TO authenticated;

-- 4 -------------------------------------------------------------------------
-- place_order_core: the live Batch 78 definition with only the Batch 81
-- lines (marked "Batch 81"). Promo codes and the advance discount already
-- skip a line with a campaign_id; free delivery counts it at its price.
CREATE OR REPLACE FUNCTION public.place_order_core(p_items jsonb, p_full_name text, p_phone text, p_division text, p_district text, p_thana text, p_address_line text, p_delivery_zone text, p_payment_method text, p_bkash_trx_id text DEFAULT NULL::text, p_bkash_sender text DEFAULT NULL::text, p_promo_code text DEFAULT NULL::text, p_customer_note text DEFAULT NULL::text, p_store_wallet numeric DEFAULT 0)
 RETURNS TABLE(order_id uuid, order_number text, total numeric, discount numeric, advance_discount numeric, store_wallet numeric)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_uid              uuid := auth.uid();
  v_item             jsonb;
  v_product_id       uuid;
  v_variant_id       uuid;
  v_quantity         integer;
  v_unit_price       numeric(10,2);
  v_product_name     text;
  v_variant_label    text;
  v_image_url        text;
  v_is_active        boolean;
  v_stock_quantity   integer;
  v_in_stock_flag    boolean;
  v_keep             boolean;
  v_region           text;
  v_size             text;
  v_subtotal         numeric(10,2) := 0;
  v_delivery_fee     numeric(10,2);
  v_discount         numeric(10,2) := 0;
  v_advance          numeric(10,2) := 0;
  v_advance_type     text;
  v_advance_value    numeric(10,2);
  v_total            numeric(10,2);
  v_promo_row        promo_codes%ROWTYPE;
  v_promo_ok         boolean;
  v_order_id         uuid;
  v_order_number     text;
  v_item_count       integer := 0;
  -- Batch 51
  v_mode_on          boolean := inventory_mode_on();
  v_no_limit         boolean := is_wholesaler_or_admin();
  v_limit            integer := order_limit_per_item();
  v_already          integer;
  v_have             integer;
  v_short            integer;
  v_take             integer;
  v_buys_later       boolean := false;
  v_line             record;
  v_item_id          uuid;
  -- Batch 60
  v_method           text := p_payment_method;
  v_trx              text := p_bkash_trx_id;
  v_sender           text := p_bkash_sender;
  v_wallet_key       text;
  v_wallet_ask       numeric(12,2) := round(GREATEST(COALESCE(p_store_wallet, 0), 0), 2);
  v_wallet           numeric(12,2) := 0;
  v_pay_before       numeric(12,2);
  v_left             numeric(12,2);
  v_wallet_taken     numeric(12,2) := 0;
  -- Batch 66
  v_retail           numeric(10,2);
  v_offer            numeric(10,2);
  v_campaign_id      uuid;
  v_campaign_normal  numeric(10,2);
  v_sale_price       numeric(10,2);
  v_promo_base       numeric(10,2) := 0;
  -- Batch 78
  v_free_from        numeric(10,2);
  -- Batch 81
  v_items            jsonb;
  v_bundle_id        uuid;
  v_bundle_name      text;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'You must be signed in to place an order.';
  END IF;

  IF p_payment_method NOT IN ('cod', 'bkash', 'nagad') THEN
    RAISE EXCEPTION 'Invalid payment method.';
  END IF;
  IF p_payment_method = 'bkash' AND (p_bkash_trx_id IS NULL OR trim(p_bkash_trx_id) = '') THEN
    RAISE EXCEPTION 'A bKash Transaction ID is required for bKash payment.';
  END IF;
  IF p_payment_method = 'nagad' AND (p_bkash_trx_id IS NULL OR trim(p_bkash_trx_id) = '') THEN
    RAISE EXCEPTION 'A Nagad Transaction ID is required for Nagad payment.';
  END IF;
  IF p_delivery_zone NOT IN ('inside_dhaka', 'outside_dhaka') THEN
    RAISE EXCEPTION 'Invalid delivery zone.';
  END IF;
  IF p_full_name IS NULL OR trim(p_full_name) = '' THEN
    RAISE EXCEPTION 'Full name is required.';
  END IF;
  IF p_address_line IS NULL OR trim(p_address_line) = '' THEN
    RAISE EXCEPTION 'Delivery address is required.';
  END IF;
  IF jsonb_typeof(p_items) IS DISTINCT FROM 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'Your cart is empty.';
  END IF;
  -- Batch 81: a bundle becomes one line per product, priced here.
  v_items := bundle_expand_items(p_items);

  -- Batch 60: the wallet is checked again here (the screen is never
  -- trusted). The lock holds until the order is saved.
  IF v_wallet_ask > 0 THEN
    v_wallet_key := store_wallet_my_key();
    IF v_wallet_key IS NULL THEN
      RAISE EXCEPTION 'Your wallet balance changed. Please check and try again.';
    END IF;
    PERFORM store_wallet_lock(v_wallet_key);
    IF v_wallet_ask > store_wallet_balance(v_wallet_key) + 0.004 THEN
      RAISE EXCEPTION 'Your wallet balance changed. Please check and try again.';
    END IF;
  END IF;

  SELECT COALESCE(
    (SELECT value::numeric FROM app_settings WHERE key = 'delivery_fee_' || p_delivery_zone),
    CASE WHEN p_delivery_zone = 'inside_dhaka' THEN 80 ELSE 130 END
  ) INTO v_delivery_fee;

  CREATE TEMP TABLE IF NOT EXISTS _place_lines (
    seq           serial,
    product_id    uuid,
    variant_id    uuid,
    product_name  text,
    variant_label text,
    image_url     text,
    unit_price    numeric(10,2),
    quantity      integer,
    line_total    numeric(10,2),
    keep_selling  boolean,
    short_qty     integer,
    tracked       boolean,
    campaign_id   uuid,
    campaign_normal numeric(10,2),
    bundle_id     uuid,
    bundle_name   text
  ) ON COMMIT DROP;
  -- Batch 66: a temp table left from an earlier order in this session
  -- (same transaction) lacks the two new columns.
  ALTER TABLE _place_lines ADD COLUMN IF NOT EXISTS campaign_id uuid;
  ALTER TABLE _place_lines ADD COLUMN IF NOT EXISTS campaign_normal numeric(10,2);
  ALTER TABLE _place_lines ADD COLUMN IF NOT EXISTS bundle_id uuid;
  ALTER TABLE _place_lines ADD COLUMN IF NOT EXISTS bundle_name text;
  TRUNCATE _place_lines;

  FOR v_item IN SELECT * FROM jsonb_array_elements(v_items)
  LOOP
    v_item_count := v_item_count + 1;
    v_product_id := (v_item->>'product_id')::uuid;
    v_variant_id := NULLIF(v_item->>'variant_id', '')::uuid;
    -- Batch 45 Part 3: the product's own size is picked as an option whose
    -- id is the product's id. It is the product row, not an option row.
    IF v_variant_id = v_product_id THEN
      v_variant_id := NULL;
    END IF;
    v_quantity   := (v_item->>'quantity')::integer;

    IF v_product_id IS NULL OR v_quantity IS NULL OR v_quantity <= 0 THEN
      RAISE EXCEPTION 'Invalid item in your cart.';
    END IF;

    IF v_variant_id IS NOT NULL THEN
      SELECT
        CASE WHEN pv.offer_price IS NOT NULL AND pv.offer_price < pv.retail_price
             THEN pv.offer_price ELSE pv.retail_price END,
        pv.stock_quantity,
        pv.in_stock,
        pv.region,
        pv.size,
        COALESCE(pv.image_url, p.image_url),
        p.name,
        p.is_active,
        p.keep_selling
      INTO v_unit_price, v_stock_quantity, v_in_stock_flag, v_region, v_size,
           v_image_url, v_product_name, v_is_active, v_keep
      FROM product_variants pv
      JOIN products p ON p.id = pv.product_id
      WHERE pv.id = v_variant_id AND pv.product_id = v_product_id;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'One of the items in your cart is no longer available.';
      END IF;
      -- Batch 62: a size hidden from the shop cannot be ordered there.
      IF EXISTS (SELECT 1 FROM product_variants hv WHERE hv.id = v_variant_id AND NOT hv.is_visible) THEN
        RAISE EXCEPTION 'This size is no longer available.';
      END IF;
      v_variant_label := NULLIF(trim(both ' ' from concat_ws(' · ', NULLIF(v_region, ''), NULLIF(v_size, ''))), '');
      -- Batch 66: a live campaign's sale price.
      SELECT pv.retail_price, pv.offer_price INTO v_retail, v_offer FROM product_variants pv WHERE pv.id = v_variant_id;
      SELECT s.campaign_id, s.price, s.normal INTO v_campaign_id, v_sale_price, v_campaign_normal
      FROM campaign_sale_price(v_product_id, v_variant_id, v_retail, v_offer) s;
      IF v_campaign_id IS NOT NULL THEN
        v_unit_price := v_sale_price;
      ELSE
        v_campaign_normal := NULL;
      END IF;
    ELSE
      SELECT
        CASE WHEN p.offer_price IS NOT NULL AND p.offer_price < p.retail_price
             THEN p.offer_price ELSE p.retail_price END,
        p.stock_quantity,
        (p.stock_status <> 'out_of_stock'),
        p.image_url,
        p.name,
        p.is_active,
        p.keep_selling
      INTO v_unit_price, v_stock_quantity, v_in_stock_flag, v_image_url, v_product_name, v_is_active, v_keep
      FROM products p
      WHERE p.id = v_product_id;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'One of the items in your cart is no longer available.';
      END IF;
      v_variant_label := NULL;
      -- Batch 66: a live campaign's sale price.
      SELECT p.retail_price, p.offer_price INTO v_retail, v_offer FROM products p WHERE p.id = v_product_id;
      SELECT s.campaign_id, s.price, s.normal INTO v_campaign_id, v_sale_price, v_campaign_normal
      FROM campaign_sale_price(v_product_id, NULL, v_retail, v_offer) s;
      IF v_campaign_id IS NOT NULL THEN
        v_unit_price := v_sale_price;
      ELSE
        v_campaign_normal := NULL;
      END IF;
    END IF;

    -- Batch 81: a bundle line costs its share of the bundle price.
    IF v_item ? 'bundle_unit_price' THEN
      v_unit_price      := (v_item->>'bundle_unit_price')::numeric;
      v_campaign_id     := (v_item->>'bundle_campaign_id')::uuid;
      v_campaign_normal := (v_item->>'bundle_normal')::numeric;
      v_bundle_id       := (v_item->>'bundle_id')::uuid;
      v_bundle_name     := v_item->>'bundle_name';
    ELSE
      v_bundle_id   := NULL;
      v_bundle_name := NULL;
    END IF;

    IF NOT v_is_active THEN
      RAISE EXCEPTION '"%" is no longer available.', v_product_name;
    END IF;

    SELECT COALESCE(sum(l.quantity), 0) INTO v_already
    FROM _place_lines l
    WHERE l.product_id = v_product_id AND l.variant_id IS NOT DISTINCT FROM v_variant_id;

    -- Batch 51: the order limit (Admin → Settings). Wholesalers have none.
    IF NOT v_no_limit AND v_already + v_quantity > v_limit THEN
      RAISE EXCEPTION 'Limit % per order for "%".', v_limit, v_product_name;
    END IF;

    v_short := 0;
    IF v_keep THEN
      -- Never refused for stock. What stock does not cover is bought
      -- after the order (Shopping list).
      v_have := stock_packs_on_hand(v_product_id, v_variant_id, v_already + v_quantity);
      IF v_mode_on THEN
        v_have := v_have - v_already;
      ELSIF v_stock_quantity IS NOT NULL THEN
        -- Off: the stock number, already lowered by earlier lines.
        v_have := GREATEST(v_stock_quantity, 0);
      END IF;
      v_short := GREATEST(v_quantity - GREATEST(v_have, 0), 0);
      IF v_short > 0 THEN
        v_buys_later := true;
      END IF;
    ELSIF v_stock_quantity IS NOT NULL THEN
      IF v_stock_quantity < v_quantity THEN
        RAISE EXCEPTION 'Only % of "%" left in stock.', v_stock_quantity, v_product_name;
      END IF;
    ELSIF NOT v_in_stock_flag THEN
      RAISE EXCEPTION '"%" is out of stock.', v_product_name;
    END IF;

    INSERT INTO _place_lines (product_id, variant_id, product_name, variant_label, image_url, unit_price,
                              quantity, line_total, keep_selling, short_qty, tracked, campaign_id, campaign_normal,
                              bundle_id, bundle_name)
    VALUES (v_product_id, v_variant_id, v_product_name, v_variant_label, v_image_url, v_unit_price,
            v_quantity, v_unit_price * v_quantity, v_keep, v_short, v_stock_quantity IS NOT NULL,
            v_campaign_id, v_campaign_normal, v_bundle_id, v_bundle_name);

    v_subtotal := v_subtotal + (v_unit_price * v_quantity);
    IF v_campaign_id IS NULL THEN
      v_promo_base := v_promo_base + (v_unit_price * v_quantity);
    END IF;

    IF v_stock_quantity IS NOT NULL THEN
      -- Off: the stock number goes down only by what it covers. On: the
      -- number follows the lots anyway (inventory_force_*_stock).
      v_take := CASE WHEN v_mode_on THEN v_quantity ELSE v_quantity - v_short END;
      IF v_variant_id IS NOT NULL THEN
        UPDATE product_variants SET stock_quantity = GREATEST(stock_quantity - v_take, 0) WHERE id = v_variant_id;
      ELSE
        UPDATE products SET stock_quantity = GREATEST(stock_quantity - v_take, 0) WHERE id = v_product_id;
      END IF;
    END IF;
  END LOOP;

  -- Batch 78: a live campaign's free delivery. The products' total after
  -- sale prices, before the promo code, the advance discount and the
  -- wallet, at or above the amount: delivery is ৳0 (both zones). The
  -- courier still bills its charge; only what the customer pays changes.
  v_free_from := campaign_free_delivery_from();
  IF v_free_from IS NOT NULL AND v_subtotal >= v_free_from THEN
    v_delivery_fee := 0;
  END IF;

  -- Batch 66: the code works only on items not in a campaign; with none
  -- left it is ignored (no discount, not counted, saved as no code).
  IF p_promo_code IS NOT NULL AND trim(p_promo_code) <> '' AND v_promo_base > 0 THEN
    SELECT * INTO v_promo_row FROM promo_codes WHERE lower(code) = lower(trim(p_promo_code));
    IF NOT FOUND OR NOT v_promo_row.active
       OR (v_promo_row.max_uses IS NOT NULL AND v_promo_row.times_used >= v_promo_row.max_uses)
       OR (v_promo_row.expires_at IS NOT NULL AND v_promo_row.expires_at <= now()) THEN
      RAISE EXCEPTION 'This promo code is no longer valid.';
    END IF;

    v_discount := CASE WHEN v_promo_row.discount_type = 'percent'
                        THEN v_promo_base * v_promo_row.discount_amount / 100
                        ELSE v_promo_row.discount_amount END;
    v_discount := LEAST(GREATEST(v_discount, 0), v_promo_base);

    SELECT increment_promo_usage(p_promo_code) INTO v_promo_ok;
    IF NOT v_promo_ok THEN
      RAISE EXCEPTION 'This promo code is no longer valid.';
    END IF;
  END IF;

  -- Batch 60: the wallet part comes off first. What is left is paid on
  -- delivery or in advance. Fully paid from the wallet: nothing is left to
  -- pay, so there is no bKash / Nagad payment at all.
  v_pay_before := GREATEST(v_subtotal + v_delivery_fee - v_discount, 0);
  v_wallet := LEAST(v_wallet_ask, v_pay_before);
  v_left := v_pay_before - v_wallet;
  IF v_wallet > 0 AND v_left < 0.01 THEN
    v_method := 'cod';
    v_trx := NULL;
    v_sender := NULL;
  END IF;

  -- Batch 48: paying in advance (bKash / Nagad) takes the advance discount
  -- off the products after the promo code. Delivery is never discounted.
  -- Worked out here from the setting; the browser sends no amount. It is
  -- not a promo code and never touches times_used.
  -- Batch 60: only when the part paid in advance is ৳1,000 or more, and
  -- never on the wallet part (the base is the products' part of what is
  -- left to pay).
  IF v_method IN ('bkash', 'nagad') AND v_left >= 1000 THEN
    SELECT a.amount, a.rule_type, a.rule_value
      INTO v_advance, v_advance_type, v_advance_value
      FROM advance_discount_amount(v_method, LEAST(v_promo_base - v_discount, v_left)) a;
  END IF;
  v_advance := COALESCE(v_advance, 0);
  IF v_advance <= 0 THEN
    v_advance := 0;
    v_advance_type := NULL;
    v_advance_value := NULL;
  END IF;

  v_total := GREATEST(v_subtotal + v_delivery_fee - v_discount - v_advance, 0);
  v_order_number := next_order_number();

  INSERT INTO orders (
    order_number, customer_id, customer_name, customer_phone,
    division, district, thana, address_line,
    delivery_zone, delivery_fee, subtotal, discount, list_value,
    promo_code, total, payment_method, bkash_trx_id, bkash_sender,
    payment_status, customer_note,
    advance_discount, advance_discount_type, advance_discount_value,
    buys_later
  ) VALUES (
    v_order_number, v_uid, trim(p_full_name), p_phone,
    p_division, p_district, p_thana, trim(p_address_line),
    p_delivery_zone, v_delivery_fee, v_subtotal, v_discount + v_advance, v_subtotal,
    CASE WHEN v_promo_base > 0 THEN NULLIF(trim(COALESCE(p_promo_code, '')), '') END, v_total, v_method,
    NULLIF(trim(COALESCE(v_trx, '')), ''), NULLIF(trim(COALESCE(v_sender, '')), ''),
    CASE WHEN v_method IN ('bkash', 'nagad') THEN 'pending_verification' ELSE 'unpaid' END,
    NULLIF(trim(COALESCE(p_customer_note, '')), ''),
    v_advance, v_advance_type, v_advance_value,
    v_buys_later
  )
  RETURNING id INTO v_order_id;

  -- One line at a time, in cart order. Inventory mode On: a keep-selling
  -- line may take more than the lots hold; the rest is recorded as "sold
  -- without stock" (Batch 39). Every other line is refused when short.
  FOR v_line IN SELECT * FROM _place_lines ORDER BY seq LOOP
    PERFORM set_config('inventory.short_ok', CASE WHEN v_line.keep_selling THEN 'on' ELSE '' END, true);
    INSERT INTO order_items (order_id, product_id, variant_id, product_name, variant_label, image_url, unit_price, quantity, line_total, list_price,
                             campaign_id, campaign_normal_price, bundle_id, bundle_name)
    VALUES (v_order_id, v_line.product_id, v_line.variant_id, v_line.product_name, v_line.variant_label,
            v_line.image_url, v_line.unit_price, v_line.quantity, v_line.line_total, v_line.unit_price,
            v_line.campaign_id, v_line.campaign_normal, v_line.bundle_id, v_line.bundle_name)
    RETURNING id INTO v_item_id;
    IF NOT v_mode_on AND v_line.tracked AND v_line.short_qty > 0 THEN
      INSERT INTO order_item_unstocked (order_item_id, qty) VALUES (v_item_id, v_line.short_qty);
      UPDATE order_items
      SET pre_inventory_units = (v_line.quantity - v_line.short_qty) * inventory_pack_size(v_line.product_id, v_line.variant_id)
      WHERE id = v_item_id;
    END IF;
  END LOOP;
  PERFORM set_config('inventory.short_ok', '', true);

  INSERT INTO order_status_history (order_id, old_status, new_status, changed_by)
  VALUES (v_order_id, NULL, 'pending', v_uid);

  IF v_wallet > 0 THEN
    v_wallet_taken := store_wallet_take(v_order_id, v_wallet, v_wallet_key);
    IF v_wallet_taken < v_wallet - 0.004 THEN
      RAISE EXCEPTION 'Your wallet balance changed. Please check and try again.';
    END IF;
  END IF;

  RETURN QUERY SELECT v_order_id, v_order_number, v_total, v_discount + v_advance, v_advance, v_wallet_taken;
END;
$function$;
REVOKE ALL ON FUNCTION public.place_order_core(jsonb, text, text, text, text, text, text, text, text, text, text, text, text, numeric) FROM PUBLIC, anon, authenticated;

COMMIT;
