-- Fix 74.5 UNDO: removes the 'winter' style again (winter campaigns become glitter).
BEGIN;
UPDATE campaigns SET style = 'glitter' WHERE style = 'winter';
DO $$
DECLARE c text;
BEGIN
  FOR c IN SELECT conname FROM pg_constraint
           WHERE conrelid = 'public.campaigns'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) ILIKE '%style%'
  LOOP
    EXECUTE format('ALTER TABLE public.campaigns DROP CONSTRAINT %I', c);
  END LOOP;
END $$;
ALTER TABLE public.campaigns ADD CONSTRAINT campaigns_style_check CHECK (style IN ('plain', 'glitter'));

CREATE OR REPLACE FUNCTION admin_save_campaign(p jsonb)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_id       uuid := NULLIF(p ->> 'id', '')::uuid;
  v_name     text := btrim(COALESCE(p ->> 'name', ''));
  v_style    text := COALESCE(NULLIF(p ->> 'style', ''), 'plain');
  v_mode     text := p ->> 'discount_mode';
  v_percent  numeric(5,2) := NULLIF(p ->> 'percent', '')::numeric;
  v_starts   timestamptz := NULLIF(p ->> 'starts_at', '')::timestamptz;
  v_ends     timestamptz := NULLIF(p ->> 'ends_at', '')::timestamptz;
  v_enabled  boolean := COALESCE((p ->> 'is_enabled')::boolean, true);
  v_items    jsonb := COALESCE(p -> 'items', '[]'::jsonb);
  v_item     jsonb;
  v_product  uuid;
  v_variant  uuid;
  v_price    numeric(10,2);
  v_retail   numeric;
  v_pname    text;
  v_base     text;
  v_slug     text;
  v_n        integer := 1;
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'Only the Super Admin can manage campaigns.';
  END IF;
  IF char_length(v_name) < 1 THEN
    RAISE EXCEPTION 'Give the campaign a name.';
  END IF;
  IF char_length(v_name) > 40 THEN
    RAISE EXCEPTION 'The name can be at most 40 characters.';
  END IF;
  IF v_style NOT IN ('plain', 'glitter') THEN
    RAISE EXCEPTION 'Choose Plain or Glitter.';
  END IF;
  IF v_mode IS NULL OR v_mode NOT IN ('percent', 'own_price') THEN
    RAISE EXCEPTION 'Choose how to discount.';
  END IF;
  IF v_mode = 'percent' AND (v_percent IS NULL OR v_percent <= 0 OR v_percent >= 100) THEN
    RAISE EXCEPTION 'Enter a %% above 0 and below 100.';
  END IF;
  IF v_mode = 'own_price' THEN
    v_percent := NULL;
  END IF;
  IF v_starts IS NULL OR v_ends IS NULL THEN
    RAISE EXCEPTION 'Choose when the campaign starts and ends.';
  END IF;
  IF v_ends <= v_starts THEN
    RAISE EXCEPTION 'The end must be after the start.';
  END IF;
  IF jsonb_typeof(v_items) <> 'array' OR jsonb_array_length(v_items) = 0 THEN
    RAISE EXCEPTION 'Add at least 1 product.';
  END IF;

  IF v_id IS NULL OR NOT EXISTS (SELECT 1 FROM campaigns WHERE id = v_id) THEN
    v_base := trim(both '-' from regexp_replace(lower(v_name), '[^a-z0-9]+', '-', 'g'));
    IF v_base = '' THEN
      v_base := 'sale';
    END IF;
    v_slug := v_base;
    WHILE EXISTS (SELECT 1 FROM campaigns WHERE slug = v_slug) LOOP
      v_n := v_n + 1;
      v_slug := v_base || '-' || v_n;
    END LOOP;
    INSERT INTO campaigns (id, name, slug, style, discount_mode, percent, starts_at, ends_at, is_enabled)
    VALUES (COALESCE(v_id, gen_random_uuid()), v_name, v_slug, v_style, v_mode, v_percent, v_starts, v_ends, v_enabled)
    RETURNING id INTO v_id;
  ELSE
    UPDATE campaigns
    SET name = v_name, style = v_style, discount_mode = v_mode, percent = v_percent,
        starts_at = v_starts, ends_at = v_ends, is_enabled = v_enabled, updated_at = now()
    WHERE id = v_id;
  END IF;

  DELETE FROM campaign_items WHERE campaign_id = v_id;

  FOR v_item IN SELECT * FROM jsonb_array_elements(v_items) LOOP
    v_product := NULLIF(v_item ->> 'product_id', '')::uuid;
    v_variant := NULLIF(v_item ->> 'variant_id', '')::uuid;
    IF v_variant = v_product THEN
      v_variant := NULL;
    END IF;
    v_price := NULLIF(v_item ->> 'campaign_price', '')::numeric;

    SELECT name, retail_price INTO v_pname, v_retail FROM products WHERE id = v_product;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'A product in the list no longer exists.';
    END IF;
    IF v_variant IS NOT NULL THEN
      SELECT retail_price INTO v_retail FROM product_variants WHERE id = v_variant AND product_id = v_product;
      IF NOT FOUND THEN
        RAISE EXCEPTION '%: this size no longer exists.', v_pname;
      END IF;
    END IF;

    IF v_mode = 'percent' THEN
      IF v_variant IS NOT NULL THEN
        RAISE EXCEPTION '%: the same %% covers every size, so add the product, not one size.', v_pname;
      END IF;
      v_price := NULL;
    ELSE
      IF v_price IS NULL OR v_price <= 0 OR v_price >= v_retail THEN
        RAISE EXCEPTION '%: the sale price must be below %.', v_pname, campaign_taka(v_retail);
      END IF;
    END IF;

    IF EXISTS (SELECT 1 FROM campaign_items
               WHERE campaign_id = v_id AND product_id = v_product AND variant_id IS NOT DISTINCT FROM v_variant) THEN
      RAISE EXCEPTION '% is in the list twice.', v_pname;
    END IF;

    INSERT INTO campaign_items (campaign_id, product_id, variant_id, campaign_price, sort_order)
    VALUES (v_id, v_product, v_variant, v_price, COALESCE((v_item ->> 'sort_order')::integer, 0));
  END LOOP;

  PERFORM campaign_check_overlap(v_id);
  RETURN v_id;
END;
$$;
REVOKE ALL ON FUNCTION admin_save_campaign(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION admin_save_campaign(jsonb) TO authenticated;
COMMIT;
SELECT 'Fix 74.5 winter style removed' AS result;
