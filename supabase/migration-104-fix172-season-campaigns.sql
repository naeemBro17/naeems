-- Fix 172: two new campaign styles, 'ramadan' and 'summer'.
-- Paste all of this in the Supabase SQL Editor and Run.
--
-- 1. The campaigns table accepts the two styles.
-- 2. admin_save_campaign() accepts them. The function is changed in place:
--    only its list of styles grows, everything else in it stays as it is.
--
-- Safe to run more than once. All or nothing. No campaign, price or order
-- changes. Undo: migration-104-fix172-season-campaigns-undo.sql.

BEGIN;

ALTER TABLE public.campaigns DROP CONSTRAINT IF EXISTS campaigns_style_check;
ALTER TABLE public.campaigns ADD CONSTRAINT campaigns_style_check
  CHECK (style IN ('plain', 'glitter', 'winter', 'ramadan', 'summer'));

DO $patch$
DECLARE
  v_def text := pg_get_functiondef('public.admin_save_campaign(jsonb)'::regprocedure);
  v_old text := '(''plain'', ''glitter'', ''winter'')';
  v_new text := '(''plain'', ''glitter'', ''winter'', ''ramadan'', ''summer'')';
BEGIN
  IF position(v_new IN v_def) > 0 THEN
    RETURN;
  END IF;
  IF position(v_old IN v_def) = 0 THEN
    RAISE EXCEPTION 'admin_save_campaign() is not the version this expects. Nothing was changed.';
  END IF;
  v_def := replace(v_def, v_old, v_new);
  v_def := replace(v_def, 'Choose Plain or Glitter.', 'Choose a style.');
  EXECUTE v_def;
END;
$patch$;

COMMIT;

SELECT 'Fix 172: Ramadan and Summer campaigns ready' AS result;
