-- =====================================================================
-- Fix 74.1 — UNDO of migration-071-fix741.sql.
--
-- Puts every changed function back exactly as it was before Fix 74.1 and
-- removes the new functions. Paste the whole file into the Supabase SQL
-- Editor and press Run once (one transaction).
--
-- Careful: if two logins were already merged, the orders that moved stay
-- with the kept login, but the link "this login is joined into that one"
-- is then no longer used (old Kaarbar orders of the joined login go back to
-- it). So customer_login_joins is only removed when it is empty.
-- Names Naeem changed stay saved; the Customers list shows a no-login
-- customer's latest order name again.
-- =====================================================================

BEGIN;

-- order_customer_keys as it was before Fix 74.1
CREATE OR REPLACE FUNCTION public.order_customer_keys()
 RETURNS TABLE(order_id uuid, customer_key text, profile_id uuid, due numeric)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  WITH prof AS (
    SELECT p.id, bd_phone_key(p.phone) AS pkey, p.created_at
    FROM profiles p WHERE p.role = 'customer'
  ),
  prof_by_key AS (
    SELECT DISTINCT ON (pkey) pkey, id FROM prof WHERE pkey IS NOT NULL ORDER BY pkey, created_at, id
  ),
  -- Batch 55: a customer's extra numbers.
  extra AS (
    SELECT cp.phone_key, cp.customer_key, pr.id AS pid
    FROM customer_phones cp LEFT JOIN prof pr ON 'p:' || pr.id = cp.customer_key
  ),
  paid AS (
    SELECT order_id, sum(CASE WHEN kind = 'refund' THEN -amount ELSE amount END) AS net
    FROM order_payments GROUP BY order_id
  )
  SELECT o.id,
         CASE
           WHEN own.id IS NOT NULL THEN 'p:' || own.id
           WHEN picked.id IS NOT NULL THEN 'p:' || picked.id
           WHEN ex.customer_key IS NOT NULL THEN ex.customer_key
           WHEN pk.id IS NOT NULL THEN 'p:' || pk.id
           WHEN bd_phone_key(o.customer_phone) IS NOT NULL THEN 'ph:' || bd_phone_key(o.customer_phone)
           ELSE 'n:' || lower(trim(o.customer_name))
         END,
         COALESCE(own.id, picked.id, CASE WHEN ex.customer_key IS NOT NULL THEN ex.pid ELSE pk.id END),
         CASE WHEN o.status IN ('cancelled', 'returned') THEN 0 ELSE GREATEST(o.total - COALESCE(pd.net, 0), 0) END
  FROM orders o
  LEFT JOIN prof own ON own.id = o.customer_id
  LEFT JOIN prof picked ON picked.id = o.admin_customer_id
  LEFT JOIN extra ex ON ex.phone_key = bd_phone_key(o.customer_phone)
  LEFT JOIN prof_by_key pk ON pk.pkey = bd_phone_key(o.customer_phone)
  LEFT JOIN paid pd ON pd.order_id = o.id;
$function$;

-- store_wallet_owner as it was before Fix 74.1
CREATE OR REPLACE FUNCTION public.store_wallet_owner(p_key text)
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT CASE WHEN p_key LIKE 'ph:%' THEN money_customer_key_for_phone(substr(p_key, 4)) ELSE p_key END;
$function$;

-- customer_name_for_key as it was before Fix 74.1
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
    (SELECT NULLIF(btrim(k.customer_name), '') FROM k
     WHERE p_key NOT LIKE 'ph:%' OR bd_phone_key(k.customer_phone) = substr(p_key, 4)
     ORDER BY k.created_at DESC LIMIT 1),
    (SELECT NULLIF(btrim(c.full_name), '') FROM customers c WHERE c.customer_key = p_key),
    (SELECT NULLIF(btrim(k.customer_name), '') FROM k ORDER BY k.created_at DESC LIMIT 1),
    customer_main_phone_key(p_key),
    p_key);
$function$;

-- admin_customers_v2 as it was before Fix 74.1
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
           CASE WHEN a.own_n > 0 THEN COALESCE(a.own_name, '') ELSE COALESCE(NULLIF(c.full_name, ''), a.last_name, '') END, '',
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

-- customer_merge_refusal as it was before Fix 74.1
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
  IF p_remove_key LIKE 'p:%' THEN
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

-- admin_merge_customers as it was before Fix 74.1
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

-- admin_merge_preview as it was before Fix 74.1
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
    'removed_phone', customer_main_phone_key(v_rem));
END;
$function$;

DROP FUNCTION IF EXISTS admin_set_customer_name(text, text);
DROP FUNCTION IF EXISTS admin_customer_contact_roles(text);
DROP FUNCTION IF EXISTS admin_set_number_role(text, text, text);
DROP FUNCTION IF EXISTS admin_order_whatsapp_phone(uuid);
DROP FUNCTION IF EXISTS admin_customer_logins();
DROP FUNCTION IF EXISTS admin_customer_wallets();
DROP FUNCTION IF EXISTS admin_customer_orders_v3(text);
DROP FUNCTION IF EXISTS customer_merge_logins(text, text);
DROP FUNCTION IF EXISTS customer_role_phone(text, text);
DROP FUNCTION IF EXISTS customer_number_keys(text);
DROP TABLE IF EXISTS customer_contact_roles;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM customer_login_joins) THEN
    DROP TABLE customer_login_joins;
  ELSE
    RAISE NOTICE 'customer_login_joins kept: % joined login(s).', (SELECT count(*) FROM customer_login_joins);
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';

COMMIT;

SELECT 'Fix 74.1 undone' AS result;
