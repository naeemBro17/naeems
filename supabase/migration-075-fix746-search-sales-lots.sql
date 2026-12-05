-- Fix 74.6: Universal Search (Home), product Sales history, and which lot a
-- sale came from. Five read-only functions; no table changes.
-- Paste all of this in the Supabase SQL Editor and Run.
BEGIN;

-- ---------- 1. Universal Search: products ----------
CREATE OR REPLACE FUNCTION admin_search_products(p_query text)
RETURNS TABLE (
  id             uuid,
  name           text,
  image_url      text,
  retail_price   numeric,
  stock_quantity integer,
  option_count   integer
)
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
DECLARE
  v_q text := trim(COALESCE(p_query, ''));
BEGIN
  IF NOT (staff_can('edit_products') OR staff_can('create_orders') OR staff_can('view_orders')) THEN
    RAISE EXCEPTION 'Not authorized.';
  END IF;
  IF length(v_q) < 2 THEN
    RETURN;
  END IF;
  RETURN QUERY
  SELECT p.id, p.name, p.image_url, p.retail_price, p.stock_quantity,
         (SELECT count(*)::integer FROM product_variants v WHERE v.product_id = p.id)
  FROM products p
  WHERE p.name ILIKE '%' || v_q || '%'
  ORDER BY p.name
  LIMIT 6;
END;
$$;
REVOKE ALL ON FUNCTION admin_search_products(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION admin_search_products(text) TO authenticated;

-- ---------- 2. Universal Search: orders (website orders, not old Kaarbar ones) ----------
CREATE OR REPLACE FUNCTION admin_search_orders(p_query text)
RETURNS TABLE (
  id            uuid,
  order_number  text,
  customer_name text,
  total         numeric,
  status        text,
  created_at    timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
DECLARE
  v_q    text := trim(COALESCE(p_query, ''));
  v_core text;
BEGIN
  IF NOT staff_can('view_orders') THEN
    RAISE EXCEPTION 'Not authorized.';
  END IF;
  IF length(v_q) < 2 THEN
    RETURN;
  END IF;
  v_core := regexp_replace(regexp_replace(regexp_replace(v_q, '[^0-9]', '', 'g'), '^(00)?880', ''), '^0', '');
  RETURN QUERY
  SELECT o.id, o.order_number, o.customer_name, o.total, o.status, o.created_at
  FROM orders o
  WHERE o.source IS DISTINCT FROM 'kaarbar'
    AND (
      o.order_number ILIKE '%' || v_q || '%'
      OR o.customer_name ILIKE '%' || v_q || '%'
      OR (length(v_core) >= 3 AND bd_phone_key(o.customer_phone) LIKE '%' || v_core || '%')
    )
  ORDER BY o.created_at DESC
  LIMIT 6;
END;
$$;
REVOKE ALL ON FUNCTION admin_search_orders(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION admin_search_orders(text) TO authenticated;

-- ---------- 3. Universal Search: lots (by lot code or a product in it) ----------
CREATE OR REPLACE FUNCTION admin_search_lots(p_query text)
RETURNS TABLE (
  id          uuid,
  code        text,
  lot_date    date,
  supplier    text,
  item_count  integer,
  units_total integer,
  units_sold  integer
)
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
DECLARE
  v_q text := trim(COALESCE(p_query, ''));
BEGIN
  IF NOT staff_can('view_profit_costs') THEN
    RAISE EXCEPTION 'Not authorized.';
  END IF;
  IF length(v_q) < 2 THEN
    RETURN;
  END IF;
  RETURN QUERY
  SELECT l.id, l.code, l.lot_date, l.supplier,
         (SELECT count(*)::integer FROM lot_items li WHERE li.lot_id = l.id),
         (SELECT COALESCE(sum(li.qty), 0)::integer FROM lot_items li WHERE li.lot_id = l.id),
         (SELECT COALESCE(sum(oil.units - oil.units_back), 0)::integer
            FROM order_item_lots oil
            JOIN lot_items li ON li.id = oil.lot_item_id
           WHERE li.lot_id = l.id)
  FROM lots l
  WHERE l.code ILIKE '%' || v_q || '%'
     OR EXISTS (
       SELECT 1 FROM lot_items li JOIN products p ON p.id = li.product_id
       WHERE li.lot_id = l.id AND p.name ILIKE '%' || v_q || '%'
     )
  ORDER BY l.lot_date DESC
  LIMIT 6;
END;
$$;
REVOKE ALL ON FUNCTION admin_search_lots(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION admin_search_lots(text) TO authenticated;

-- ---------- 4. Product Sales history (Edit product page) ----------
-- lot_codes is NULL for a person without "View profit & costs".
CREATE OR REPLACE FUNCTION admin_product_sales_history(p_product_id uuid)
RETURNS TABLE (
  order_item_id uuid,
  order_id      uuid,
  order_number  text,
  order_status  text,
  created_at    timestamptz,
  customer_name text,
  variant_label text,
  quantity      integer,
  unit_price    numeric,
  line_total    numeric,
  lot_codes     text[]
)
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
DECLARE
  v_show_lots boolean := staff_can('view_profit_costs');
BEGIN
  IF NOT staff_can('edit_products') THEN
    RAISE EXCEPTION 'Not authorized.';
  END IF;
  RETURN QUERY
  SELECT oi.id, o.id, o.order_number, o.status, o.created_at, o.customer_name,
         oi.variant_label, oi.quantity, oi.unit_price, oi.line_total,
         CASE WHEN v_show_lots THEN (
           SELECT array_agg(DISTINCT l.code ORDER BY l.code)
           FROM order_item_lots oil
           JOIN lot_items li ON li.id = oil.lot_item_id
           JOIN lots l ON l.id = li.lot_id
           WHERE oil.order_item_id = oi.id
         ) ELSE NULL END
  FROM order_items oi
  JOIN orders o ON o.id = oi.order_id
  WHERE oi.product_id = p_product_id
    AND o.source IS DISTINCT FROM 'kaarbar'
  ORDER BY o.created_at DESC
  LIMIT 200;
END;
$$;
REVOKE ALL ON FUNCTION admin_product_sales_history(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION admin_product_sales_history(uuid) TO authenticated;

-- ---------- 5. Which lot each item of one order came from (Order page) ----------
CREATE OR REPLACE FUNCTION admin_order_item_lots(p_order_id uuid)
RETURNS TABLE (
  order_item_id uuid,
  lot_codes     text[]
)
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
BEGIN
  IF NOT staff_can('view_profit_costs') THEN
    RAISE EXCEPTION 'Not authorized.';
  END IF;
  RETURN QUERY
  SELECT oi.id,
         (SELECT array_agg(DISTINCT l.code ORDER BY l.code)
            FROM order_item_lots oil
            JOIN lot_items li ON li.id = oil.lot_item_id
            JOIN lots l ON l.id = li.lot_id
           WHERE oil.order_item_id = oi.id)
  FROM order_items oi
  WHERE oi.order_id = p_order_id;
END;
$$;
REVOKE ALL ON FUNCTION admin_order_item_lots(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION admin_order_item_lots(uuid) TO authenticated;

COMMIT;
SELECT 'Fix 74.6 search, sales history, lots ready' AS result;
