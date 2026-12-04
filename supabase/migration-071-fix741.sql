-- =====================================================================
-- Fix 74.1 — Customers: names, Delivery / WhatsApp numbers, photos,
-- wallet per customer, notes on the customer page's orders, and merging
-- two customers that both have a Google login (Borsha).
--
-- Run it AFTER the Fix 74.1 site is live (merge the PR first). Paste the
-- whole file into the Supabase SQL Editor and press Run once. It is one
-- transaction (all or nothing) and safe to run again. The screens work
-- before it is run (no photos, no number roles, no name pencil, and a
-- login can't be merged into another login, as today).
--
-- What it adds:
--   E1. admin_set_customer_name — Super Admin or "Manage customers".
--       Login customer: their profile name. No-login customer: the name
--       on their customer row (kept over the name on their latest order).
--       Old orders keep the name they were placed with.
--   E2. customer_contact_roles — which number is for delivery and which
--       for WhatsApp (staff read; written only by admin_set_number_role).
--       A number that is no longer theirs gives its role back to the main
--       number.
--   E3. Merge two login customers (Super Admin): everything moves to the
--       kept login; the other login is not deleted, it is joined into the
--       kept one (customer_login_joins) and hidden, so anything she later
--       orders with it also belongs to the kept customer.
--   E4. admin_customer_logins — Google photo, login kind, last sign-in
--       (staff with "View customers" only).
--   E5. admin_customer_wallets — wallet balance per customer ("View profit
--       & costs" only).
--   Plus admin_customer_orders_v3 (the orders with their private note and
--   source) and admin_order_whatsapp_phone (the order page's WhatsApp).
--
-- Functions it changes (each marked "Fix 74.1"): order_customer_keys,
-- customer_name_for_key, admin_customers_v2, store_wallet_owner,
-- customer_merge_refusal, admin_merge_customers, admin_merge_preview.
-- With no login merged and no name changed they answer exactly as before.
-- The undo file is migration-071-fix741-undo.sql.
-- =====================================================================

BEGIN;

-- ---------------------------------------------------------------- tables

CREATE TABLE IF NOT EXISTS customer_contact_roles (
  customer_key        text PRIMARY KEY,
  -- NULL = the main number.
  delivery_phone_key  text,
  whatsapp_phone_key  text,
  updated_at          timestamptz NOT NULL DEFAULT now(),
  updated_by_username text
);
ALTER TABLE customer_contact_roles ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON customer_contact_roles FROM anon, authenticated;
GRANT SELECT ON customer_contact_roles TO authenticated;
GRANT ALL ON customer_contact_roles TO service_role;
DROP POLICY IF EXISTS customer_contact_roles_staff_read ON customer_contact_roles;
CREATE POLICY customer_contact_roles_staff_read ON customer_contact_roles
  FOR SELECT TO authenticated USING (staff_can('view_customers'));

-- E3: a login joined into another login (never deleted: it is a Google account).
CREATE TABLE IF NOT EXISTS customer_login_joins (
  profile_id          uuid PRIMARY KEY REFERENCES profiles(id) ON DELETE CASCADE,
  kept_profile_id     uuid NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  merge_id            uuid,
  created_at          timestamptz NOT NULL DEFAULT now(),
  created_by_username text,
  CHECK (profile_id <> kept_profile_id)
);
ALTER TABLE customer_login_joins ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON customer_login_joins FROM anon, authenticated;
GRANT SELECT ON customer_login_joins TO authenticated;
GRANT ALL ON customer_login_joins TO service_role;
DROP POLICY IF EXISTS customer_login_joins_staff_read ON customer_login_joins;
CREATE POLICY customer_login_joins_staff_read ON customer_login_joins
  FOR SELECT TO authenticated USING (staff_can('view_customers'));

-- E1: a no-login customer's name set by Naeem wins over their latest order's name.
ALTER TABLE customers ADD COLUMN IF NOT EXISTS name_locked boolean NOT NULL DEFAULT false;

-- ------------------------------------------------- orders -> customers (E3)

-- Fix 74.1: a login joined into another login counts as the kept login
-- (its own orders, orders picked for it, and its numbers). With no row in
-- customer_login_joins this is exactly the Batch 55 function.
CREATE OR REPLACE FUNCTION public.order_customer_keys()
 RETURNS TABLE(order_id uuid, customer_key text, profile_id uuid, due numeric)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  WITH prof AS (
    SELECT p.id, bd_phone_key(p.phone) AS pkey, p.created_at,
           COALESCE(j.kept_profile_id, p.id) AS kid,
           (j.profile_id IS NOT NULL) AS joined
    FROM profiles p
    LEFT JOIN customer_login_joins j ON j.profile_id = p.id
    WHERE p.role = 'customer'
  ),
  prof_by_key AS (
    SELECT DISTINCT ON (pkey) pkey, id FROM prof WHERE pkey IS NOT NULL AND NOT joined ORDER BY pkey, created_at, id
  ),
  -- Batch 55: a customer's extra numbers.
  extra AS (
    SELECT cp.phone_key, cp.customer_key, pr.kid AS pid
    FROM customer_phones cp LEFT JOIN prof pr ON 'p:' || pr.id = cp.customer_key
  ),
  paid AS (
    SELECT order_id, sum(CASE WHEN kind = 'refund' THEN -amount ELSE amount END) AS net
    FROM order_payments GROUP BY order_id
  )
  SELECT o.id,
         CASE
           WHEN own.id IS NOT NULL THEN 'p:' || own.kid
           WHEN picked.id IS NOT NULL THEN 'p:' || picked.kid
           WHEN ex.customer_key IS NOT NULL THEN ex.customer_key
           WHEN pk.id IS NOT NULL THEN 'p:' || pk.id
           WHEN bd_phone_key(o.customer_phone) IS NOT NULL THEN 'ph:' || bd_phone_key(o.customer_phone)
           ELSE 'n:' || lower(trim(o.customer_name))
         END,
         COALESCE(own.kid, picked.kid, CASE WHEN ex.customer_key IS NOT NULL THEN ex.pid ELSE pk.id END),
         CASE WHEN o.status IN ('cancelled', 'returned') THEN 0 ELSE GREATEST(o.total - COALESCE(pd.net, 0), 0) END
  FROM orders o
  LEFT JOIN prof own ON own.id = o.customer_id
  LEFT JOIN prof picked ON picked.id = o.admin_customer_id
  LEFT JOIN extra ex ON ex.phone_key = bd_phone_key(o.customer_phone)
  LEFT JOIN prof_by_key pk ON pk.pkey = bd_phone_key(o.customer_phone)
  LEFT JOIN paid pd ON pd.order_id = o.id;
$function$;

-- Fix 74.1: a joined login's wallet belongs to the kept login.
CREATE OR REPLACE FUNCTION public.store_wallet_owner(p_key text)
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT CASE
    WHEN p_key LIKE 'ph:%' THEN money_customer_key_for_phone(substr(p_key, 4))
    WHEN p_key LIKE 'p:%' THEN COALESCE(
      (SELECT 'p:' || j.kept_profile_id FROM customer_login_joins j WHERE j.profile_id::text = substr(p_key, 3)), p_key)
    ELSE p_key
  END;
$function$;

-- ------------------------------------------------------------ names (E1)

-- Fix 74.1: a name Naeem set (name_locked) comes first for a no-login customer.
CREATE OR REPLACE FUNCTION public.customer_name_for_key(p_key text)
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  WITH k AS (
    SELECT o.customer_name, o.customer_phone, o.created_at
    FROM order_customer_keys() x JOIN orders o ON o.id = x.order_id
    WHERE x.customer_key = p_key
  )
  SELECT COALESCE(
    CASE WHEN p_key LIKE 'p:%' THEN (SELECT NULLIF(btrim(p.full_name), '') FROM profiles p WHERE p.id::text = substr(p_key, 3)) END,
    (SELECT NULLIF(btrim(c.full_name), '') FROM customers c WHERE c.customer_key = p_key AND c.name_locked),
    (SELECT NULLIF(btrim(k.customer_name), '') FROM k
     WHERE p_key NOT LIKE 'ph:%' OR bd_phone_key(k.customer_phone) = substr(p_key, 4)
     ORDER BY k.created_at DESC LIMIT 1),
    (SELECT NULLIF(btrim(c.full_name), '') FROM customers c WHERE c.customer_key = p_key),
    (SELECT NULLIF(btrim(k.customer_name), '') FROM k ORDER BY k.created_at DESC LIMIT 1),
    customer_main_phone_key(p_key),
    p_key);
$function$;

-- Fix 74.1: the Customers list shows a name Naeem set (name_locked) first.
CREATE OR REPLACE FUNCTION public.admin_customers_v2()
 RETURNS TABLE(customer_key text, profile_id uuid, full_name text, email text, phone text, order_count bigint, total_spent numeric, total_due numeric, last_order_at timestamp with time zone, joined_at timestamp with time zone)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  WITH k AS (SELECT * FROM order_customer_keys()),
  agg AS (
    SELECT k.customer_key,
           count(*) FILTER (WHERE o.status <> 'cancelled') AS order_count,
           COALESCE(sum(o.total) FILTER (WHERE o.status <> 'cancelled'), 0) AS spent,
           COALESCE(sum(k.due), 0) AS due,
           max(o.created_at) AS last_at,
           (array_agg(o.customer_name ORDER BY o.created_at DESC))[1] AS last_name,
           (array_agg(o.customer_phone ORDER BY o.created_at DESC))[1] AS last_phone,
           -- Batch 55: name and number from orders on the customer's own number
           -- (not from an extra number it got in a merge).
           count(*) FILTER (WHERE k.customer_key NOT LIKE 'ph:%' OR bd_phone_key(o.customer_phone) = substr(k.customer_key, 4)) AS own_n,
           (array_agg(o.customer_name ORDER BY o.created_at DESC) FILTER (WHERE k.customer_key NOT LIKE 'ph:%' OR bd_phone_key(o.customer_phone) = substr(k.customer_key, 4)))[1] AS own_name,
           (array_agg(o.customer_phone ORDER BY o.created_at DESC) FILTER (WHERE k.customer_key NOT LIKE 'ph:%' OR bd_phone_key(o.customer_phone) = substr(k.customer_key, 4)))[1] AS own_phone
    FROM k JOIN orders o ON o.id = k.order_id
    GROUP BY k.customer_key
  ),
  allrows AS (
    SELECT 'p:' || p.id AS customer_key, p.id AS profile_id, COALESCE(p.full_name, '') AS full_name,
           u.email::text AS email, COALESCE(p.phone, '') AS phone,
           COALESCE(a.order_count, 0) AS order_count, COALESCE(a.spent, 0) AS spent,
           COALESCE(a.due, 0) AS due, a.last_at, p.created_at AS joined_at
    FROM profiles p
    JOIN auth.users u ON u.id = p.id
    LEFT JOIN agg a ON a.customer_key = 'p:' || p.id
    WHERE p.role = 'customer'
    UNION ALL
    SELECT a.customer_key, NULL::uuid,
           CASE WHEN c.name_locked AND NULLIF(btrim(c.full_name), '') IS NOT NULL THEN c.full_name
                WHEN a.own_n > 0 THEN COALESCE(a.own_name, '')
                ELSE COALESCE(NULLIF(c.full_name, ''), a.last_name, '') END, '',
           CASE WHEN a.own_n > 0 THEN COALESCE(a.own_phone, '') ELSE COALESCE(NULLIF(c.phone, ''), substr(a.customer_key, 4)) END,
           a.order_count, a.spent, a.due, a.last_at, NULL::timestamptz
    FROM agg a
    LEFT JOIN customers c ON c.customer_key = a.customer_key
    WHERE a.customer_key NOT LIKE 'p:%'
  )
  SELECT r.customer_key, r.profile_id, r.full_name, r.email, r.phone, r.order_count,
         CASE WHEN staff_can('see_sales') THEN r.spent END,
         CASE WHEN staff_can('see_sales') OR staff_can('view_orders') THEN r.due END,
         r.last_at, r.joined_at
  FROM allrows r
  WHERE staff_can('view_customers')
  ORDER BY r.last_at DESC NULLS LAST, r.joined_at DESC NULLS LAST;
$function$;

CREATE OR REPLACE FUNCTION public.admin_set_customer_name(p_customer_key text, p_name text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_key  text := NULLIF(btrim(COALESCE(p_customer_key, '')), '');
  v_name text := regexp_replace(btrim(COALESCE(p_name, '')), '\s+', ' ', 'g');
  v_old  text;
BEGIN
  IF NOT (is_admin() OR staff_can('manage_customers')) THEN
    RAISE EXCEPTION 'Only the Super Admin or staff with "Manage customers" can change a name.';
  END IF;
  IF char_length(v_name) < 2 OR char_length(v_name) > 80 THEN
    RAISE EXCEPTION 'A name needs 2 to 80 characters.';
  END IF;
  IF NOT customer_key_known(v_key) THEN
    RAISE EXCEPTION 'Open the customer again.';
  END IF;
  v_old := customer_name_for_key(v_key);
  IF v_old IS NOT DISTINCT FROM v_name THEN
    RETURN jsonb_build_object('name', v_name, 'changed', false);
  END IF;

  IF v_key LIKE 'p:%' THEN
    UPDATE profiles SET full_name = v_name WHERE id::text = substr(v_key, 3) AND role = 'customer';
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Open the customer again.';
    END IF;
  ELSE
    INSERT INTO customers (customer_key, phone_key, full_name, phone, name_locked, created_by, created_by_username, updated_by_username)
    VALUES (v_key, customer_main_phone_key(v_key), v_name, COALESCE(customer_main_phone_key(v_key), ''), true,
            auth.uid(), current_actor_username(), current_actor_username())
    ON CONFLICT (customer_key) DO UPDATE
      SET full_name = EXCLUDED.full_name, name_locked = true,
          updated_at = now(), updated_by_username = current_actor_username();
  END IF;

  PERFORM write_activity('customer.renamed', 'customer', v_key, v_name,
    format('Name changed from %s to %s', COALESCE(v_old, '(none)'), v_name),
    jsonb_build_object('from', v_old, 'to', v_name));
  RETURN jsonb_build_object('name', v_name, 'changed', true);
END;
$function$;

-- ------------------------------------------- Delivery / WhatsApp numbers (E2)

-- Every number of a customer: the main one and the extra ones.
CREATE OR REPLACE FUNCTION public.customer_number_keys(p_key text)
 RETURNS SETOF text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT customer_main_phone_key(p_key) WHERE customer_main_phone_key(p_key) IS NOT NULL
  UNION
  SELECT cp.phone_key FROM customer_phones cp WHERE cp.customer_key = p_key;
$function$;

-- The number for one role; NULL = the main number (also when the picked
-- number is no longer one of theirs).
CREATE OR REPLACE FUNCTION public.customer_role_phone(p_key text, p_role text)
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT n FROM (
    SELECT CASE WHEN p_role = 'delivery' THEN r.delivery_phone_key ELSE r.whatsapp_phone_key END AS n
    FROM customer_contact_roles r WHERE r.customer_key = p_key
  ) x
  WHERE x.n IS NOT NULL AND x.n IN (SELECT customer_number_keys(p_key));
$function$;

CREATE OR REPLACE FUNCTION public.admin_customer_contact_roles(p_customer_key text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF NOT staff_can('view_customers') THEN
    RAISE EXCEPTION 'Not authorized.';
  END IF;
  RETURN jsonb_build_object(
    'delivery_phone', customer_role_phone(p_customer_key, 'delivery'),
    'whatsapp_phone', customer_role_phone(p_customer_key, 'whatsapp'));
END;
$function$;

CREATE OR REPLACE FUNCTION public.admin_set_number_role(p_customer_key text, p_phone text, p_role text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_key   text := NULLIF(btrim(COALESCE(p_customer_key, '')), '');
  v_phone text := bd_phone_key(p_phone);
  v_main  text;
  v_store text;
BEGIN
  IF NOT (is_admin() OR staff_can('manage_customers')) THEN
    RAISE EXCEPTION 'Only the Super Admin or staff with "Manage customers" can do this.';
  END IF;
  IF p_role NOT IN ('delivery', 'whatsapp') THEN
    RAISE EXCEPTION 'Pick Delivery or WhatsApp.';
  END IF;
  IF NOT customer_key_known(v_key) THEN
    RAISE EXCEPTION 'Open the customer again.';
  END IF;
  IF v_phone IS NULL OR v_phone NOT IN (SELECT customer_number_keys(v_key)) THEN
    RAISE EXCEPTION 'That number is not one of this customer''s numbers.';
  END IF;
  v_main := customer_main_phone_key(v_key);
  -- The main number is the default: stored as NULL, so it follows the main number.
  v_store := CASE WHEN v_phone = v_main THEN NULL ELSE v_phone END;
  INSERT INTO customer_contact_roles (customer_key, delivery_phone_key, whatsapp_phone_key, updated_by_username)
  VALUES (v_key,
          CASE WHEN p_role = 'delivery' THEN v_store END,
          CASE WHEN p_role = 'whatsapp' THEN v_store END,
          current_actor_username())
  ON CONFLICT (customer_key) DO UPDATE SET
    delivery_phone_key = CASE WHEN p_role = 'delivery' THEN v_store ELSE customer_contact_roles.delivery_phone_key END,
    whatsapp_phone_key = CASE WHEN p_role = 'whatsapp' THEN v_store ELSE customer_contact_roles.whatsapp_phone_key END,
    updated_at = now(),
    updated_by_username = current_actor_username();
  PERFORM write_activity('customer.number_role', 'customer', v_key, customer_name_for_key(v_key),
    format('%s number set to %s', CASE WHEN p_role = 'delivery' THEN 'Delivery' ELSE 'WhatsApp' END, v_phone),
    jsonb_build_object('role', p_role, 'phone', v_phone));
  RETURN jsonb_build_object('role', p_role, 'phone', v_phone);
END;
$function$;

-- The number to open WhatsApp on for an order's customer (NULL = the order's own phone).
CREATE OR REPLACE FUNCTION public.admin_order_whatsapp_phone(p_order_id uuid)
 RETURNS text
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_key text;
BEGIN
  IF NOT staff_can('view_orders') THEN
    RAISE EXCEPTION 'Not authorized.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM customer_contact_roles WHERE whatsapp_phone_key IS NOT NULL) THEN
    RETURN NULL;
  END IF;
  SELECT k.customer_key INTO v_key FROM order_customer_keys() k WHERE k.order_id = p_order_id;
  RETURN customer_role_phone(v_key, 'whatsapp');
END;
$function$;

-- ------------------------------------------------- photos, wallets, orders

-- E4: the Google photo (https only), login kind and last sign-in of every
-- login customer. Staff with "View customers" only.
CREATE OR REPLACE FUNCTION public.admin_customer_logins()
 RETURNS TABLE(customer_key text, photo_url text, provider text, last_sign_in_at timestamptz)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT 'p:' || p.id,
         (SELECT x FROM (VALUES (u.raw_user_meta_data ->> 'avatar_url'), (u.raw_user_meta_data ->> 'picture')) v(x)
          WHERE x ~ '^https://' LIMIT 1),
         u.raw_app_meta_data ->> 'provider',
         u.last_sign_in_at
  FROM profiles p
  JOIN auth.users u ON u.id = p.id
  WHERE p.role = 'customer' AND staff_can('view_customers');
$function$;

-- E5: what each customer has in their wallet ("View profit & costs").
CREATE OR REPLACE FUNCTION public.admin_customer_wallets()
 RETURNS TABLE(customer_key text, balance numeric)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT store_wallet_owner(e.customer_key), sum(e.amount)
  FROM store_wallet_entries e
  WHERE staff_can('view_profit_costs')
  GROUP BY 1
  HAVING sum(e.amount) <> 0;
$function$;

-- The customer page's orders: v2 plus the private note (staff with "View
-- orders") and the source (Kaarbar tag).
CREATE OR REPLACE FUNCTION public.admin_customer_orders_v3(p_customer_key text)
 RETURNS TABLE(id uuid, order_number text, created_at timestamp with time zone, status text, item_count bigint, total numeric, due numeric, note text, source text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT o.id, o.order_number, o.created_at, o.status,
         (SELECT COALESCE(sum(i.quantity), 0) FROM order_items i WHERE i.order_id = o.id),
         CASE WHEN staff_can('see_sales') OR staff_can('view_orders') THEN o.total END,
         CASE WHEN staff_can('see_sales') OR staff_can('view_orders') THEN k.due END,
         CASE WHEN staff_can('view_orders') THEN (SELECT NULLIF(btrim(n.admin_note), '') FROM order_private_notes n WHERE n.order_id = o.id) END,
         o.source
  FROM order_customer_keys() k
  JOIN orders o ON o.id = k.order_id
  WHERE staff_can('view_customers') AND k.customer_key = p_customer_key
  ORDER BY o.created_at DESC;
$function$;

-- ------------------------------------------------------ merging logins (E3)

-- Fix 74.1: a login may be merged into another login (Super Admin). A
-- login that is already joined can't be merged again, nor merged into.
CREATE OR REPLACE FUNCTION public.customer_merge_refusal(p_keep_key text, p_remove_key text)
 RETURNS text
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_rem_pk text;
BEGIN
  IF NOT customer_key_known(p_keep_key) THEN
    RETURN 'Open the customer again.';
  END IF;
  IF NOT customer_key_known(p_remove_key) THEN
    RETURN 'That customer was not found. Search again.';
  END IF;
  IF p_keep_key = p_remove_key THEN
    RETURN 'Pick another customer.';
  END IF;
  IF EXISTS (SELECT 1 FROM customer_login_joins j WHERE 'p:' || j.profile_id IN (p_keep_key, p_remove_key)) THEN
    RETURN 'This login is already joined into another customer.';
  END IF;
  IF p_remove_key LIKE 'p:%' THEN
    IF p_keep_key LIKE 'p:%' AND is_admin() THEN
      RETURN NULL;
    END IF;
    RETURN 'Has a login. Open it and merge this customer into it.';
  END IF;
  v_rem_pk := customer_main_phone_key(p_remove_key);
  IF v_rem_pk IS NULL THEN
    RETURN 'No phone number, so it can''t be merged.';
  END IF;
  IF customer_main_phone_key(p_keep_key) IS NULL THEN
    RETURN 'This customer has no phone number, so another customer can''t be merged into it.';
  END IF;
  IF customer_phone_owner(v_rem_pk) IS DISTINCT FROM p_remove_key THEN
    RETURN 'That customer''s number belongs to another customer. Search again.';
  END IF;
  RETURN NULL;
END;
$function$;

-- The login merge itself (called by admin_merge_customers; never by the app).
CREATE OR REPLACE FUNCTION public.customer_merge_logins(p_keep_key text, p_remove_key text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_keep      text := p_keep_key;
  v_rem       text := p_remove_key;
  v_keep_id   uuid := substr(p_keep_key, 3)::uuid;
  v_rem_id    uuid := substr(p_remove_key, 3)::uuid;
  v_kp        profiles%ROWTYPE;
  v_rp        profiles%ROWTYPE;
  v_keep_pk   text;
  v_rem_pk    text;
  v_nums      text[];
  v_keep_name text;
  v_rem_name  text;
  v_moved     jsonb := '[]'::jsonb;
  v_part      jsonb;
  v_before    jsonb;
  v_dues0     numeric;
  v_orders0   bigint;
  v_row       customers%ROWTYPE;
  v_note      text;
  v_tags      text[];
  v_old_note  customer_notes%ROWTYPE;
  v_id        uuid;
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'Only the Super Admin can do this.';
  END IF;
  SELECT * INTO v_kp FROM profiles WHERE id = v_keep_id AND role = 'customer' FOR UPDATE;
  SELECT * INTO v_rp FROM profiles WHERE id = v_rem_id AND role = 'customer' FOR UPDATE;
  IF v_kp.id IS NULL OR v_rp.id IS NULL THEN
    RAISE EXCEPTION 'Open the customer again.';
  END IF;

  v_keep_name := customer_name_for_key(v_keep);
  v_rem_name := customer_name_for_key(v_rem);
  v_before := customer_money_totals();
  SELECT COALESCE(sum(d.order_due + d.previous_left), 0) INTO v_dues0 FROM money_customer_dues() d;
  SELECT count(*) INTO v_orders0 FROM order_customer_keys() k WHERE k.customer_key IN (v_keep, v_rem);

  -- 1. The kept login gets the other one's number and address when it has none.
  IF bd_phone_key(v_kp.phone) IS NULL AND bd_phone_key(v_rp.phone) IS NOT NULL THEN
    v_moved := v_moved || jsonb_build_array(jsonb_build_object('table', 'profiles', 'id', v_keep_id, 'old', jsonb_build_object('phone', v_kp.phone)));
    UPDATE profiles SET phone = v_rp.phone WHERE id = v_keep_id;
  END IF;
  IF btrim(COALESCE(v_kp.address_line, '')) = '' AND btrim(COALESCE(v_rp.address_line, '')) <> '' THEN
    v_moved := v_moved || jsonb_build_array(jsonb_build_object('table', 'profiles', 'id', v_keep_id,
      'old', jsonb_build_object('division', v_kp.division, 'district', v_kp.district, 'thana', v_kp.thana, 'address_line', v_kp.address_line)));
    UPDATE profiles SET division = v_rp.division, district = v_rp.district, thana = v_rp.thana, address_line = v_rp.address_line
    WHERE id = v_keep_id;
  END IF;
  v_keep_pk := customer_main_phone_key(v_keep);
  v_rem_pk := bd_phone_key(v_rp.phone);

  -- 2. Numbers: the other login's extra numbers move; its own number
  --    becomes the kept customer's (an extra number, or their main one
  --    when it is the same), so orders, dues and wallet on it follow.
  v_nums := COALESCE(ARRAY(SELECT x FROM (SELECT v_rem_pk AS x UNION SELECT cp.phone_key FROM customer_phones cp WHERE cp.customer_key = v_rem) s
                           WHERE x IS NOT NULL), '{}'::text[]);
  SELECT COALESCE(jsonb_agg(jsonb_build_object('table', 'customer_phones', 'id', cp.phone_key,
           'old', jsonb_build_object('customer_key', cp.customer_key, 'source', cp.source))), '[]'::jsonb)
  INTO v_part FROM customer_phones cp WHERE cp.customer_key = v_rem;
  v_moved := v_moved || v_part;
  UPDATE customer_phones SET customer_key = v_keep, source = 'merge' WHERE customer_key = v_rem;
  IF v_rem_pk IS NOT NULL AND NOT EXISTS (SELECT 1 FROM customer_phones WHERE phone_key = v_rem_pk) THEN
    INSERT INTO customer_phones (phone_key, customer_key, phone, source, created_by, created_by_username)
    VALUES (v_rem_pk, v_keep, v_rem_pk, 'merge', auth.uid(), current_actor_username());
    v_moved := v_moved || jsonb_build_array(jsonb_build_object('table', 'customer_phones', 'id', v_rem_pk, 'old', NULL));
  END IF;

  -- 3. Money rows and old bills keyed by a number of the other login.
  IF v_keep_pk IS NOT NULL THEN
    WITH old AS (SELECT t.id, t.phone_key FROM customer_opening_dues t WHERE t.phone_key = ANY (v_nums) AND t.phone_key <> v_keep_pk),
    upd AS (UPDATE customer_opening_dues t SET phone_key = v_keep_pk FROM old WHERE t.id = old.id RETURNING old.id, old.phone_key)
    SELECT COALESCE(jsonb_agg(jsonb_build_object('table', 'customer_opening_dues', 'id', upd.id,
             'old', jsonb_build_object('phone_key', upd.phone_key))), '[]'::jsonb) INTO v_part FROM upd;
    v_moved := v_moved || v_part;

    WITH old AS (SELECT t.id, t.phone_key FROM customer_due_payments t WHERE t.phone_key = ANY (v_nums) AND t.phone_key <> v_keep_pk),
    upd AS (UPDATE customer_due_payments t SET phone_key = v_keep_pk FROM old WHERE t.id = old.id RETURNING old.id, old.phone_key)
    SELECT COALESCE(jsonb_agg(jsonb_build_object('table', 'customer_due_payments', 'id', upd.id,
             'old', jsonb_build_object('phone_key', upd.phone_key))), '[]'::jsonb) INTO v_part FROM upd;
    v_moved := v_moved || v_part;

    WITH old AS (SELECT t.id, t.phone_key FROM customer_previous_corrections t WHERE t.phone_key = ANY (v_nums) AND t.phone_key <> v_keep_pk),
    upd AS (UPDATE customer_previous_corrections t SET phone_key = v_keep_pk FROM old WHERE t.id = old.id RETURNING old.id, old.phone_key)
    SELECT COALESCE(jsonb_agg(jsonb_build_object('table', 'customer_previous_corrections', 'id', upd.id,
             'old', jsonb_build_object('phone_key', upd.phone_key))), '[]'::jsonb) INTO v_part FROM upd;
    v_moved := v_moved || v_part;
  END IF;

  WITH old AS (SELECT t.id, t.customer_key, t.phone_key FROM customer_due_reminders t
               WHERE t.customer_key = v_rem OR (v_keep_pk IS NOT NULL AND t.phone_key = ANY (v_nums))),
  upd AS (UPDATE customer_due_reminders t
          SET customer_key = v_keep, phone_key = CASE WHEN old.phone_key IS NULL OR v_keep_pk IS NULL THEN old.phone_key ELSE v_keep_pk END
          FROM old WHERE t.id = old.id RETURNING old.id, old.customer_key, old.phone_key)
  SELECT COALESCE(jsonb_agg(jsonb_build_object('table', 'customer_due_reminders', 'id', upd.id,
           'old', jsonb_build_object('customer_key', upd.customer_key, 'phone_key', upd.phone_key))), '[]'::jsonb) INTO v_part FROM upd;
  v_moved := v_moved || v_part;

  WITH old AS (SELECT t.id, t.customer_key, t.phone_key FROM kaarbar_bills t
               WHERE t.customer_key = v_rem OR (v_keep_pk IS NOT NULL AND t.phone_key = ANY (v_nums))),
  upd AS (UPDATE kaarbar_bills t
          SET customer_key = CASE WHEN old.customer_key = v_rem THEN v_keep ELSE old.customer_key END,
              phone_key = CASE WHEN old.phone_key IS NULL OR v_keep_pk IS NULL THEN old.phone_key ELSE v_keep_pk END
          FROM old WHERE t.id = old.id RETURNING old.id, old.customer_key, old.phone_key)
  SELECT COALESCE(jsonb_agg(jsonb_build_object('table', 'kaarbar_bills', 'id', upd.id,
           'old', jsonb_build_object('customer_key', upd.customer_key, 'phone_key', upd.phone_key))), '[]'::jsonb) INTO v_part FROM upd;
  v_moved := v_moved || v_part;

  WITH old AS (SELECT t.id, t.customer_key FROM kaarbar_imports t WHERE t.customer_key = v_rem),
  upd AS (UPDATE kaarbar_imports t SET customer_key = v_keep FROM old WHERE t.id = old.id RETURNING old.id, old.customer_key)
  SELECT COALESCE(jsonb_agg(jsonb_build_object('table', 'kaarbar_imports', 'id', upd.id,
           'old', jsonb_build_object('customer_key', upd.customer_key))), '[]'::jsonb) INTO v_part FROM upd;
  v_moved := v_moved || v_part;

  -- 4. Website orders move to the kept login (they show in its My orders).
  --    Old Kaarbar orders can't change customer; they follow through the
  --    join (step 8).
  PERFORM set_config('app.activity_quiet', 'on', true);
  WITH upd AS (UPDATE orders o SET customer_id = v_keep_id WHERE o.customer_id = v_rem_id AND o.source <> 'kaarbar' RETURNING o.id)
  SELECT COALESCE(jsonb_agg(jsonb_build_object('table', 'orders.customer_id', 'id', upd.id, 'old', v_rem_id)), '[]'::jsonb) INTO v_part FROM upd;
  v_moved := v_moved || v_part;
  WITH upd AS (UPDATE orders o SET admin_customer_id = v_keep_id WHERE o.admin_customer_id = v_rem_id AND o.source <> 'kaarbar' RETURNING o.id)
  SELECT COALESCE(jsonb_agg(jsonb_build_object('table', 'orders.admin_customer_id', 'id', upd.id, 'old', v_rem_id)), '[]'::jsonb) INTO v_part FROM upd;
  v_moved := v_moved || v_part;
  PERFORM set_config('app.activity_quiet', 'off', true);

  -- 5. Notes and tags: the other login's note goes under the kept one's; tags join.
  SELECT * INTO v_old_note FROM customer_notes WHERE customer_id = v_rem_id FOR UPDATE;
  IF v_old_note.customer_id IS NOT NULL THEN
    v_moved := v_moved || jsonb_build_array(jsonb_build_object('table', 'customer_notes', 'id', v_rem_id, 'old', to_jsonb(v_old_note)));
    v_note := NULLIF(btrim(COALESCE(v_old_note.note, '')), '');
    v_tags := COALESCE(v_old_note.tags, '{}'::text[]);
    DELETE FROM customer_notes WHERE customer_id = v_rem_id;
    SELECT * INTO v_old_note FROM customer_notes WHERE customer_id = v_keep_id FOR UPDATE;
    v_moved := v_moved || jsonb_build_array(jsonb_build_object('table', 'customer_notes', 'id', v_keep_id,
                 'old', CASE WHEN v_old_note.customer_id IS NULL THEN NULL ELSE to_jsonb(v_old_note) END));
    IF v_note IS NOT NULL THEN
      v_note := format('From %s (other login):', v_rem_name) || E'\n' || v_note;
    END IF;
    IF v_old_note.customer_id IS NOT NULL THEN
      UPDATE customer_notes
      SET note = left(CASE WHEN v_note IS NULL THEN COALESCE(v_old_note.note, '')
                           WHEN btrim(COALESCE(v_old_note.note, '')) = '' THEN v_note
                           ELSE v_old_note.note || E'\n\n' || v_note END, 2000),
          tags = ARRAY(SELECT DISTINCT t FROM unnest(COALESCE(v_old_note.tags, '{}'::text[]) || v_tags) t ORDER BY t),
          updated_at = now(), updated_by = current_actor_username()
      WHERE customer_id = v_keep_id;
    ELSE
      INSERT INTO customer_notes (customer_id, note, tags, updated_at, updated_by)
      VALUES (v_keep_id, left(COALESCE(v_note, ''), 2000), v_tags, now(), current_actor_username());
    END IF;
  END IF;

  -- 6. Wishlist, wallet access, number roles.
  SELECT COALESCE(jsonb_agg(jsonb_build_object('table', 'wishlist_items', 'id', w.product_id, 'old', v_rem_id)), '[]'::jsonb)
  INTO v_part FROM wishlist_items w WHERE w.customer_id = v_rem_id;
  v_moved := v_moved || v_part;
  INSERT INTO wishlist_items (customer_id, product_id, created_at)
  SELECT v_keep_id, w.product_id, w.created_at FROM wishlist_items w WHERE w.customer_id = v_rem_id
  ON CONFLICT (customer_id, product_id) DO NOTHING;
  DELETE FROM wishlist_items WHERE customer_id = v_rem_id;

  IF EXISTS (SELECT 1 FROM store_wallet_access WHERE customer_key = v_rem) THEN
    v_moved := v_moved || jsonb_build_array(jsonb_build_object('table', 'store_wallet_access', 'id', v_rem,
                 'old', (SELECT to_jsonb(a) FROM store_wallet_access a WHERE a.customer_key = v_rem)));
    IF EXISTS (SELECT 1 FROM store_wallet_access WHERE customer_key = v_keep) THEN
      DELETE FROM store_wallet_access WHERE customer_key = v_rem;
    ELSE
      UPDATE store_wallet_access SET customer_key = v_keep WHERE customer_key = v_rem;
    END IF;
  END IF;

  IF EXISTS (SELECT 1 FROM customer_contact_roles WHERE customer_key = v_rem) THEN
    v_moved := v_moved || jsonb_build_array(jsonb_build_object('table', 'customer_contact_roles', 'id', v_rem,
                 'old', (SELECT to_jsonb(r) FROM customer_contact_roles r WHERE r.customer_key = v_rem)));
    DELETE FROM customer_contact_roles WHERE customer_key = v_rem;
  END IF;

  -- 7. The other login's customer row: hidden, marked as joined.
  SELECT * INTO v_row FROM customers WHERE customer_key = v_rem FOR UPDATE;
  v_moved := v_moved || jsonb_build_array(jsonb_build_object('table', 'customers', 'id', v_rem,
               'old', CASE WHEN v_row.customer_key IS NULL THEN NULL ELSE to_jsonb(v_row) END));
  INSERT INTO customers (customer_key, phone_key, full_name, note, hidden, created_by, created_by_username, updated_by_username)
  VALUES (v_rem, NULL, COALESCE(v_rp.full_name, ''),
          format('Joined into %s (%s) on %s. Orders, money and notes are there.',
                 v_keep_name, v_keep, to_char(now() AT TIME ZONE 'Asia/Dhaka', 'DD Mon YYYY')),
          true, auth.uid(), current_actor_username(), current_actor_username())
  ON CONFLICT (customer_key) DO UPDATE
    SET phone_key = NULL, hidden = true, note = EXCLUDED.note,
        updated_at = now(), updated_by_username = current_actor_username();

  -- 8. The log, then the join (anything she does with the other login later
  --    belongs to the kept customer). The wallet entries move by the
  --    Batch 60 trigger on customer_merges.
  INSERT INTO customer_merges (kind, kept_key, removed_key, moved, created_by, created_by_username)
  VALUES ('merge', v_keep, v_rem, v_moved, auth.uid(), current_actor_username())
  RETURNING id INTO v_id;
  INSERT INTO customer_login_joins (profile_id, kept_profile_id, merge_id, created_by_username)
  VALUES (v_rem_id, v_keep_id, v_id, current_actor_username());

  -- The money and the orders must not change.
  IF customer_money_totals() IS DISTINCT FROM v_before
     OR (SELECT COALESCE(sum(d.order_due + d.previous_left), 0) FROM money_customer_dues() d) IS DISTINCT FROM v_dues0 THEN
    RAISE EXCEPTION 'The money totals would change, so nothing was merged.';
  END IF;
  IF (SELECT count(*) FROM order_customer_keys() k WHERE k.customer_key = v_keep) IS DISTINCT FROM v_orders0
     OR EXISTS (SELECT 1 FROM order_customer_keys() k WHERE k.customer_key = v_rem) THEN
    RAISE EXCEPTION 'Some orders would not move, so nothing was merged.';
  END IF;

  PERFORM write_activity('customer.merged', 'customer', v_keep, v_keep_name,
    format('Merged login %s (%s) into %s', v_rem_name, (SELECT u.email FROM auth.users u WHERE u.id = v_rem_id), v_keep_name),
    jsonb_build_object('merge_id', v_id, 'removed_key', v_rem, 'rows', jsonb_array_length(v_moved), 'login', true));
  RETURN jsonb_build_object('merge_id', v_id, 'kept_name', v_keep_name, 'removed_name', v_rem_name,
                            'moved', jsonb_array_length(v_moved));
END;
$function$;

-- Fix 74.1: a login merged into a login goes to customer_merge_logins;
-- the rest is the Batch 55 function, plus the removed customer's number
-- roles are dropped (the kept customer keeps theirs).
CREATE OR REPLACE FUNCTION public.admin_merge_customers(p_keep_key text, p_remove_key text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_keep      text := NULLIF(btrim(COALESCE(p_keep_key, '')), '');
  v_rem       text := NULLIF(btrim(COALESCE(p_remove_key, '')), '');
  v_reason    text;
  v_keep_pk   text;
  v_rem_pk    text;
  v_keep_name text;
  v_rem_name  text;
  v_nums      text[];
  v_moved     jsonb := '[]'::jsonb;
  v_part      jsonb;
  v_before    jsonb;
  v_dues0     numeric;
  v_row       customers%ROWTYPE;
  v_note      text;
  v_old_note  text;
  v_id        uuid;
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'Only the Super Admin can do this.';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('customer_phones'));
  v_reason := customer_merge_refusal(v_keep, v_rem);
  IF v_reason IS NOT NULL THEN
    RAISE EXCEPTION '%', v_reason;
  END IF;
  -- Fix 74.1: two logins.
  IF v_rem LIKE 'p:%' THEN
    RETURN customer_merge_logins(v_keep, v_rem);
  END IF;

  v_keep_pk := customer_main_phone_key(v_keep);
  v_rem_pk := customer_main_phone_key(v_rem);
  v_keep_name := customer_name_for_key(v_keep);
  v_rem_name := customer_name_for_key(v_rem);
  v_nums := ARRAY[v_rem_pk] || COALESCE(ARRAY(
    SELECT cp.phone_key FROM customer_phones cp WHERE cp.customer_key = v_rem AND cp.phone_key <> v_rem_pk ORDER BY cp.created_at), '{}'::text[]);
  v_before := customer_money_totals();
  SELECT COALESCE(sum(d.order_due + d.previous_left), 0) INTO v_dues0 FROM money_customer_dues() d;

  -- 1. Every number of the removed customer becomes an extra number of
  --    the kept one.
  SELECT COALESCE(jsonb_agg(jsonb_build_object('table', 'customer_phones', 'id', cp.phone_key,
           'old', jsonb_build_object('customer_key', cp.customer_key, 'source', cp.source))), '[]'::jsonb)
  INTO v_part FROM customer_phones cp WHERE cp.phone_key = ANY (v_nums);
  v_moved := v_moved || v_part;
  UPDATE customer_phones SET customer_key = v_keep, source = 'merge' WHERE phone_key = ANY (v_nums);
  IF NOT EXISTS (SELECT 1 FROM customer_phones WHERE phone_key = v_rem_pk) THEN
    INSERT INTO customer_phones (phone_key, customer_key, phone, source, created_by, created_by_username)
    VALUES (v_rem_pk, v_keep, v_rem_pk, 'merge', auth.uid(), current_actor_username());
    v_moved := v_moved || jsonb_build_array(jsonb_build_object('table', 'customer_phones', 'id', v_rem_pk, 'old', NULL));
  END IF;

  -- 2. Money rows and old bills: only who they belong to changes.
  WITH old AS (SELECT t.id, t.phone_key FROM customer_opening_dues t WHERE t.phone_key = ANY (v_nums)),
  upd AS (UPDATE customer_opening_dues t SET phone_key = v_keep_pk FROM old WHERE t.id = old.id RETURNING old.id, old.phone_key)
  SELECT COALESCE(jsonb_agg(jsonb_build_object('table', 'customer_opening_dues', 'id', upd.id,
           'old', jsonb_build_object('phone_key', upd.phone_key))), '[]'::jsonb) INTO v_part FROM upd;
  v_moved := v_moved || v_part;

  WITH old AS (SELECT t.id, t.phone_key FROM customer_due_payments t WHERE t.phone_key = ANY (v_nums)),
  upd AS (UPDATE customer_due_payments t SET phone_key = v_keep_pk FROM old WHERE t.id = old.id RETURNING old.id, old.phone_key)
  SELECT COALESCE(jsonb_agg(jsonb_build_object('table', 'customer_due_payments', 'id', upd.id,
           'old', jsonb_build_object('phone_key', upd.phone_key))), '[]'::jsonb) INTO v_part FROM upd;
  v_moved := v_moved || v_part;

  WITH old AS (SELECT t.id, t.phone_key FROM customer_previous_corrections t WHERE t.phone_key = ANY (v_nums)),
  upd AS (UPDATE customer_previous_corrections t SET phone_key = v_keep_pk FROM old WHERE t.id = old.id RETURNING old.id, old.phone_key)
  SELECT COALESCE(jsonb_agg(jsonb_build_object('table', 'customer_previous_corrections', 'id', upd.id,
           'old', jsonb_build_object('phone_key', upd.phone_key))), '[]'::jsonb) INTO v_part FROM upd;
  v_moved := v_moved || v_part;

  WITH old AS (SELECT t.id, t.customer_key, t.phone_key FROM customer_due_reminders t
               WHERE t.customer_key = v_rem OR t.phone_key = ANY (v_nums)),
  upd AS (UPDATE customer_due_reminders t
          SET customer_key = v_keep, phone_key = CASE WHEN old.phone_key IS NULL THEN NULL ELSE v_keep_pk END
          FROM old WHERE t.id = old.id RETURNING old.id, old.customer_key, old.phone_key)
  SELECT COALESCE(jsonb_agg(jsonb_build_object('table', 'customer_due_reminders', 'id', upd.id,
           'old', jsonb_build_object('customer_key', upd.customer_key, 'phone_key', upd.phone_key))), '[]'::jsonb) INTO v_part FROM upd;
  v_moved := v_moved || v_part;

  WITH old AS (SELECT t.id, t.customer_key, t.phone_key FROM kaarbar_bills t
               WHERE t.customer_key = v_rem OR t.phone_key = ANY (v_nums)),
  upd AS (UPDATE kaarbar_bills t
          SET customer_key = v_keep, phone_key = CASE WHEN old.phone_key IS NULL THEN NULL ELSE v_keep_pk END
          FROM old WHERE t.id = old.id RETURNING old.id, old.customer_key, old.phone_key)
  SELECT COALESCE(jsonb_agg(jsonb_build_object('table', 'kaarbar_bills', 'id', upd.id,
           'old', jsonb_build_object('customer_key', upd.customer_key, 'phone_key', upd.phone_key))), '[]'::jsonb) INTO v_part FROM upd;
  v_moved := v_moved || v_part;

  -- Batch 54's "Undo this merge" finds a customer's merges by key.
  WITH old AS (SELECT t.id, t.customer_key FROM kaarbar_imports t WHERE t.customer_key = v_rem),
  upd AS (UPDATE kaarbar_imports t SET customer_key = v_keep FROM old WHERE t.id = old.id RETURNING old.id, old.customer_key)
  SELECT COALESCE(jsonb_agg(jsonb_build_object('table', 'kaarbar_imports', 'id', upd.id,
           'old', jsonb_build_object('customer_key', upd.customer_key))), '[]'::jsonb) INTO v_part FROM upd;
  v_moved := v_moved || v_part;

  -- Fix 74.1: the kept customer keeps its own Delivery / WhatsApp numbers.
  IF EXISTS (SELECT 1 FROM customer_contact_roles WHERE customer_key = v_rem) THEN
    v_moved := v_moved || jsonb_build_array(jsonb_build_object('table', 'customer_contact_roles', 'id', v_rem,
                 'old', (SELECT to_jsonb(r) FROM customer_contact_roles r WHERE r.customer_key = v_rem)));
    DELETE FROM customer_contact_roles WHERE customer_key = v_rem;
  END IF;

  -- 3. The removed customer's own row goes; its note is added to the end
  --    of the kept customer's note.
  SELECT * INTO v_row FROM customers WHERE customer_key = v_rem FOR UPDATE;
  IF FOUND THEN
    v_note := NULLIF(btrim(COALESCE(v_row.note, '')), '');
    DELETE FROM customers WHERE customer_key = v_rem;
    v_moved := v_moved || jsonb_build_array(jsonb_build_object('table', 'customers', 'id', v_rem, 'old', to_jsonb(v_row)));
  END IF;
  IF v_note IS NOT NULL THEN
    v_note := format('From %s (%s):', v_rem_name, v_rem_pk) || E'\n' || v_note;
    IF v_keep LIKE 'p:%' THEN
      SELECT n.note INTO v_old_note FROM customer_notes n WHERE n.customer_id::text = substr(v_keep, 3) FOR UPDATE;
      IF FOUND THEN
        UPDATE customer_notes
        SET note = left(CASE WHEN btrim(v_old_note) = '' THEN v_note ELSE v_old_note || E'\n\n' || v_note END, 2000),
            updated_at = now(), updated_by = current_actor_username()
        WHERE customer_id::text = substr(v_keep, 3);
      ELSE
        INSERT INTO customer_notes (customer_id, note, tags, updated_at, updated_by)
        VALUES (substr(v_keep, 3)::uuid, left(v_note, 2000), '{}'::text[], now(), current_actor_username());
      END IF;
      v_moved := v_moved || jsonb_build_array(jsonb_build_object('table', 'customer_notes', 'id', substr(v_keep, 3),
                   'old', CASE WHEN v_old_note IS NULL THEN NULL ELSE jsonb_build_object('note', v_old_note) END));
    ELSE
      SELECT c.note INTO v_old_note FROM customers c WHERE c.customer_key = v_keep FOR UPDATE;
      IF FOUND THEN
        UPDATE customers
        SET note = CASE WHEN btrim(COALESCE(v_old_note, '')) = '' THEN v_note ELSE v_old_note || E'\n\n' || v_note END,
            updated_by_username = current_actor_username(), updated_at = now()
        WHERE customer_key = v_keep;
        v_moved := v_moved || jsonb_build_array(jsonb_build_object('table', 'customers', 'id', v_keep,
                     'old', jsonb_build_object('note', v_old_note)));
      ELSE
        INSERT INTO customers (customer_key, phone_key, note, created_by, created_by_username, updated_by_username)
        VALUES (v_keep, v_keep_pk, v_note, auth.uid(), current_actor_username(), current_actor_username());
        v_moved := v_moved || jsonb_build_array(jsonb_build_object('table', 'customers', 'id', v_keep, 'old', NULL));
      END IF;
    END IF;
  END IF;

  -- 4. Orders are not edited: they group under the kept customer through
  --    the numbers of step 1.

  -- The money must not change.
  IF customer_money_totals() IS DISTINCT FROM v_before
     OR (SELECT COALESCE(sum(d.order_due + d.previous_left), 0) FROM money_customer_dues() d) IS DISTINCT FROM v_dues0 THEN
    RAISE EXCEPTION 'The money totals would change, so nothing was merged.';
  END IF;

  -- 5. The log.
  INSERT INTO customer_merges (kind, kept_key, removed_key, moved, created_by, created_by_username)
  VALUES ('merge', v_keep, v_rem, v_moved, auth.uid(), current_actor_username())
  RETURNING id INTO v_id;
  PERFORM write_activity('customer.merged', 'customer', v_keep, v_keep_name,
    format('Merged %s (%s) into %s', v_rem_name, v_rem_pk, v_keep_name),
    jsonb_build_object('merge_id', v_id, 'removed_key', v_rem, 'rows', jsonb_array_length(v_moved)));
  RETURN jsonb_build_object('merge_id', v_id, 'kept_name', v_keep_name, 'removed_name', v_rem_name,
                            'moved', jsonb_array_length(v_moved));
END;
$function$;

-- Fix 74.1: each side's login (email, last sign-in), so Naeem keeps the
-- login she uses.
CREATE OR REPLACE FUNCTION public.admin_merge_preview(p_keep_key text, p_remove_key text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_keep   text := NULLIF(btrim(COALESCE(p_keep_key, '')), '');
  v_rem    text := NULLIF(btrim(COALESCE(p_remove_key, '')), '');
  v_reason text;
  v_k      jsonb;
  v_r      jsonb;
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'Only the Super Admin can do this.';
  END IF;
  v_reason := customer_merge_refusal(v_keep, v_rem);
  IF v_reason IS NOT NULL THEN
    RAISE EXCEPTION '%', v_reason;
  END IF;
  v_k := customer_merge_side(v_keep);
  v_r := customer_merge_side(v_rem);
  RETURN jsonb_build_object(
    'keep', v_k,
    'remove', v_r,
    'after', jsonb_build_object(
      'orders', (v_k ->> 'orders')::integer + (v_r ->> 'orders')::integer,
      'due', (v_k ->> 'due')::numeric + (v_r ->> 'due')::numeric + (v_k ->> 'previous')::numeric + (v_r ->> 'previous')::numeric),
    'kept_name', customer_name_for_key(v_keep),
    'removed_name', customer_name_for_key(v_rem),
    'removed_phone', customer_main_phone_key(v_rem),
    'keep_login', (SELECT jsonb_build_object('email', u.email, 'last_sign_in_at', u.last_sign_in_at)
                   FROM auth.users u WHERE v_keep LIKE 'p:%' AND u.id::text = substr(v_keep, 3)),
    'remove_login', (SELECT jsonb_build_object('email', u.email, 'last_sign_in_at', u.last_sign_in_at)
                     FROM auth.users u WHERE v_rem LIKE 'p:%' AND u.id::text = substr(v_rem, 3)));
END;
$function$;

-- ------------------------------------------------------------------ access

-- Internal helpers: never called by the app.
REVOKE ALL ON FUNCTION customer_number_keys(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION customer_role_phone(text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION customer_merge_logins(text, text) FROM PUBLIC, anon, authenticated;

-- Staff screens (each checks the permission inside; customers are refused).
REVOKE ALL ON FUNCTION admin_set_customer_name(text, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION admin_customer_contact_roles(text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION admin_set_number_role(text, text, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION admin_order_whatsapp_phone(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION admin_customer_logins() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION admin_customer_wallets() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION admin_customer_orders_v3(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION admin_set_customer_name(text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION admin_customer_contact_roles(text) TO authenticated;
GRANT EXECUTE ON FUNCTION admin_set_number_role(text, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION admin_order_whatsapp_phone(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION admin_customer_logins() TO authenticated;
GRANT EXECUTE ON FUNCTION admin_customer_wallets() TO authenticated;
GRANT EXECUTE ON FUNCTION admin_customer_orders_v3(text) TO authenticated;

NOTIFY pgrst, 'reload schema';

COMMIT;

SELECT 'Fix 74.1 database update done' AS result;
