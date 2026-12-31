// Supabase Edge Function (Fix 174): sends the waiting notifications to
// customers' phones. Only the database calls it (push_kick(), migration-105)
// with a random secret from Vault, the moment a parcel step happens or when
// the 15-minute timer finds something waiting. It takes no text or address
// from the caller: everything comes from the database.
//
// The first time it runs it makes the shop's own pair of sending keys and
// keeps them in push_config (server only), so there is no key for Naeem to
// create, copy or paste.

import { createClient } from 'jsr:@supabase/supabase-js@2';
import { timingSafeEqual } from '../_shared/notifyAuth.ts';
import { makeVapidKeys, sendPush, type VapidKeys } from '../_shared/webPush.ts';

const CONTACT = 'https://naeems-all.vercel.app';
const BATCH = 100;
const MAX_BATCHES = 10;
const AT_ONCE = 20;

interface Job {
  id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  title: string;
  body: string;
  url: string;
  tag: string;
}

type Client = ReturnType<typeof createClient>;

function json(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

async function readKeys(client: Client): Promise<VapidKeys | null> {
  const { data, error } = await client.from('push_config').select('public_key, private_jwk').eq('id', 1).maybeSingle();
  if (error) throw new Error(error.message);
  const row = data as { public_key: string; private_jwk: JsonWebKey } | null;
  return row ? { publicKey: row.public_key, privateJwk: row.private_jwk } : null;
}

async function ensureKeys(client: Client): Promise<VapidKeys> {
  const known = await readKeys(client);
  if (known) return known;
  const made = await makeVapidKeys();
  // Two first runs at once: the first one wins, both then read the same keys.
  await client.from('push_config').insert({ id: 1, public_key: made.publicKey, private_jwk: made.privateJwk } as never);
  const saved = await readKeys(client);
  if (!saved) throw new Error('keys could not be saved');
  return saved;
}

Deno.serve(async (req: Request) => {
  const client = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  const given = req.headers.get('x-push-secret');
  if (req.method !== 'POST' || !given) return json({ error: 'unauthorized' }, 401);
  const { data: secret } = await client.rpc('push_send_secret');
  if (typeof secret !== 'string' || !timingSafeEqual(given, secret)) return json({ error: 'unauthorized' }, 401);

  try {
    const keys = await ensureKeys(client);
    const counts: Record<string, number> = { sent: 0, retry: 0, failed: 0, gone: 0 };
    for (let round = 0; round < MAX_BATCHES; round += 1) {
      const { data, error } = await client.rpc('push_claim', { p_limit: BATCH } as never);
      if (error) throw new Error(error.message);
      const jobs = (data ?? []) as unknown as Job[];
      if (jobs.length === 0) break;
      for (let i = 0; i < jobs.length; i += AT_ONCE) {
        await Promise.all(
          jobs.slice(i, i + AT_ONCE).map(async (job) => {
            const result = await sendPush(job, { title: job.title, body: job.body, url: job.url, tag: job.tag }, keys, CONTACT);
            counts[result] += 1;
            const { error: saveError } = await client.rpc('push_result', { p_id: job.id, p_result: result } as never);
            if (saveError) console.error('push-send: saving a result failed:', saveError.message);
          })
        );
      }
    }
    return json({ ok: true, ...counts });
  } catch (err) {
    console.error('push-send failed:', err instanceof Error ? err.message : err);
    return json({ ok: false }, 500);
  }
});
