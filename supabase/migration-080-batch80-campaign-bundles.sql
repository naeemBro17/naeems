-- Batch 80: campaign bundles (part 1: store and show; buying comes in Batch 81).
-- Safe to run more than once.

BEGIN;

CREATE TABLE IF NOT EXISTS campaign_bundles (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_id   uuid NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  name          text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 60),
  bundle_price  numeric(10,2) NOT NULL CHECK (bundle_price > 0),
  is_live       boolean NOT NULL DEFAULT false,
  sort_order    integer NOT NULL DEFAULT 0,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS campaign_bundles_campaign ON campaign_bundles (campaign_id);

CREATE TABLE IF NOT EXISTS campaign_bundle_items (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bundle_id   uuid NOT NULL REFERENCES campaign_bundles(id) ON DELETE CASCADE,
  product_id  uuid NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  variant_id  uuid REFERENCES product_variants(id) ON DELETE CASCADE,
  quantity    integer NOT NULL DEFAULT 1 CHECK (quantity BETWEEN 1 AND 10),
  sort_order  integer NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS campaign_bundle_items_bundle ON campaign_bundle_items (bundle_id);

ALTER TABLE campaign_bundles ENABLE ROW LEVEL SECURITY;
ALTER TABLE campaign_bundle_items ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON campaign_bundles, campaign_bundle_items FROM anon, authenticated;
GRANT ALL ON campaign_bundles, campaign_bundle_items TO service_role;
-- Nobody reads or writes these tables directly: only the functions below.

-- Bundles of campaigns that are live right now.
-- Customers get only bundles with is_live = true. An admin also gets the
-- ones still switched off, so Naeem can preview them.
CREATE OR REPLACE FUNCTION live_campaign_bundles()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(jsonb_agg(x.j ORDER BY x.campaign_id, x.sort_order, x.id), '[]'::jsonb)
  FROM (
    SELECT b.id, b.campaign_id, b.sort_order,
           jsonb_build_object(
             'id', b.id,
             'campaign_id', b.campaign_id,
             'name', b.name,
             'bundle_price', b.bundle_price,
             'is_live', b.is_live,
             'items', COALESCE((
               SELECT jsonb_agg(jsonb_build_object(
                        'product_id', i.product_id,
                        'variant_id', i.variant_id,
                        'quantity', i.quantity)
                      ORDER BY i.sort_order, i.id)
               FROM campaign_bundle_items i WHERE i.bundle_id = b.id), '[]'::jsonb)) AS j
    FROM campaign_bundles b
    JOIN campaigns c ON c.id = b.campaign_id
    WHERE c.is_enabled AND c.starts_at <= now() AND now() < c.ends_at
      AND (b.is_live OR is_admin())
  ) x;
$$;
REVOKE ALL ON FUNCTION live_campaign_bundles() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION live_campaign_bundles() TO anon, authenticated;

-- Admin: every bundle of one campaign (live or not, campaign live or not).
CREATE OR REPLACE FUNCTION admin_campaign_bundles(p_campaign_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'Only the Super Admin can manage campaigns.';
  END IF;
  RETURN (
    SELECT COALESCE(jsonb_agg(x.j ORDER BY x.sort_order, x.id), '[]'::jsonb)
    FROM (
      SELECT b.id, b.sort_order,
             jsonb_build_object(
               'id', b.id,
               'campaign_id', b.campaign_id,
               'name', b.name,
               'bundle_price', b.bundle_price,
               'is_live', b.is_live,
               'items', COALESCE((
                 SELECT jsonb_agg(jsonb_build_object(
                          'product_id', i.product_id,
                          'variant_id', i.variant_id,
                          'quantity', i.quantity)
                        ORDER BY i.sort_order, i.id)
                 FROM campaign_bundle_items i WHERE i.bundle_id = b.id), '[]'::jsonb)) AS j
      FROM campaign_bundles b
      WHERE b.campaign_id = p_campaign_id
    ) x
  );
END;
$$;
REVOKE ALL ON FUNCTION admin_campaign_bundles(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION admin_campaign_bundles(uuid) TO authenticated;

-- Admin: replace ALL bundles of one campaign in one go (same shape as
-- what admin_campaign_bundles returns, without the ids).
-- Rules checked here: at least 2 item rows per bundle, and every product
-- must already be an item of this campaign.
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

  DELETE FROM campaign_bundles WHERE campaign_id = p_campaign_id;

  FOR b IN SELECT * FROM jsonb_array_elements(p_bundles) LOOP
    v_count := COALESCE(jsonb_array_length(b->'items'), 0);
    IF v_count < 2 THEN
      RAISE EXCEPTION 'A bundle needs at least 2 products.';
    END IF;

    INSERT INTO campaign_bundles (campaign_id, name, bundle_price, is_live, sort_order)
    VALUES (p_campaign_id,
            btrim(b->>'name'),
            (b->>'bundle_price')::numeric,
            COALESCE((b->>'is_live')::boolean, false),
            v_order)
    RETURNING id INTO v_bundle_id;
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

COMMIT;
