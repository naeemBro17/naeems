-- ============================================================
-- Fix 181: Naeem's own notifications, and the daily sunscreen reminder.
--
-- 1. A message he writes himself: now, or at a day and time. It goes only
--    to phones that said yes to offers, and counts in "2 offers a week".
-- 2. A sunscreen reminder customers turn on themselves (Account). Once a
--    day, one line after the other, then from the start again. It does not
--    count as an offer, because the person asked for it.
-- 3. The same 15-minute timer sends both.
--
-- Nothing that runs today is changed except the 2-a-week count (his own
-- messages count too) and the timer's line. Safe to run twice.
-- Undo: migration-110-fix181-own-messages-undo.sql
-- ============================================================
BEGIN;

ALTER TABLE push_devices ADD COLUMN IF NOT EXISTS sunscreen boolean NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS push_devices_sunscreen_idx ON push_devices (id) WHERE sunscreen;

CREATE TABLE IF NOT EXISTS push_daily (
  id         integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  is_on      boolean NOT NULL DEFAULT true,
  -- Minutes after midnight in Bangladesh: 540 = 9:00 am.
  at_minute  integer NOT NULL DEFAULT 540 CHECK (at_minute BETWEEN 360 AND 1260 AND at_minute % 15 = 0),
  last_sort  integer NOT NULL DEFAULT 0,
  last_day   date
);
INSERT INTO push_daily (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS push_daily_lines (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sort        integer NOT NULL UNIQUE,
  title       text NOT NULL CHECK (length(title) BETWEEN 1 AND 50),
  body        text NOT NULL CHECK (length(body) BETWEEN 1 AND 110),
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS push_messages (
  id          uuid PRIMARY KEY,
  title       text NOT NULL CHECK (length(title) BETWEEN 1 AND 50),
  body        text NOT NULL CHECK (length(body) BETWEEN 1 AND 110),
  target      jsonb NOT NULL DEFAULT '{}'::jsonb,
  url         text NOT NULL CHECK (url ~ '^/([^/\\]|$)' AND length(url) <= 300),
  send_at     timestamptz NOT NULL,
  state       text NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting', 'sent', 'missed')),
  reached     integer NOT NULL DEFAULT 0,
  created_by  uuid DEFAULT auth.uid(),
  created_at  timestamptz NOT NULL DEFAULT now(),
  sent_at     timestamptz
);

DO $lock$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['push_daily', 'push_daily_lines', 'push_messages'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated', t);
  END LOOP;
END
$lock$;

-- The first lines. Only when the list is empty, so a second run never
-- brings back a line he deleted.
INSERT INTO push_daily_lines (sort, title, body)
SELECT v.sort, v.title, v.body FROM (VALUES
  (1, 'You have a guest at home.', 'It is UVA. It came in through the window glass. Sunscreen on!'),
  (2, 'One side of your face may be older.', 'The side near the window. UVA comes through glass. Sunscreen on both.'),
  (3, 'Your skin can sense light. Really.', 'The sensor is called Opsin 3. Blue light from the sun can wake up pigment.'),
  (4, 'No sunburn. So you are safe?', 'Sadly, no. UVA doesn''t burn. It works quietly, at home too.'),
  (5, 'It doesn''t stop at sunset.', 'Skin cells can keep getting DNA damage for hours after UV.'),
  (6, 'Your window is hiding something.', 'It stops UVB. It lets UVA in.'),
  (7, 'Your SPF 50 is not telling you everything.', 'SPF is about UVB. For UVA, look for PA or broad spectrum.'),
  (8, 'Who joined your video call?', 'You, your friends, and UVA from the window.'),
  (9, 'Your collagen has one request.', 'Two fingers of sunscreen. That''s all.'),
  (10, '95% of it, you never feel.', 'That is UVA, most of the sun''s UV. It ages skin without burning it.'),
  (11, 'Your favourite seat has a problem.', 'It is near the window. UVA likes it too.'),
  (12, 'You are probably doing this wrong.', 'Most people use too little. Two full fingers for face and neck.'),
  (13, 'Rain today. Skip sunscreen?', 'Nice try. Daylight still brings UVA.'),
  (14, 'The sun has two faces.', 'UVB burns you today. UVA ages you slowly. One sunscreen for both.'),
  (15, 'Your morning tea has company.', 'UVA, from the window. Tea for you, sunscreen for your face.'),
  (16, 'A message from you, at 45.', '"Thank you for the sunscreen today."'),
  (17, 'Why do dark spots come back?', 'Very often, the sun. Cream at night, sunscreen in the day.'),
  (18, 'Just 5 minutes on the balcony?', 'Skin counts them all. They add up.'),
  (19, 'What did 4.5 years of sunscreen do?', '24% less skin ageing, in a real study.'),
  (20, 'Your serum is upset with you.', 'It works all night. Then the sun undoes it.'),
  (21, 'A country where sunscreen is medicine.', 'Australia. It is regulated like one there.'),
  (22, 'Curtains open? Read this.', 'Good light for the room. UVA for your face. Sunscreen first.'),
  (23, 'The clouds are lying to you.', 'Up to 80% of UV can pass through them.'),
  (24, 'Melasma has a best friend.', 'Sunlight. A tinted sunscreen helps keep them apart.'),
  (25, 'Holiday today. But not for everyone.', 'UVA is still working at your window.'),
  (26, 'Three places everyone forgets.', 'Ears, neck, hands. Check yours.'),
  (27, 'Car window up. Safe now?', 'Not from UVA. Side glass can let it in.'),
  (28, 'It is happening, and you can''t feel it.', 'UVA breaks down collagen quietly. You see it years later.'),
  (29, 'The kitchen has more than heat.', 'Window light brings UVA too. Two fingers of sunscreen.'),
  (30, 'Wrinkles start earlier than you think.', 'Sun damage adds up from your 20s. Today is a good day to slow it.'),
  (31, 'Your sunscreen may be missing one thing.', 'Tint. It helps with visible light, which can darken spots too.'),
  (32, 'Don''t go out yet.', 'Sunscreen first, then wait 15 minutes. Now you can go.'),
  (33, 'Working from home? One question.', 'Where is your window? UVA knows. Sunscreen on.'),
  (34, 'A tan is a message.', 'Your skin is saying: help.'),
  (35, '4 hours in water. For what?', 'A sunscreen test in Australia. Good news for our sweaty days.'),
  (36, 'It leaves you after 2 hours.', 'Your sunscreen, when you are outside. Put it on again.'),
  (37, 'Winter sun feels kind. Is it?', 'Not really. UVA stays all year.'),
  (38, 'Which one costs less?', 'Sunscreen today, or treating dark spots later?'),
  (39, 'Fog is not SPF 50.', 'We checked. Put yours on.'),
  (40, 'We have a small complaint.', 'Yesterday''s sunscreen doesn''t work today. Again, please!')
) AS v(sort, title, body)
WHERE NOT EXISTS (SELECT 1 FROM push_daily_lines);

-- His own messages count in "two in seven days for one phone" too.
CREATE OR REPLACE FUNCTION push_offer_room(p_device uuid)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT count(*) < 2 FROM push_sends s
  WHERE s.device_id = p_device AND s.kind IN ('cart', 'campaign', 'away', 'own')
    AND s.state <> 'expired' AND s.created_at > now() - interval '7 days';
$$;

-- Puts one of his messages on its way to every phone that may get it.
CREATE OR REPLACE FUNCTION push_message_go(p_id uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  m push_messages%ROWTYPE;
  r record;
  v_count integer := 0;
BEGIN
  SELECT * INTO m FROM push_messages WHERE id = p_id AND state = 'waiting' FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 0;
  END IF;
  FOR r IN SELECT d.id FROM push_devices d WHERE d.offers LOOP
    IF push_offer_room(r.id) AND push_to_device(r.id, 'own', m.title, m.body, m.url, 'own:' || m.id || ':' || r.id) THEN
      v_count := v_count + 1;
    END IF;
  END LOOP;
  UPDATE push_messages SET state = 'sent', sent_at = now(), reached = v_count WHERE id = m.id;
  RETURN v_count;
END;
$$;

-- The timer's first half: messages whose time has come, and the day's
-- sunscreen line. A problem here never stops the parcel news after it.
CREATE OR REPLACE FUNCTION push_own_tick(p_now timestamptz DEFAULT now())
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  r        record;
  v_daily  push_daily%ROWTYPE;
  v_line   push_daily_lines%ROWTYPE;
  v_local  timestamp := p_now AT TIME ZONE 'Asia/Dhaka';
  v_minute integer := extract(hour FROM v_local)::integer * 60 + extract(minute FROM v_local)::integer;
  v_notice uuid;
BEGIN
  -- Twelve hours late (the timer was stopped): better not at all.
  UPDATE push_messages SET state = 'missed' WHERE state = 'waiting' AND send_at < p_now - interval '12 hours';
  FOR r IN SELECT m.id FROM push_messages m WHERE m.state = 'waiting' AND m.send_at <= p_now ORDER BY m.send_at LOOP
    PERFORM push_message_go(r.id);
  END LOOP;

  SELECT * INTO v_daily FROM push_daily WHERE id = 1 FOR UPDATE;
  IF v_daily.is_on AND v_minute >= v_daily.at_minute AND v_minute < v_daily.at_minute + 120
     AND v_daily.last_day IS DISTINCT FROM v_local::date
     AND EXISTS (SELECT 1 FROM push_devices WHERE sunscreen) THEN
    SELECT * INTO v_line FROM push_daily_lines ORDER BY (sort > v_daily.last_sort) DESC, sort LIMIT 1;
    IF FOUND THEN
      -- One notice for everyone, without a phone on it, so the list behind
      -- the bell stays for parcels and offers.
      INSERT INTO push_notices (kind, title, body, url, dedupe_key)
      VALUES ('sunscreen', v_line.title, v_line.body, push_daily_url(), 'sunscreen:' || v_local::date)
      ON CONFLICT (dedupe_key) DO NOTHING
      RETURNING id INTO v_notice;
      IF v_notice IS NOT NULL THEN
        INSERT INTO push_sends (notice_id, device_id, kind, url)
        SELECT v_notice, d.id, 'sunscreen', push_daily_url() FROM push_devices d WHERE d.sunscreen;
      END IF;
      UPDATE push_daily SET last_day = v_local::date, last_sort = v_line.sort WHERE id = 1;
    END IF;
  END IF;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'push_own_tick failed: %', SQLERRM;
END;
$$;

-- A tap on the reminder opens the sunscreen shelf (or the shop, if there is
-- no such category).
CREATE OR REPLACE FUNCTION push_daily_url()
RETURNS text
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE((SELECT '/shop?cat=' || slug FROM categories
                   WHERE slug ~ '^[a-z0-9-]+$' AND slug LIKE '%sunscreen%' ORDER BY length(slug) LIMIT 1), '/shop');
$$;

-- ------------------------------------------------------------------
-- What the website may call
-- ------------------------------------------------------------------
-- p_on true / false changes it, NULL only looks. "live": the reminder runs
-- at all; "minute": when.
CREATE OR REPLACE FUNCTION push_sunscreen(p_key text DEFAULT NULL, p_on boolean DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_on boolean;
BEGIN
  IF p_on IS NOT NULL THEN
    UPDATE push_devices SET sunscreen = p_on WHERE key_hash = push_hash(p_key) RETURNING sunscreen INTO v_on;
  ELSE
    SELECT sunscreen INTO v_on FROM push_devices WHERE key_hash = push_hash(p_key);
  END IF;
  RETURN (SELECT jsonb_build_object('live', d.is_on AND EXISTS (SELECT 1 FROM push_daily_lines), 'minute', d.at_minute,
                                    'on', COALESCE(v_on, false))
          FROM push_daily d WHERE d.id = 1);
END;
$$;

-- ------------------------------------------------------------------
-- The admin page (Super Admin only)
-- ------------------------------------------------------------------
CREATE OR REPLACE FUNCTION admin_push_own()
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'Not authorized.';
  END IF;
  RETURN jsonb_build_object(
    'can_get', (SELECT count(*) FROM push_devices d WHERE d.offers AND push_offer_room(d.id)),
    'daily', (SELECT jsonb_build_object('on', is_on, 'minute', at_minute, 'last_sort', last_sort,
                'sent_today', last_day = (now() AT TIME ZONE 'Asia/Dhaka')::date,
                'people', (SELECT count(*) FROM push_devices WHERE sunscreen)) FROM push_daily WHERE id = 1),
    'lines', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', id, 'sort', sort, 'title', title, 'body', body) ORDER BY sort), '[]'::jsonb)
              FROM push_daily_lines),
    'messages', (SELECT COALESCE(jsonb_agg(x.j ORDER BY x.first, x.send_at DESC), '[]'::jsonb) FROM (
        SELECT (m.state <> 'waiting')::integer AS first, m.send_at,
               jsonb_build_object('id', m.id, 'title', m.title, 'body', m.body, 'target', m.target, 'url', m.url,
                 'send_at', m.send_at, 'state', m.state, 'sent_at', m.sent_at, 'reached', m.reached,
                 'tapped', (SELECT count(*) FROM push_sends s JOIN push_notices n ON n.id = s.notice_id
                            WHERE s.kind = 'own' AND s.tapped_at IS NOT NULL AND n.dedupe_key LIKE 'own:' || m.id || ':%')) AS j
        FROM push_messages m ORDER BY (m.state <> 'waiting')::integer, m.send_at DESC LIMIT 30) x));
END;
$$;

-- p_send_at NULL = now. The same p_id twice (a double tap) sends once.
CREATE OR REPLACE FUNCTION admin_push_message_save(
  p_id uuid, p_title text, p_body text, p_target jsonb, p_url text, p_send_at timestamptz DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_title text := trim(COALESCE(p_title, ''));
  v_body  text := trim(COALESCE(p_body, ''));
  v_at    timestamptz := COALESCE(p_send_at, now());
  v_row   push_messages%ROWTYPE;
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'Not authorized.';
  END IF;
  IF length(v_title) NOT BETWEEN 1 AND 50 OR length(v_body) NOT BETWEEN 1 AND 110 THEN
    RAISE EXCEPTION 'Write a title and a message first.';
  END IF;
  IF p_id IS NULL OR COALESCE(p_url, '') !~ '^/([^/\\]|$)' THEN
    RAISE EXCEPTION 'Choose what it opens first.';
  END IF;
  IF p_send_at IS NOT NULL AND p_send_at < now() - interval '1 minute' THEN
    RAISE EXCEPTION 'That time is already over.';
  END IF;
  IF p_send_at > now() + interval '1 year' THEN
    RAISE EXCEPTION 'That is too far away.';
  END IF;

  INSERT INTO push_messages (id, title, body, target, url, send_at)
  VALUES (p_id, v_title, v_body, COALESCE(p_target, '{}'::jsonb), p_url, v_at)
  ON CONFLICT (id) DO UPDATE SET title = EXCLUDED.title, body = EXCLUDED.body, target = EXCLUDED.target,
                                 url = EXCLUDED.url, send_at = EXCLUDED.send_at
    WHERE push_messages.state = 'waiting';
  IF p_send_at IS NULL THEN
    PERFORM push_message_go(p_id);
    PERFORM push_kick();
  END IF;
  SELECT * INTO v_row FROM push_messages WHERE id = p_id;
  IF p_send_at IS NOT NULL AND v_row.state <> 'waiting' THEN
    RAISE EXCEPTION 'This message has already gone out.';
  END IF;
  RETURN jsonb_build_object('state', v_row.state, 'reached', v_row.reached);
END;
$$;

CREATE OR REPLACE FUNCTION admin_push_message_delete(p_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'Not authorized.';
  END IF;
  DELETE FROM push_messages WHERE id = p_id AND state <> 'sent';
  RETURN FOUND;
END;
$$;

-- "Try on my phone": only the phone that holds this key.
CREATE OR REPLACE FUNCTION admin_push_try(p_key text, p_title text, p_body text, p_url text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_device uuid;
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'Not authorized.';
  END IF;
  SELECT id INTO v_device FROM push_devices WHERE key_hash = push_hash(p_key);
  IF v_device IS NULL OR length(trim(COALESCE(p_title, ''))) NOT BETWEEN 1 AND 50
     OR length(trim(COALESCE(p_body, ''))) NOT BETWEEN 1 AND 110 OR COALESCE(p_url, '') !~ '^/([^/\\]|$)' THEN
    RETURN false;
  END IF;
  PERFORM push_to_device(v_device, 'test', trim(p_title), trim(p_body), p_url, 'test:' || gen_random_uuid());
  PERFORM push_kick();
  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION admin_push_daily_set(p_on boolean, p_minute integer)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'Not authorized.';
  END IF;
  IF p_minute IS NOT NULL AND (p_minute NOT BETWEEN 360 AND 1260 OR p_minute % 15 <> 0) THEN
    RAISE EXCEPTION 'Choose a time between 6:00 am and 9:00 pm.';
  END IF;
  UPDATE push_daily SET is_on = COALESCE(p_on, is_on), at_minute = COALESCE(p_minute, at_minute) WHERE id = 1;
  RETURN FOUND;
END;
$$;

-- p_id NULL adds a line at the end; empty words with an id delete it.
CREATE OR REPLACE FUNCTION admin_push_line(p_id uuid, p_title text, p_body text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_title text := trim(COALESCE(p_title, ''));
  v_body  text := trim(COALESCE(p_body, ''));
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'Not authorized.';
  END IF;
  IF p_id IS NOT NULL AND v_title = '' AND v_body = '' THEN
    DELETE FROM push_daily_lines WHERE id = p_id;
    RETURN FOUND;
  END IF;
  IF length(v_title) NOT BETWEEN 1 AND 50 OR length(v_body) NOT BETWEEN 1 AND 110 THEN
    RAISE EXCEPTION 'Write both lines first.';
  END IF;
  IF p_id IS NULL THEN
    LOCK TABLE push_daily_lines IN SHARE ROW EXCLUSIVE MODE;
    IF (SELECT count(*) FROM push_daily_lines) >= 400 THEN
      RAISE EXCEPTION 'That is more than a year of lines.';
    END IF;
    INSERT INTO push_daily_lines (sort, title, body)
    VALUES ((SELECT COALESCE(max(sort), 0) + 1 FROM push_daily_lines), v_title, v_body);
  ELSE
    UPDATE push_daily_lines SET title = v_title, body = v_body WHERE id = p_id;
  END IF;
  RETURN FOUND;
END;
$$;

-- ------------------------------------------------------------------
-- Who may call what
-- ------------------------------------------------------------------
DO $grants$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['push_offer_room(uuid)', 'push_message_go(uuid)', 'push_own_tick(timestamptz)', 'push_daily_url()'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon, authenticated', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY['admin_push_own()', 'admin_push_message_save(uuid, text, text, jsonb, text, timestamptz)',
                           'admin_push_message_delete(uuid)', 'admin_push_try(text, text, text, text)',
                           'admin_push_daily_set(boolean, integer)', 'admin_push_line(uuid, text, text)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO authenticated', f);
  END LOOP;
END
$grants$;
REVOKE ALL ON FUNCTION push_sunscreen(text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION push_sunscreen(text, boolean) TO anon, authenticated;

COMMIT;

-- The same timer, every 15 minutes: first his messages and the reminder,
-- then everything it did before.
SELECT cron.schedule('push-tick', '*/15 * * * *', 'SELECT public.push_own_tick(); SELECT public.push_tick()');

NOTIFY pgrst, 'reload schema';

SELECT 'Fix 181 is ready. Sunscreen lines: ' || (SELECT count(*) FROM push_daily_lines)
       || ', every day at ' || to_char(time '00:00' + (SELECT at_minute FROM push_daily WHERE id = 1) * interval '1 minute', 'FMHH12:MI am') AS result;
