// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import {
  encryptForPhone,
  fromBase64Url,
  makeVapidKeys,
  resultOf,
  sendPush,
  toBase64Url,
  vapidHeader,
} from '../../supabase/functions/_shared/webPush';

const PLAIN = 'When I grow up, I want to be a watermelon';
const PHONE = {
  p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
  auth: 'BTBZMqHH6r4Tts7J_aSIgg',
};

/** RFC 8291's own sender key pair, as a CryptoKeyPair. */
async function rfcSender(): Promise<CryptoKeyPair> {
  const pub = fromBase64Url('BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8');
  const jwk = { kty: 'EC', crv: 'P-256', x: toBase64Url(pub.slice(1, 33)), y: toBase64Url(pub.slice(33)), ext: true };
  const alg = { name: 'ECDH', namedCurve: 'P-256' };
  return {
    publicKey: await crypto.subtle.importKey('jwk', jwk, alg, true, []),
    privateKey: await crypto.subtle.importKey('jwk', { ...jwk, d: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw' }, alg, true, ['deriveBits']),
  };
}

describe('Fix 174: locking a message for one phone', () => {
  it("gives exactly the bytes of RFC 8291's worked example", async () => {
    const body = await encryptForPhone(PLAIN, PHONE, { salt: fromBase64Url('DGv6ra1nlYgDCS1FRnbzlw'), sender: await rfcSender() });
    expect(toBase64Url(body)).toBe(
      'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN'
    );
  });

  it('is different every time (new salt and key)', async () => {
    expect(toBase64Url(await encryptForPhone(PLAIN, PHONE))).not.toBe(toBase64Url(await encryptForPhone(PLAIN, PHONE)));
  });
});

describe("Fix 174: the shop's signature", () => {
  it('can be checked with the public key and names only the push service', async () => {
    const keys = await makeVapidKeys();
    expect(keys.publicKey).toMatch(/^[A-Za-z0-9_-]{87}$/);
    const header = await vapidHeader('https://fcm.googleapis.com/fcm/send/secret-part', keys, 'https://naeems-all.vercel.app', new Date(0));
    const [, head, claims, signature] = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=/.exec(header) ?? [];
    expect(JSON.parse(new TextDecoder().decode(fromBase64Url(claims)))).toEqual({ aud: 'https://fcm.googleapis.com', exp: 43200, sub: 'https://naeems-all.vercel.app' });
    expect(header).not.toContain('secret-part');
    const pub = await crypto.subtle.importKey('raw', fromBase64Url(keys.publicKey), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    const ok = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pub, fromBase64Url(signature), new TextEncoder().encode(`${head}.${claims}`));
    expect(ok).toBe(true);
  });
});

describe('Fix 174: what the answer means', () => {
  it('sent, gone (phone took its yes back), try again, or failed', () => {
    expect([201, 410, 404, 429, 503, 400, 403].map(resultOf)).toEqual(['sent', 'gone', 'gone', 'retry', 'retry', 'failed', 'failed']);
  });

  it('a network problem is tried again, never thrown', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const broken = vi.fn().mockRejectedValue(new Error('offline')) as unknown as typeof fetch;
    const result = await sendPush({ endpoint: 'https://fcm.googleapis.com/x', ...PHONE }, { title: 'a' }, await makeVapidKeys(), 'https://x.test', broken);
    expect(result).toBe('retry');
  });
});
