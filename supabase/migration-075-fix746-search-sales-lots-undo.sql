-- Undo Fix 74.6 (removes the five functions; no data is touched).
BEGIN;
DROP FUNCTION IF EXISTS admin_search_products(text);
DROP FUNCTION IF EXISTS admin_search_orders(text);
DROP FUNCTION IF EXISTS admin_search_lots(text);
DROP FUNCTION IF EXISTS admin_product_sales_history(uuid);
DROP FUNCTION IF EXISTS admin_order_item_lots(uuid);
COMMIT;
SELECT 'Fix 74.6 undone' AS result;
