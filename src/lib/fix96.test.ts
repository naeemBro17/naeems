import { describe, expect, it } from 'vitest';
import { DRAFT_MAX_AGE_MS, clearAllDrafts, draftKey, isDraftEmpty, loadDraft, restoredNote, saveDraft, type NewOrderDraftData } from './newOrderDraft';

/** A tiny in-memory Storage (the real one is not in the test runner). */
function memoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (k: string) => map.get(k) ?? null,
    key: (i: number) => [...map.keys()][i] ?? null,
    removeItem: (k: string) => {
      map.delete(k);
    },
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
  };
}

function draft(patch: Partial<NewOrderDraftData> = {}): NewOrderDraftData {
  return {
    source: 'facebook',
    address: { fullName: 'Rahima', phone: '01711111111', division: '', district: '', thana: '', fullAddress: 'Road 1' },
    altPhone: '',
    pickedCustomer: null,
    customerQuery: '',
    lines: [{ productId: 'p1', variantId: null, quantity: 2, soldUnit: null, hadCustomPrice: true }],
    zone: 'inside_dhaka',
    zoneTouched: false,
    zoneFromSource: false,
    feeInput: '70',
    orderDiscountInput: '0',
    discountReason: null,
    discountNote: '',
    paidNowInput: '',
    paidMethod: null,
    paidTrxId: '',
    collectMode: 'cod',
    markDelivered: false,
    adminNote: '',
    ...patch,
  };
}

describe('Fix 96 Part D2: the New order draft holds no prices', () => {
  const now = new Date(2026, 11, 16, 10, 0).getTime();

  it('keeps a draft for 24 hours, then deletes it', () => {
    const storage = memoryStorage();
    expect(DRAFT_MAX_AGE_MS).toBe(24 * 60 * 60 * 1000);
    saveDraft('s', draft(), now, storage);
    expect(loadDraft('s', now + 23 * 60 * 60 * 1000, storage)).not.toBeNull();
    expect(loadDraft('s', now + 24 * 60 * 60 * 1000 + 1, storage)).toBeNull();
    expect(storage.getItem(draftKey('s'))).toBeNull();
  });

  it('saves no price at all: an item is only product, option, quantity and loose units', () => {
    const storage = memoryStorage();
    saveDraft('s', draft(), now, storage);
    const raw = storage.getItem(draftKey('s')) ?? '';
    expect(raw).not.toMatch(/soldPrice|listPrice|"price"/);
    expect(Object.keys(JSON.parse(raw).data.lines[0]).sort()).toEqual(['hadCustomPrice', 'productId', 'quantity', 'soldUnit', 'variantId']);
  });

  it('an old (version 1) draft that held typed prices is never read', () => {
    const storage = memoryStorage();
    storage.setItem(draftKey('s'), JSON.stringify({ v: 1, savedAt: now, data: draft() }));
    expect(loadDraft('s', now, storage)).toBeNull();
    expect(storage.getItem(draftKey('s'))).toBeNull();
  });

  it('an empty form saves no draft', () => {
    const storage = memoryStorage();
    const empty = draft({ source: null, address: { fullName: '', phone: '', division: '', district: '', thana: '', fullAddress: '' }, lines: [] });
    expect(isDraftEmpty(empty)).toBe(true);
    saveDraft('s', empty, now, storage);
    expect(storage.getItem(draftKey('s'))).toBeNull();
  });

  it('sign-out deletes every New order draft and nothing else', () => {
    const storage = memoryStorage();
    saveDraft('a', draft(), now, storage);
    saveDraft('b', draft(), now, storage);
    storage.setItem('naeems.theme', 'dark');
    clearAllDrafts(storage);
    expect(storage.getItem(draftKey('a'))).toBeNull();
    expect(storage.getItem(draftKey('b'))).toBeNull();
    expect(storage.getItem('naeems.theme')).toBe('dark');
  });

  it('the banner words', () => {
    expect(restoredNote(0, false)).toBe('Draft restored.');
    expect(restoredNote(1, false)).toBe('Draft restored. 1 item could not be restored.');
    expect(restoredNote(0, true)).toBe('Draft restored. Custom prices were not restored. Please check the prices.');
  });
});
