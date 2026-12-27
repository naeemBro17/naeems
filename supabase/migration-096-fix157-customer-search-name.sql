-- ============================================================
-- Fix 157: New order's customer search shows the name Naeem set
-- ============================================================
-- Run ONCE in the Supabase SQL Editor. Safe to run twice.
-- Only the NAME of each person in the search changes (it now follows the
-- customer page: the renamed name wins over the name on the last order).
-- No table, column or order changes. Undo: migration-096-fix157-customer-search-name-undo.sql
-- ============================================================

BEGIN;

CREATE OR REPLACE FUNCTION admin_find_customers(p_query text)
RETURNS TABLE (
  customer_key text,
  profile_id   uuid,
  full_name    text,
  phone        text,
  alt_phone    text,
  division     text,
  district     text,
  thana        text,
  address_line text,
  order_count  bigint,
  total_due    numeric
)
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
DECLARE
  v_q      text := trim(COALESCE(p_query, ''));
  v_digits text := regexp_replace(v_q, '[^0-9]', '', 'g');
  v_core   text;
BEGIN
  IF NOT (staff_can('create_orders') OR staff_can('view_customers') OR staff_can('edit_orders')) THEN
    RAISE EXCEPTION 'Not authorized.';
  END IF;
  IF length(v_q) < 2 THEN
    RETURN;
  END IF;
  -- The part of a typed number that survives any prefix: "+880 17..",
  -- "017.." and "17.." all search for "17..".
  v_core := regexp_replace(v_digits, '^(00)?880', '');
  v_core := regexp_replace(v_core, '^0', '');

  RETURN QUERY
  WITH k AS (SELECT * FROM order_customer_keys()),
  last_order AS (
    SELECT DISTINCT ON (k.customer_key) k.customer_key, o.customer_name, o.customer_phone, o.alt_phone,
           o.division, o.district, o.thana, o.address_line
    FROM k JOIN orders o ON o.id = k.order_id
    ORDER BY k.customer_key, o.created_at DESC
  ),
  counts AS (
    SELECT k.customer_key, count(*) FILTER (WHERE o.status <> 'cancelled') AS n, COALESCE(sum(k.due), 0) AS due
    FROM k JOIN orders o ON o.id = k.order_id GROUP BY k.customer_key
  ),
  people AS (
    SELECT 'p:' || p.id AS customer_key, p.id AS profile_id,
           COALESCE(NULLIF(btrim(p.full_name), ''), NULLIF(lo.customer_name, ''), '') AS full_name,
           COALESCE(NULLIF(p.phone, ''), lo.customer_phone, '') AS phone,
           lo.alt_phone,
           COALESCE(lo.division, p.division, '') AS division,
           COALESCE(lo.district, p.district, '') AS district,
           COALESCE(lo.thana, p.thana, '') AS thana,
           COALESCE(lo.address_line, p.address_line, '') AS address_line
    FROM profiles p
    LEFT JOIN last_order lo ON lo.customer_key = 'p:' || p.id
    WHERE p.role = 'customer'
    UNION ALL
    SELECT lo.customer_key, NULL::uuid,
           COALESCE((SELECT NULLIF(btrim(cu.full_name), '') FROM customers cu WHERE cu.customer_key = lo.customer_key AND cu.name_locked), lo.customer_name),
           lo.customer_phone, lo.alt_phone,
           lo.division, lo.district, lo.thana, lo.address_line
    FROM last_order lo
    WHERE lo.customer_key NOT LIKE 'p:%'
  )
  SELECT pe.customer_key, pe.profile_id, pe.full_name, pe.phone, pe.alt_phone,
         pe.division, pe.district, pe.thana, pe.address_line,
         COALESCE(c.n, 0),
         CASE WHEN staff_can('see_sales') OR staff_can('view_orders') THEN COALESCE(c.due, 0) END
  FROM people pe
  LEFT JOIN counts c ON c.customer_key = pe.customer_key
  WHERE (length(v_core) >= 3 AND regexp_replace(COALESCE(pe.phone, ''), '[^0-9]', '', 'g') LIKE '%' || v_core || '%')
     OR (length(v_core) < 3 AND pe.full_name ILIKE '%' || v_q || '%')
  ORDER BY COALESCE(c.n, 0) DESC, pe.full_name
  LIMIT 8;
END;
$$;

GRANT EXECUTE ON FUNCTION admin_find_customers(text) TO authenticated;

NOTIFY pgrst, 'reload schema';

COMMIT;

SELECT 'Fix 157 customer search update done' AS result;
