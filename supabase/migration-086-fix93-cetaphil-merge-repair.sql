-- Fix 93: one-time repair after "Cetaphil Moisturizing Cream 85g" (B) was
-- merged into "Cetaphil Moisturizing Cream (Canada)85gm" (A) on 15 Dec 2026.
--
-- What went wrong:
--   * B sold 1 piece with no stock (order NM-10196, 14 Dec): an open
--     "sold without stock" line (stock_shortfalls).
--   * 1 piece was then entered on A in lot L-028. A and B were still two
--     products, so the lot could not fill B's open line.
--   * The merge moved B's order line and its open line to A, but did not
--     fill it from A's lot. A showed 1 in stock; real stock is 0.
--   * The merge kept only A's photos (none) and deleted B with its 7.
--
-- This does what saving the lot would have done if the sale had been on A
-- already: the app's own inventory_fill_shortfalls() on lot L-028, then
-- inventory_refresh_item_cost() for the sale, then inventory_sync_unit()
-- for A. Then B's 7 photos (still in Storage, unused) become A's photos.
--
-- Safe to run once. It stops with an error (and changes nothing) unless
-- the numbers are exactly the ones found on 15 Dec 2026.

BEGIN;

DO $$
DECLARE
  c_product  constant uuid := '8aca185c-c405-457a-bc36-4f7a48625c76';  -- A, stays
  c_lot      constant uuid := 'c2878e8f-88e5-4427-80dc-587d56d8d636';  -- L-028
  c_lot_item constant uuid := 'b0397a84-c2db-4d18-a6e4-6861eff2e03a';  -- A in L-028
  c_item     constant uuid := '59699c3e-2ca6-4e33-b985-4949937f9df0';  -- NM-10196 line
  c_short    constant uuid := '8531e95f-2488-4119-89b6-2b01f74da66d';  -- its open line
  c_base     constant text := 'https://afkgkpuppmwmkyrbheew.supabase.co/storage/v1/object/public/product-images/products/';
  c_files    constant text[] := ARRAY[
    '4390adcd-bd5a-4bfa-b3fe-c26c37f83e3a', '1ec10b55-51d5-4da4-a892-608c067730ce',
    '5191ba95-fdad-4f65-a5d6-f4944d868635', 'dd533e37-cf2e-4fce-afde-5836a0591f87',
    'f3ac74b2-6c06-4250-ab78-a333dbc9af25', '838b5a6f-c349-42c0-aec5-dd5c3abc6188',
    '4ba07fb4-3405-4040-9671-c16f2c5032c5'];
  v_urls     text[];
  v_thumbs   text[];
  v_filled   integer;
  v_p        products%ROWTYPE;
  v_li       lot_items%ROWTYPE;
  v_cost     order_item_costs%ROWTYPE;
  v_prev_quiet text := COALESCE(current_setting('app.activity_quiet', true), '');
