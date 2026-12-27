-- Fix 157 (New order's customer search shows the name Naeem set), tested
-- on the database (run by e2e/fix-157.spec.ts through the Supabase command
-- line).
--
-- SAFE ON THE LIVE DATABASE: everything runs inside ONE transaction that
-- always ends with ROLLBACK. One login customer's profile name and one
-- no-login customer's saved name are changed to made-up names
-- ("Zzoni Testname", "Zzana Testlocked") only inside this transaction.
-- The old search is copied as e2e_f157_find_old only inside it too. The
-- spec puts the migration and its undo below (marked MIGRATION and UNDO;
-- without BEGIN / COMMIT / the last SELECT) and checks afterwards that
-- nothing stayed.
--
-- Result: the row (tag TEST_RESULT, results = JSON list of
-- { name, ok, detail }) of the SELECT before the ROLLBACK.
CREATE TEMP TABLE t_res (n serial, name text, ok boolean, detail text) ON COMMIT DROP;
CREATE TEMP TABLE t_pick (tag text PRIMARY KEY, customer_key text, old_name text) ON COMMIT DROP;

CREATE FUNCTION pg_temp.ck(p_name text, p_ok boolean, p_detail text DEFAULT '') RETURNS void
  LANGUAGE sql AS $$ INSERT INTO t_res (name, ok, detail) VALUES (p_name, COALESCE(p_ok, false), COALESCE(p_detail, '')) $$;

DO $setup$
DECLARE
  v_admin uuid;
BEGIN
  SELECT id INTO v_admin FROM auth.users WHERE lower(email) = lower('{{ADMIN_EMAIL}}');
  IF v_admin IS NULL THEN
    RAISE EXCEPTION 'TEST_SETUP:the test admin account was not found';
  END IF;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated', 'aal', 'aal2')::text, true);
END
$setup$;

-- The old search, under another name, to compare against.
{{OLD_AS_E2E}}

-- The migration, twice (it must be safe to run twice).
{{MIGRATION}}
{{MIGRATION}}

-- Search words: the first 3 letters of customer names on orders.
CREATE TEMP TABLE t_terms ON COMMIT DROP AS
SELECT DISTINCT lower(left(btrim(customer_name), 3)) AS term
FROM orders WHERE length(btrim(customer_name)) >= 3 AND btrim(customer_name) ~ '^[A-Za-z]{3}'
LIMIT 40;

-- 1. Every name the search shows is the customer page's name.
DO $t1$
DECLARE
  v_rows int;
  v_bad  int;
  v_p    int;
  v_n    int;
  v_ex   text;
BEGIN
  SELECT count(*), count(*) FILTER (WHERE f.full_name IS DISTINCT FROM customer_name_for_key(f.customer_key)),
         count(*) FILTER (WHERE f.customer_key LIKE 'p:%'), count(*) FILTER (WHERE f.customer_key NOT LIKE 'p:%'),
         min(t.term || ': ' || f.customer_key) FILTER (WHERE f.full_name IS DISTINCT FROM customer_name_for_key(f.customer_key))
  INTO v_rows, v_bad, v_p, v_n, v_ex
  FROM t_terms t CROSS JOIN LATERAL admin_find_customers_v2(t.term) f;
  PERFORM pg_temp.ck('01 Search name = customer page name (logins and no-login)',
    v_rows >= 5 AND v_bad = 0 AND v_p > 0 AND v_n > 0,
    format('%s rows (%s logins, %s no-login), %s different, e.g. %s', v_rows, v_p, v_n, v_bad, v_ex));
END
$t1$;

-- 4. Nobody renamed: the row is exactly what the old search gave.
--    Renamed = a login whose profile name differs from the last order's
--    name, or a no-login customer with a locked name.
DO $t4$
DECLARE
  v_same int;
  v_diff int;
  v_missing int;
  v_spaces int;
BEGIN
  CREATE TEMP TABLE t_unrenamed ON COMMIT DROP AS
  SELECT k.customer_key FROM (SELECT customer_key FROM order_customer_keys() UNION SELECT 'p:' || id FROM profiles WHERE role = 'customer') k
  WHERE CASE WHEN k.customer_key LIKE 'p:%' THEN
      COALESCE((SELECT NULLIF(btrim(p.full_name), '') FROM profiles p WHERE 'p:' || p.id = k.customer_key), '') IN
        ('', COALESCE((SELECT o.customer_name FROM order_customer_keys() x JOIN orders o ON o.id = x.order_id
                       WHERE x.customer_key = k.customer_key ORDER BY o.created_at DESC LIMIT 1),
                      (SELECT btrim(p.full_name) FROM profiles p WHERE 'p:' || p.id = k.customer_key), ''))
    ELSE NOT EXISTS (SELECT 1 FROM customers c WHERE c.customer_key = k.customer_key AND c.name_locked) END;

  CREATE TEMP TABLE t_new ON COMMIT DROP AS SELECT t.term, f.* FROM t_terms t CROSS JOIN LATERAL admin_find_customers(t.term) f;
  CREATE TEMP TABLE t_old ON COMMIT DROP AS SELECT t.term, f.* FROM t_terms t CROSS JOIN LATERAL e2e_f157_find_old(t.term) f;

  -- The name may lose spaces at its start / end (the customer page trims
  -- them too); everything else must be identical.
  SELECT count(*) FILTER (WHERE row(n.*) IS NOT DISTINCT FROM row(o.*)),
         count(*) FILTER (WHERE (btrim(n.full_name), n.customer_key, n.profile_id, n.phone, n.alt_phone, n.division, n.district, n.thana, n.address_line, n.order_count, n.total_due)
                     IS DISTINCT FROM (btrim(o.full_name), o.customer_key, o.profile_id, o.phone, o.alt_phone, o.division, o.district, o.thana, o.address_line, o.order_count, o.total_due)),
         count(*) FILTER (WHERE n.full_name <> o.full_name AND btrim(n.full_name) = btrim(o.full_name))
  INTO v_same, v_diff, v_spaces
  FROM t_new n JOIN t_old o ON o.term = n.term AND o.customer_key = n.customer_key
  WHERE n.customer_key IN (SELECT customer_key FROM t_unrenamed);
  -- Found before (with room in both lists) means found now.
  SELECT count(*) INTO v_missing FROM t_old o
  WHERE o.customer_key IN (SELECT customer_key FROM t_unrenamed)
    AND (SELECT count(*) FROM t_old x WHERE x.term = o.term) < 8 AND (SELECT count(*) FROM t_new x WHERE x.term = o.term) < 8
    AND NOT EXISTS (SELECT 1 FROM t_new n WHERE n.term = o.term AND n.customer_key = o.customer_key);
  PERFORM pg_temp.ck('04 Nobody renamed: same rows as the old search', v_same >= 5 AND v_diff = 0 AND v_missing = 0,
    format('%s identical, %s only without extra spaces in the name, %s different, %s missing', v_same, v_spaces, v_diff, v_missing));
END
$t4$;

-- 5. A phone search finds the same people as before.
DO $t5$
DECLARE
  v_checked int := 0;
  v_bad int := 0;
  v_ph text;
BEGIN
  FOR v_ph IN
    SELECT DISTINCT right(regexp_replace(customer_phone, '[^0-9]', '', 'g'), 8) FROM orders
    WHERE length(regexp_replace(customer_phone, '[^0-9]', '', 'g')) >= 10 LIMIT 15
  LOOP
    v_checked := v_checked + 1;
    IF (SELECT array_agg(customer_key ORDER BY customer_key) FROM admin_find_customers(v_ph))
       IS DISTINCT FROM (SELECT array_agg(customer_key ORDER BY customer_key) FROM e2e_f157_find_old(v_ph)) THEN
      v_bad := v_bad + 1;
    END IF;
    IF (SELECT array_agg(customer_key ORDER BY customer_key) FROM admin_find_customers('+880 ' || v_ph))
       IS DISTINCT FROM (SELECT array_agg(customer_key ORDER BY customer_key) FROM e2e_f157_find_old('+880 ' || v_ph)) THEN
      v_bad := v_bad + 1;
    END IF;
  END LOOP;
  PERFORM pg_temp.ck('05 Phone search: same people as before', v_checked >= 5 AND v_bad = 0,
    format('%s numbers, %s different', v_checked, v_bad));
END
$t5$;

-- 2. A login customer renamed on the profile.
DO $t2$
DECLARE
  v_key text;
  v_old text;
  v_rows int;
  v_name text;
BEGIN
  SELECT c.k, c.n INTO v_key, v_old FROM (
    SELECT DISTINCT ON (x.customer_key) x.customer_key AS k, btrim(o.customer_name) AS n
    FROM order_customer_keys() x JOIN orders o ON o.id = x.order_id
    WHERE x.customer_key LIKE 'p:%'
    ORDER BY x.customer_key, o.created_at DESC
  ) c
  JOIN profiles p ON 'p:' || p.id = c.k AND p.role = 'customer'
  WHERE length(c.n) >= 4 AND c.n !~* 'zz|test' AND COALESCE(NULLIF(btrim(p.full_name), ''), c.n) = c.n
    AND EXISTS (SELECT 1 FROM admin_find_customers_v2(c.n) f WHERE f.customer_key = c.k)
  ORDER BY c.k LIMIT 1;
  IF v_key IS NULL THEN
    PERFORM pg_temp.ck('02 Login customer renamed', false, 'no login customer with orders to test with');
    RETURN;
  END IF;
  INSERT INTO t_pick VALUES ('login', v_key, v_old);
  UPDATE profiles SET full_name = 'Zzoni Testname' WHERE 'p:' || id = v_key;

  SELECT count(*), min(full_name) INTO v_rows, v_name FROM admin_find_customers_v2('zzoni') WHERE customer_key = v_key;
  PERFORM pg_temp.ck('02a Login renamed: found by the new name',
    v_rows = 1 AND v_name = 'Zzoni Testname' AND (SELECT count(*) FROM admin_find_customers_v2('zzoni')) = 1,
    format('%s rows, name %s', v_rows, v_name));
  PERFORM pg_temp.ck('02b Login renamed: not found by the old order name',
    NOT EXISTS (SELECT 1 FROM admin_find_customers_v2(v_old) WHERE customer_key = v_key)
    AND EXISTS (SELECT 1 FROM e2e_f157_find_old(v_old) WHERE customer_key = v_key)
    AND customer_name_for_key(v_key) = 'Zzoni Testname',
    'the old search still found them by the old name; the new one does not');
END
$t2$;

-- 3. A no-login customer whose name Naeem set (customers.name_locked).
DO $t3$
DECLARE
  v_key text;
  v_old text;
  v_rows int;
  v_name text;
BEGIN
  SELECT c.k, c.n INTO v_key, v_old FROM (
    SELECT DISTINCT ON (x.customer_key) x.customer_key AS k, o.customer_name AS n
    FROM order_customer_keys() x JOIN orders o ON o.id = x.order_id
    WHERE x.customer_key NOT LIKE 'p:%'
    ORDER BY x.customer_key, o.created_at DESC
  ) c
  WHERE length(btrim(c.n)) >= 4 AND c.n = btrim(c.n) AND c.n !~* 'zz|test'
    AND NOT EXISTS (SELECT 1 FROM customers cu WHERE cu.customer_key = c.k AND (cu.name_locked OR cu.hidden))
    AND EXISTS (SELECT 1 FROM admin_find_customers_v2(c.n) f WHERE f.customer_key = c.k)
  ORDER BY c.k LIMIT 1;
  IF v_key IS NULL THEN
    PERFORM pg_temp.ck('03 No-login customer renamed', false, 'no no-login customer with orders to test with');
    RETURN;
  END IF;
  INSERT INTO t_pick VALUES ('nologin', v_key, v_old);
  INSERT INTO customers (customer_key, full_name, name_locked) VALUES (v_key, 'Zzana Testlocked', true)
  ON CONFLICT (customer_key) DO UPDATE SET full_name = EXCLUDED.full_name, name_locked = true;

  SELECT count(*), min(full_name) INTO v_rows, v_name FROM admin_find_customers_v2('zzana') WHERE customer_key = v_key;
  PERFORM pg_temp.ck('03a No-login renamed: found by the new name',
    v_rows = 1 AND v_name = 'Zzana Testlocked' AND (SELECT count(*) FROM admin_find_customers_v2('zzana')) = 1,
    format('%s rows, name %s', v_rows, v_name));
  PERFORM pg_temp.ck('03b No-login renamed: not found by the old order name',
    NOT EXISTS (SELECT 1 FROM admin_find_customers_v2(v_old) WHERE customer_key = v_key)
    AND EXISTS (SELECT 1 FROM e2e_f157_find_old(v_old) WHERE customer_key = v_key)
    AND customer_name_for_key(v_key) = 'Zzana Testlocked',
    'the old search still found them by the old name; the new one does not');
END
$t3$;

-- 6. The undo puts the old search back.
{{UNDO}}

DO $t6$
DECLARE
  v_diff int;
  v_key text := (SELECT customer_key FROM t_pick WHERE tag = 'login');
BEGIN
  SELECT count(*) INTO v_diff FROM (
    (SELECT t.term, f.* FROM t_terms t CROSS JOIN LATERAL admin_find_customers(t.term) f
     EXCEPT ALL SELECT t.term, f.* FROM t_terms t CROSS JOIN LATERAL e2e_f157_find_old(t.term) f)
    UNION ALL
    (SELECT t.term, f.* FROM t_terms t CROSS JOIN LATERAL e2e_f157_find_old(t.term) f
     EXCEPT ALL SELECT t.term, f.* FROM t_terms t CROSS JOIN LATERAL admin_find_customers(t.term) f)
  ) d;
  PERFORM pg_temp.ck('06 Undo: the search is the old one again',
    v_diff = 0 AND (v_key IS NULL OR NOT EXISTS (SELECT 1 FROM admin_find_customers_v2('zzoni') WHERE customer_key = v_key)),
    format('%s rows differ from the old search', v_diff));
END
$t6$;

-- Who was renamed inside this transaction (the spec checks afterwards that
-- their live names are untouched).
SELECT pg_temp.ck('07 Picked for the rename tests', true, (SELECT json_object_agg(tag, customer_key) FROM t_pick)::text);

SELECT 'TEST_RESULT' AS tag, json_agg(json_build_object('name', name, 'ok', ok, 'detail', detail) ORDER BY n)::text AS results FROM t_res;
ROLLBACK;
