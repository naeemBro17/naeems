-- Undo Fix 82: removes the two AFTER INSERT triggers and their functions.
-- The one-time stock correction is not undone (it set products and sizes to
-- what their lots really hold); a later lot change or Inventory mode
-- On/Off re-checks them anyway.

BEGIN;

DROP TRIGGER IF EXISTS products_inventory_stock_new ON products;
DROP TRIGGER IF EXISTS product_variants_inventory_stock_new ON product_variants;
DROP FUNCTION IF EXISTS inventory_sync_new_product();
DROP FUNCTION IF EXISTS inventory_sync_new_variant();

COMMIT;