BEGIN
  -- Safety check: exactly this product and exactly the expected numbers.
  SELECT * INTO v_p FROM products WHERE id = c_product FOR UPDATE;
  IF v_p.id IS NULL OR v_p.name <> 'Cetaphil Moisturizing Cream (Canada)85gm' THEN
    RAISE EXCEPTION 'Fix 93 stopped: product A not found or renamed.';
  END IF;
  IF NOT inventory_mode_on() THEN
    RAISE EXCEPTION 'Fix 93 stopped: Inventory mode is Off.';
  END IF;
  IF (SELECT count(*) FROM product_variants WHERE product_id = c_product) <> 0 THEN
    RAISE EXCEPTION 'Fix 93 stopped: product A has options now.';
  END IF;
  SELECT * INTO v_li FROM lot_items WHERE id = c_lot_item;
  IF v_li.id IS NULL OR v_li.lot_id <> c_lot OR v_li.product_id <> c_product OR v_li.variant_id IS NOT NULL
     OR v_li.qty <> 1 OR v_li.qty_remaining <> 1
     OR (SELECT count(*) FROM lot_items WHERE product_id = c_product) <> 1 THEN
    RAISE EXCEPTION 'Fix 93 stopped: A''s lot numbers are not 1 entered / 1 left in L-028 only.';
  END IF;
  IF (SELECT count(*) FROM stock_shortfalls WHERE product_id = c_product AND status = 'open') <> 1
     OR NOT EXISTS (SELECT 1 FROM stock_shortfalls WHERE id = c_short AND order_item_id = c_item
                    AND product_id = c_product AND variant_id IS NULL AND units = 1 AND status = 'open') THEN
    RAISE EXCEPTION 'Fix 93 stopped: A''s open "sold without stock" line is not the expected 1 unit of NM-10196.';
  END IF;
  -- Nothing else this lot could fill: no other open line for any product in L-028 with units left.
  IF EXISTS (SELECT 1 FROM stock_shortfalls s JOIN lot_items li
               ON li.lot_id = c_lot AND li.product_id = s.product_id
              AND li.variant_id IS NOT DISTINCT FROM s.variant_id AND li.qty_remaining > 0
             WHERE s.status = 'open' AND s.id <> c_short) THEN
    RAISE EXCEPTION 'Fix 93 stopped: lot L-028 would also fill another product''s line.';
  END IF;
  IF EXISTS (SELECT 1 FROM order_item_lots WHERE order_item_id = c_item)
     OR NOT EXISTS (SELECT 1 FROM order_items WHERE id = c_item AND product_id = c_product AND quantity = 1) THEN
    RAISE EXCEPTION 'Fix 93 stopped: the NM-10196 line is not as expected.';
  END IF;
  SELECT * INTO v_cost FROM order_item_costs WHERE order_item_id = c_item;
  IF v_cost.source IS DISTINCT FROM 'missing' THEN
    RAISE EXCEPTION 'Fix 93 stopped: the sale''s cost is no longer "missing".';
  END IF;
  IF v_p.stock_quantity <> 1 THEN
    RAISE EXCEPTION 'Fix 93 stopped: A''s stock is % (expected 1).', v_p.stock_quantity;
  END IF;
  IF cardinality(v_p.image_urls) <> 0 OR v_p.image_url IS NOT NULL THEN
    RAISE EXCEPTION 'Fix 93 stopped: A has photos now.';
  END IF;
  IF (SELECT count(*) FROM storage.objects WHERE bucket_id = 'product-images'
        AND name IN (SELECT 'products/' || f || '.webp' FROM unnest(c_files) f
                     UNION ALL SELECT 'products/card/' || f || '.webp' FROM unnest(c_files) f)) <> 14 THEN
    RAISE EXCEPTION 'Fix 93 stopped: B''s photo files are not all in Storage.';
  END IF;

  -- 1. Stock and cost: the same steps as saving lot L-028.
  v_filled := inventory_fill_shortfalls(c_lot);
  IF v_filled <> 1 THEN
    RAISE EXCEPTION 'Fix 93 stopped: % units filled (expected 1).', v_filled;
  END IF;
  PERFORM inventory_refresh_item_cost(c_item);
  PERFORM inventory_sync_unit(c_product, NULL);

  -- 2. B's photos, in their old order (first = main photo).
  v_urls := ARRAY(SELECT c_base || f || '.webp' FROM unnest(c_files) WITH ORDINALITY t(f, n) ORDER BY n);
  v_thumbs := ARRAY(SELECT c_base || 'card/' || f || '.webp' FROM unnest(c_files) WITH ORDINALITY t(f, n) ORDER BY n);
  PERFORM set_config('app.activity_quiet', 'on', true);
  UPDATE products SET image_url = v_urls[1], image_urls = v_urls, image_urls_thumb = v_thumbs WHERE id = c_product;
  PERFORM set_config('app.activity_quiet', v_prev_quiet, true);

  PERFORM write_activity('product.merge_repaired', 'product', c_product::text, v_p.name,
    format('Fix 93: after merging "Cetaphil Moisturizing Cream 85g": NM-10196''s 1 not-in-stock unit filled from L-028, stock 1 → 0, %s photos brought back',
           cardinality(v_urls)),
    jsonb_build_object('lot_id', c_lot, 'order_item_id', c_item, 'shortfall_id', c_short,
                       'units_filled', v_filled, 'photos', cardinality(v_urls)));

  -- Checks after: the end state Fix 93 asked for.
  IF (SELECT qty_remaining FROM lot_items WHERE id = c_lot_item) <> 0
     OR (SELECT count(*) FROM order_item_lots WHERE order_item_id = c_item AND lot_item_id = c_lot_item AND units = 1) <> 1
     OR (SELECT status FROM stock_shortfalls WHERE id = c_short) <> 'filled'
     OR (SELECT count(*) FROM stock_shortfalls WHERE product_id = c_product AND status = 'open') <> 0
     OR (SELECT source FROM order_item_costs WHERE order_item_id = c_item) <> 'lots'
     OR (SELECT unit_cost_bdt FROM order_item_costs WHERE order_item_id = c_item)
          <> (SELECT round(landed_unit_cost_bdt, 6) FROM lot_items WHERE id = c_lot_item)
     OR (SELECT stock_quantity FROM products WHERE id = c_product) <> 0 THEN
    RAISE EXCEPTION 'Fix 93 stopped: the result is not as expected; nothing was changed.';
  END IF;
END $$;

COMMIT;

-- Check (read only): stock 0, 7 photos, sale cost from the lot.
-- SELECT p.stock_quantity, p.stock_status, cardinality(p.image_urls) AS photos,
--        (SELECT qty_remaining FROM lot_items WHERE id = 'b0397a84-c2db-4d18-a6e4-6861eff2e03a') AS lot_left,
--        (SELECT source || ' ' || unit_cost_bdt FROM order_item_costs WHERE order_item_id = '59699c3e-2ca6-4e33-b985-4949937f9df0') AS sale_cost
-- FROM products p WHERE p.id = '8aca185c-c405-457a-bc36-4f7a48625c76';
