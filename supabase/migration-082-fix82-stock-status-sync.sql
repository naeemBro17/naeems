-- Fix 82: a new product (or a new size) never had its stock checked.
--
-- While Inventory mode is On, a product's stock_quantity / stock_status and a
-- size's stock_quantity / in_stock are always worked out from its lots
-- (inventory_sync_unit). That ran on every lot change and on an UPDATE of
-- those columns, but nothing ran on INSERT: a product added in the product
-- editor (or a size added with "Add size") kept stock_quantity empty and
-- stock_status 'in_stock' with nothing in any lot, and the shop sold it as
-- in stock.
--
-- 1. Two AFTER INSERT triggers run the same sync for a brand-new product row
--    and a brand-new size row (inventory_sync_unit itself does nothing while
--    Inventory mode is Off).
-- 2. One sync of every product and size, run once here. It also corrects
--    product rows of products with sizes that the Batch 39 sync (used when
--    Inventory mode was turned On on 13 Nov) skipped on purpose, and that
--    Batch 45 started syncing without ever re-running the sync
--    (e.g. Plunketts Aloe Vera Gel).
--
-- Safe to run more than once. The last result shows how many products and
-- sizes were wrong before and after.

BEGIN;

CREATE TEMP TABLE fix82_before ON COMMIT DROP AS
SELECT
  (SELECT count(*) FROM products p
   WHERE p.stock_quantity IS DISTINCT FROM GREATEST(floor(inventory_units_left(p.id, NULL)::numeric / GREATEST(p.pack_size, 1))::integer, 0)
      OR (floor(inventory_units_left(p.id, NULL)::numeric / GREATEST(p.pack_size, 1)) <= 0) IS DISTINCT FROM (p.stock_status = 'out_of_stock')) AS products_wrong,
  (SELECT count(*) FROM product_variants v
   WHERE v.stock_quantity IS DISTINCT FROM GREATEST(floor(inventory_units_left(v.product_id, v.id)::numeric / GREATEST(v.pack_size, 1))::integer, 0)
      OR v.in_stock IS DISTINCT FROM (floor(inventory_units_left(v.product_id, v.id)::numeric / GREATEST(v.pack_size, 1)) > 0)) AS sizes_wrong;

CREATE OR REPLACE FUNCTION inventory_sync_new_product()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM inventory_sync_unit(NEW.id, NULL);
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION inventory_sync_new_variant()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM inventory_sync_unit(NEW.product_id, NEW.id);
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION inventory_sync_new_product() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION inventory_sync_new_variant() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS products_inventory_stock_new ON products;
CREATE TRIGGER products_inventory_stock_new
  AFTER INSERT ON products
  FOR EACH ROW EXECUTE FUNCTION inventory_sync_new_product();

DROP TRIGGER IF EXISTS product_variants_inventory_stock_new ON product_variants;
CREATE TRIGGER product_variants_inventory_stock_new
  AFTER INSERT ON product_variants
  FOR EACH ROW EXECUTE FUNCTION inventory_sync_new_variant();

-- One-time correction of every product and size (does nothing while
-- Inventory mode is Off).
SELECT inventory_sync_all();

CREATE TEMP TABLE fix82_after ON COMMIT DROP AS
SELECT
  (SELECT count(*) FROM products p
   WHERE p.stock_quantity IS DISTINCT FROM GREATEST(floor(inventory_units_left(p.id, NULL)::numeric / GREATEST(p.pack_size, 1))::integer, 0)
      OR (floor(inventory_units_left(p.id, NULL)::numeric / GREATEST(p.pack_size, 1)) <= 0) IS DISTINCT FROM (p.stock_status = 'out_of_stock')) AS products_wrong,
  (SELECT count(*) FROM product_variants v
   WHERE v.stock_quantity IS DISTINCT FROM GREATEST(floor(inventory_units_left(v.product_id, v.id)::numeric / GREATEST(v.pack_size, 1))::integer, 0)
      OR v.in_stock IS DISTINCT FROM (floor(inventory_units_left(v.product_id, v.id)::numeric / GREATEST(v.pack_size, 1)) > 0)) AS sizes_wrong;

SELECT inventory_mode_on() AS inventory_mode_on,
       b.products_wrong AS products_wrong_before, b.sizes_wrong AS sizes_wrong_before,
       a.products_wrong AS products_wrong_after, a.sizes_wrong AS sizes_wrong_after
FROM fix82_before b, fix82_after a;

COMMIT;
