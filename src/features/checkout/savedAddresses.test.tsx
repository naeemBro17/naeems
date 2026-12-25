import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// A guest: no profile, auth already settled. The database is never reached.
vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({ profile: null, isCustomer: false, isLoading: false }),
}));
vi.mock('../../lib/supabase', () => ({
  supabase: {
    from: () => {
      throw new Error('a guest never reads the database');
    },
  },
}));

import {
  LOCAL_ADDRESSES_KEY,
  MAX_SAVED_ADDRESSES,
  useSavedAddresses,
  type AddressInput,
  type SavedAddressBook,
} from './savedAddresses';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

class FakeStorage implements Storage {
  private data = new Map<string, string>();
  get length() {
    return this.data.size;
  }
  clear() {
    this.data.clear();
  }
  getItem(key: string) {
    return this.data.get(key) ?? null;
  }
  key(index: number) {
    return [...this.data.keys()][index] ?? null;
  }
  removeItem(key: string) {
    this.data.delete(key);
  }
  setItem(key: string, value: string) {
    this.data.set(key, String(value));
  }
}

let container: HTMLDivElement;
let root: Root;
let book: SavedAddressBook;
let storage: FakeStorage;

function Harness() {
  book = useSavedAddresses();
  return null;
}

function place(n: number, extra: Partial<AddressInput> = {}): AddressInput {
  return {
    label: 'home',
    fullName: `Customer ${n}`,
    phone: `0171234567${n}`,
    division: 'Dhaka',
    district: 'Dhaka',
    thana: 'Gulshan',
    addressLine: `House ${n}, Road ${n}`,
    ...extra,
  };
}

function stored(): unknown[] {
  const raw = storage.getItem(LOCAL_ADDRESSES_KEY);
  return raw ? (JSON.parse(raw) as unknown[]) : [];
}

beforeEach(() => {
  storage = new FakeStorage();
  vi.stubGlobal('localStorage', storage);
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root.render(<Harness />));
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe('Fix 149: a guest\'s saved addresses (this browser only)', () => {
  it('starts empty and adds an address, newest first', async () => {
    expect(book.loading).toBe(false);
    expect(book.addresses).toEqual([]);
    await act(async () => {
      await book.add(place(1));
    });
    await new Promise((r) => setTimeout(r, 5));
    await act(async () => {
      await book.add(place(2, { label: 'office' }));
    });
    expect(book.addresses.map((a) => a.fullName)).toEqual(['Customer 2', 'Customer 1']);
    expect(book.addresses[0].id).toMatch(/^local-/);
    expect(stored()).toHaveLength(2);
  });

  it('the same phone and house / road line updates that address instead of adding a second one', async () => {
    await act(async () => {
      await book.add(place(1));
    });
    await act(async () => {
      await book.add(place(1, { fullName: 'New Name', addressLine: '  house 1,   road 1 ', label: 'other' }));
    });
    expect(book.addresses).toHaveLength(1);
    expect(book.addresses[0].fullName).toBe('New Name');
    expect(book.addresses[0].label).toBe('other');
    expect(stored()).toHaveLength(1);
  });

  it('keeps at most 5 addresses', async () => {
    for (let n = 1; n <= MAX_SAVED_ADDRESSES; n += 1) {
      await act(async () => {
        await book.add(place(n));
      });
    }
    expect(book.isFull).toBe(true);
    let sixth: unknown = 'not tried';
    await act(async () => {
      sixth = await book.add(place(6));
    });
    expect(sixth).toBeNull();
    expect(book.addresses).toHaveLength(MAX_SAVED_ADDRESSES);
    expect(stored()).toHaveLength(MAX_SAVED_ADDRESSES);
  });

  it('edits, marks as used and deletes', async () => {
    await act(async () => {
      await book.add(place(1));
    });
    await new Promise((r) => setTimeout(r, 5));
    await act(async () => {
      await book.add(place(2));
    });
    const older = book.addresses[1];
    await new Promise((r) => setTimeout(r, 5));
    await act(async () => {
      await book.markUsed(older.id);
    });
    expect(book.addresses[0].id).toBe(older.id);

    await act(async () => {
      await book.update(older.id, place(1, { thana: 'Banani' }));
    });
    expect(book.addresses.find((a) => a.id === older.id)?.thana).toBe('Banani');

    await act(async () => {
      await book.remove(older.id);
    });
    expect(book.addresses.map((a) => a.fullName)).toEqual(['Customer 2']);
    expect(stored()).toHaveLength(1);
  });

  it('a broken or blocked storage never breaks the page', async () => {
    storage.setItem(LOCAL_ADDRESSES_KEY, '{not json');
    act(() => root.unmount());
    root = createRoot(container);
    act(() => root.render(<Harness />));
    expect(book.addresses).toEqual([]);

    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
    });
    await act(async () => {
      await book.add(place(1));
    });
    expect(book.addresses).toHaveLength(1);
  });
});
