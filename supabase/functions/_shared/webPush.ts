// Fix 174: sending one notification to one phone, with nothing but the
// browser standard crypto (no library): the text is locked for that phone
// alone (RFC 8291, aes128gcm) and the request is signed with the shop's own
// key (VAPID, RFC 8292). Pure code, so the website's unit tests check it
// against the RFC's own worked example (src/lib/fix174.push.test.ts).

type Bytes = Uint8Array<ArrayBuffer>;

export interface VapidKeys {
  /** The 65-byte public key, base64url. Browsers subscribe with it. */
  publicKey: string;
  privateJwk: JsonWebKey;
}

export interface PushTarget {
  endpoint: string;
  /** The phone's public key, base64url. */
  p256dh: string;
  /** The phone's secret, base64url. */
  auth: string;
}

export type PushResult = 'sent' | 'retry' | 'failed' | 'gone';

const EC = { name: 'ECDH', namedCurve: 'P-256' } as const;
const RECORD_SIZE = 4096;

export function toBase64Url(bytes: Uint8Array): string {
  let text = '';
  for (const b of bytes) text += String.fromCharCode(b);
  return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromBase64Url(text: string): Bytes {
  const raw = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) out[i] = raw.charCodeAt(i);
  return out;
}

const utf8 = (text: string): Bytes => {
  const encoded = new TextEncoder().encode(text);
  const out = new Uint8Array(encoded.length);
  out.set(encoded);
  return out;
};

function join(...parts: Uint8Array[]): Bytes {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** HKDF-SHA-256 (extract with `salt`, expand with `info`). */
async function hkdf(secret: Bytes, salt: Bytes, info: Bytes, length: number): Promise<Bytes> {
  const key = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, length * 8));
}

export async function makeVapidKeys(): Promise<VapidKeys> {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const raw = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  return { publicKey: toBase64Url(raw), privateJwk: await crypto.subtle.exportKey('jwk', pair.privateKey) };
}

export interface FixedForTest {
  salt: Bytes;
  sender: CryptoKeyPair;
}

/** The locked message body for one phone. `fixed` is only for the test. */
export async function encryptForPhone(text: string, target: Pick<PushTarget, 'p256dh' | 'auth'>, fixed?: FixedForTest): Promise<Bytes> {
  const phoneKey = fromBase64Url(target.p256dh);
  const salt = fixed?.salt ?? crypto.getRandomValues(new Uint8Array(16));
  const sender = fixed?.sender ?? (await crypto.subtle.generateKey(EC, true, ['deriveBits']));
  const senderPublic = new Uint8Array(await crypto.subtle.exportKey('raw', sender.publicKey));
  const phonePublic = await crypto.subtle.importKey('raw', phoneKey, EC, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: phonePublic }, sender.privateKey, 256));

  const secret = await hkdf(shared, fromBase64Url(target.auth), join(utf8('WebPush: info\0'), phoneKey, senderPublic), 32);
  const key = await hkdf(secret, salt, utf8('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(secret, salt, utf8('Content-Encoding: nonce\0'), 12);

  const aes = await crypto.subtle.importKey('raw', key, 'AES-GCM', false, ['encrypt']);
  // 0x02 marks the last (here: only) record.
  const locked = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, aes, join(utf8(text), new Uint8Array([2]))));

  const header = new Uint8Array(21);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, RECORD_SIZE);
  header[20] = senderPublic.length;
  return join(header, senderPublic, locked);
}

/** The "Authorization" header: who is sending, good for 12 hours. */
export async function vapidHeader(endpoint: string, keys: VapidKeys, contact: string, now: Date = new Date()): Promise<string> {
  const head = toBase64Url(utf8(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = { aud: new URL(endpoint).origin, exp: Math.floor(now.getTime() / 1000) + 12 * 60 * 60, sub: contact };
  const unsigned = `${head}.${toBase64Url(utf8(JSON.stringify(claims)))}`;
  const key = await crypto.subtle.importKey('jwk', keys.privateJwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const signature = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, utf8(unsigned)));
  return `vapid t=${unsigned}.${toBase64Url(signature)}, k=${keys.publicKey}`;
}

/** What the push service's answer means for this message. */
export function resultOf(status: number): PushResult {
  if (status >= 200 && status < 300) return 'sent';
  if (status === 404 || status === 410) return 'gone';
  if (status === 429 || status >= 500) return 'retry';
  return 'failed';
}

export async function sendPush(
  target: PushTarget,
  payload: Record<string, unknown>,
  keys: VapidKeys,
  contact: string,
  fetcher: typeof fetch = fetch
): Promise<PushResult> {
  try {
    const body = await encryptForPhone(JSON.stringify(payload), target);
    const res = await fetcher(target.endpoint, {
      method: 'POST',
      headers: {
        Authorization: await vapidHeader(target.endpoint, keys, contact),
        'Content-Encoding': 'aes128gcm',
        'Content-Type': 'application/octet-stream',
        // Kept for a day if the phone is off; "high" so a sleeping phone shows it.
        TTL: '86400',
        Urgency: 'high',
      },
      body,
      redirect: 'manual',
      signal: AbortSignal.timeout(10_000),
    });
    // The address is private: only the number is ever logged.
    if (!res.ok) console.error('push-send: push service answered', res.status);
    await res.body?.cancel().catch(() => undefined);
    return resultOf(res.status);
  } catch (err) {
    console.error('push-send: could not reach the push service:', err instanceof Error ? err.name : 'error');
    return 'retry';
  }
}
