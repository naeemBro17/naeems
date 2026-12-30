import { afterEach, describe, expect, it, vi } from 'vitest';
import { metaEventOf, metaPhone, sendMetaPurchases, sha256Hex, type MetaOrder, type MetaStore } from '../../supabase/functions/_shared/metaPurchases';

const NOW = new Date('2027-01-05T10:00:00Z');
const order = (over: Partial<MetaOrder> = {}): MetaOrder => ({
  id: 'o1', order_number: 'NM-1', source: 'facebook', status: 'confirmed', customer_id: 'c1', customer_name: 'Sample Customer',
  customer_phone: '01700-000000', total: 2300, created_at: '2027-01-05T08:00:00Z',
  order_items: [{ product_id: 'p1', quantity: 2 }, { product_id: null, quantity: 1 }], ...over,
});
const store = (orders: MetaOrder[], attempts = 0) => {
  const record = vi.fn<MetaStore['record']>(async () => undefined);
  return { record, waiting: async () => orders.map((o) => ({ order: o, attempts })), isTest: (o: MetaOrder) => o.customer_name === 'E2E' };
};
const answer = (status: number, body: unknown) => vi.fn<typeof fetch>(async () => new Response(JSON.stringify(body), { status }));
const config = { pixelId: '1234567890', token: 'secret' };

describe('Fix 168: Google gets the real arguments object', () => {
  afterEach(() => vi.resetModules());
  it('never a plain array', async () => {
    window.__naeemsTrackingTest = true;
    delete window.dataLayer;
    const { initAnalytics } = await import('./analytics');
    initAnalytics('1234567890', 'G-TEST');
    window.gtag?.('event', 'page_view', { page_path: '/' });
    const sent = window.dataLayer ?? [];
    expect(sent.length).toBeGreaterThan(3);
    for (const entry of sent) expect(Object.prototype.toString.call(entry)).toBe('[object Arguments]');
    expect(Array.from(sent[sent.length - 1] as ArrayLike<unknown>)).toEqual(['event', 'page_view', { page_path: '/' }]);
    expect(window.fbq?.disablePushState).toBe(true);
    delete window.__naeemsTrackingTest;
  });
});

describe('Fix 168: chat orders for Facebook', () => {
  it('writes every Bangladeshi number the same way', () => {
    for (const p of ['01700000000', '+880 1700-000000', '8801700000000', '008801700000000', '1700000000']) expect(metaPhone(p)).toBe('8801700000000');
    for (const p of [null, '', '0123', '+61 400 000 000']) expect(metaPhone(p)).toBeNull();
  });

  it('sends the phone only as a hash, and no name', async () => {
    const event = await metaEventOf(order(), NOW);
    expect(event).toMatchObject({ event_id: 'NM-1', action_source: 'chat', event_time: Date.parse('2027-01-05T08:00:00Z') / 1000 });
    expect(event?.user_data.ph).toEqual([await sha256Hex('8801700000000')]);
    expect(event?.custom_data).toMatchObject({ value: 2300, currency: 'BDT', contents: [{ id: 'p1', quantity: 2 }] });
    expect(JSON.stringify(event)).not.toMatch(/1700000000|Sample/);
  });

  it('leaves out what must not be sent', async () => {
    for (const over of [{ source: 'web' }, { source: 'family' }, { source: 'kaarbar' }, { status: 'pending' }, { status: 'cancelled' }, { total: 0 }, { customer_phone: null }, { created_at: '2026-12-28T08:00:00Z' }, { created_at: '2027-01-06T08:00:00Z' }])
      expect(await metaEventOf(order(over), NOW)).toBeNull();
    expect((await metaEventOf(order({ source: 'phone' }), NOW))?.action_source).toBe('phone_call');
  });

  it('records a sent order once, and skips test orders', async () => {
    const s = store([order(), order({ id: 'o2', customer_name: 'E2E' })]);
    const post = answer(200, { events_received: 1 });
    expect(await sendMetaPurchases(s, config, NOW, post)).toEqual({ sent: 1, failed: 0, stopped: null });
    expect(post).toHaveBeenCalledTimes(1);
    expect(s.record).toHaveBeenCalledWith('o1', 'sent', 1, '');
    expect(String(post.mock.calls[0][0])).not.toContain('secret');
  });

  it('a bad order is noted and the next one still goes', async () => {
    const s = store([order(), order({ id: 'o2' })], 2);
    expect(await sendMetaPurchases(s, config, NOW, answer(400, { error: { code: 100, message: 'bad' } }))).toEqual({ sent: 0, failed: 2, stopped: null });
    expect(s.record).toHaveBeenCalledWith('o1', 'failed', 3, 'bad');
  });

  it('a bad token, a busy or a silent Facebook stops the run and marks nothing', async () => {
    const silent = vi.fn<typeof fetch>(async () => Promise.reject(new TypeError('Failed to fetch')));
    for (const post of [answer(400, { error: { code: 190, message: 'token' } }), answer(503, {}), silent]) {
      const s = store([order(), order({ id: 'o2' })]);
      expect((await sendMetaPurchases(s, config, NOW, post)).stopped).not.toBeNull();
      expect(post).toHaveBeenCalledTimes(1);
      expect(s.record).not.toHaveBeenCalled();
    }
  });
});
