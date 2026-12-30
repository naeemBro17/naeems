-- Fix 169: the map of Bangladesh on the admin Home. Reads orders only; no
-- order, stock, cost, profit or payment row is ever changed by it.
-- A district chosen for a customer whose old orders have no address is kept
-- in its own small table, used by the map alone.
CREATE TABLE IF NOT EXISTS public.order_map_places (
  place_key  text PRIMARY KEY,
  district   text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid
);
ALTER TABLE public.order_map_places ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.order_map_places FROM PUBLIC, anon, authenticated;
COMMENT ON TABLE public.order_map_places IS
  'Fix 169: district per customer for orders saved without an address. Only the map on admin Home reads it, through admin_order_map*().';

-- One customer = one phone number (its last 10 digits, so 017.., +88017..
-- and 88017.. are the same), else the customer record, else the name.
CREATE OR REPLACE FUNCTION public.order_map_key(p_phone text, p_admin_customer uuid, p_customer uuid, p_name text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path TO 'public'
AS $function$
  SELECT CASE
    WHEN length(regexp_replace(COALESCE(p_phone, ''), '\D', '', 'g')) >= 10
      THEN 'p:' || right(regexp_replace(p_phone, '\D', '', 'g'), 10)
    WHEN p_admin_customer IS NOT NULL THEN 'a:' || p_admin_customer::text
    WHEN p_customer IS NOT NULL THEN 'u:' || p_customer::text
    ELSE 'n:' || lower(btrim(COALESCE(p_name, '')))
  END;
$function$;

-- Orders per district (all time, without cancelled and returned ones), and
-- how many orders still have none.
CREATE OR REPLACE FUNCTION public.admin_order_map()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  IF NOT staff_can('view_profit_costs') THEN
    RAISE EXCEPTION 'Not authorized.';
  END IF;
  RETURN (
    WITH o AS (
      SELECT COALESCE(NULLIF(btrim(ord.district), ''), m.district, '') AS district
      FROM orders ord
      LEFT JOIN order_map_places m
        ON btrim(COALESCE(ord.district, '')) = ''
       AND m.place_key = order_map_key(ord.customer_phone, ord.admin_customer_id, ord.customer_id, ord.customer_name)
      WHERE ord.status NOT IN ('cancelled', 'returned')
    ), g AS (
      SELECT district, count(*) AS n FROM o GROUP BY district
    )
    SELECT jsonb_build_object(
      'districts', COALESCE((SELECT jsonb_agg(jsonb_build_object('district', district, 'orders', n) ORDER BY n DESC, district) FROM g WHERE district <> ''), '[]'::jsonb),
      'missing', COALESCE((SELECT n FROM g WHERE district = ''), 0)
    )
  );
END;
$function$;

-- The customers behind "orders with no address". "guess" is the district of
-- the same customer's newest order that has one.
CREATE OR REPLACE FUNCTION public.admin_order_map_missing()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  IF NOT staff_can('view_profit_costs') THEN
    RAISE EXCEPTION 'Not authorized.';
  END IF;
  RETURN (
    WITH o AS (
      SELECT ord.order_number, ord.customer_name, ord.customer_phone, ord.created_at,
             btrim(COALESCE(ord.district, '')) AS district,
             order_map_key(ord.customer_phone, ord.admin_customer_id, ord.customer_id, ord.customer_name) AS k
      FROM orders ord
      WHERE ord.status NOT IN ('cancelled', 'returned')
    ), miss AS (
      SELECT o.k, count(*) AS n,
             (array_agg(o.customer_name ORDER BY o.created_at DESC))[1] AS name,
             (array_agg(o.customer_phone ORDER BY o.created_at DESC))[1] AS phone,
             (array_agg(o.order_number ORDER BY o.created_at DESC))[1:3] AS numbers,
             max(o.created_at) AS last_at
      FROM o
      WHERE o.district = '' AND NOT EXISTS (SELECT 1 FROM order_map_places m WHERE m.place_key = o.k)
      GROUP BY o.k
    )
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'key', miss.k, 'name', COALESCE(miss.name, ''), 'phone', COALESCE(miss.phone, ''),
      'orders', miss.n, 'numbers', to_jsonb(miss.numbers),
      'guess', (SELECT x.district FROM o x WHERE x.k = miss.k AND x.district <> '' ORDER BY x.created_at DESC LIMIT 1)
    ) ORDER BY miss.n DESC, miss.last_at DESC), '[]'::jsonb)
    FROM miss
  );
END;
$function$;

-- Keeps (or, with an empty district, takes away) a customer's district.
CREATE OR REPLACE FUNCTION public.admin_set_order_map_place(p_key text, p_district text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_key text := left(btrim(COALESCE(p_key, '')), 200);
  v_district text := left(btrim(COALESCE(p_district, '')), 60);
BEGIN
  IF NOT staff_can('view_profit_costs') THEN
    RAISE EXCEPTION 'Not authorized.';
  END IF;
  IF v_key = '' THEN
    RAISE EXCEPTION 'Customer is missing.';
  END IF;
  IF v_district = '' THEN
    DELETE FROM order_map_places WHERE place_key = v_key;
    RETURN;
  END IF;
  INSERT INTO order_map_places (place_key, district, updated_at, updated_by)
  VALUES (v_key, v_district, now(), auth.uid())
  ON CONFLICT (place_key) DO UPDATE
    SET district = EXCLUDED.district, updated_at = now(), updated_by = auth.uid();
END;
$function$;

REVOKE ALL ON FUNCTION public.order_map_key(text, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.admin_order_map() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_order_map_missing() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_set_order_map_place(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_order_map() TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_order_map_missing() TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_set_order_map_place(text, text) TO authenticated;
NOTIFY pgrst, 'reload schema';

SELECT 'Fix 169 update done' AS result;
