// Fix 149: the delivery page's address book. A signed-in customer's
// addresses live in the customer_addresses table (migration 091, only the
// owner can see them), so they follow the customer to a new phone. Guests,
// and everyone while that migration has not been run yet, keep them in
// this browser (localStorage). Nothing here touches orders: the address
// used for an order still goes through useCheckoutState as before.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../contexts/AuthContext';
import type { Profile } from '../../types';

export type AddressLabel = 'home' | 'office' | 'other';

export interface SavedAddress {
  id: string; // uuid from the table, or "local-<random>" for guests
  label: AddressLabel;
  fullName: string;
  phone: string; // stored form (01XXXXXXXXX, or +<code><digits>)
  division: string;
  district: string;
  thana: string;
  addressLine: string;
  lastUsedAt: string; // ISO date
}

export type AddressInput = Omit<SavedAddress, 'id' | 'lastUsedAt'>;

export const LOCAL_ADDRESSES_KEY = 'naeems.addresses.v1';
export const MAX_SAVED_ADDRESSES = 5;
/** The card built from the profile's single address before it is saved
 *  as a real row (a signed-in customer with no rows yet). */
export const PROFILE_CARD_ID = 'profile-home';

const LABELS: readonly AddressLabel[] = ['home', 'office', 'other'];

function isLabel(value: unknown): value is AddressLabel {
  return typeof value === 'string' && (LABELS as readonly string[]).includes(value);
}

export function sortByUse(list: SavedAddress[]): SavedAddress[] {
  return [...list].sort((a, b) => b.lastUsedAt.localeCompare(a.lastUsedAt));
}

/** Same phone and same house / road line: the same place. */
export function samePlace(a: Pick<SavedAddress, 'phone' | 'addressLine'>, b: Pick<SavedAddress, 'phone' | 'addressLine'>): boolean {
  const digits = (s: string) => s.replace(/\D/g, '');
  const line = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();
  return digits(a.phone) === digits(b.phone) && line(a.addressLine) === line(b.addressLine);
}

function parseAddress(value: unknown): SavedAddress | null {
  if (typeof value !== 'object' || value === null) return null;
  const r = value as Record<string, unknown>;
  const text = ['id', 'fullName', 'phone', 'division', 'district', 'thana', 'addressLine', 'lastUsedAt'] as const;
  if (!text.every((key) => typeof r[key] === 'string')) return null;
  if (!isLabel(r.label)) return null;
  return {
    id: String(r.id),
    label: r.label,
    fullName: String(r.fullName),
    phone: String(r.phone),
    division: String(r.division),
    district: String(r.district),
    thana: String(r.thana),
    addressLine: String(r.addressLine),
    lastUsedAt: String(r.lastUsedAt),
  };
}

export function readLocalAddresses(): SavedAddress[] {
  try {
    const raw = localStorage.getItem(LOCAL_ADDRESSES_KEY);
    if (!raw) return [];
    const value: unknown = JSON.parse(raw);
    if (!Array.isArray(value)) return [];
    const list = value.map(parseAddress).filter((a): a is SavedAddress => a !== null);
    return sortByUse(list).slice(0, MAX_SAVED_ADDRESSES);
  } catch {
    return [];
  }
}

export function writeLocalAddresses(list: SavedAddress[]): void {
  try {
    localStorage.setItem(LOCAL_ADDRESSES_KEY, JSON.stringify(list));
  } catch {
    // Storage off: the order still goes through, it just isn't remembered.
  }
}

function localId(): string {
  try {
    return `local-${crypto.randomUUID()}`;
  } catch {
    return `local-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  }
}

/** Adds an address to a local list, or updates the same place when it is
 *  already there. Null when the list is full (5). */
export function addLocal(list: SavedAddress[], input: AddressInput, now: string): { list: SavedAddress[]; saved: SavedAddress } | null {
  const same = list.find((a) => samePlace(a, { phone: input.phone, addressLine: input.addressLine }));
  if (same) {
    const saved: SavedAddress = { ...same, ...input, lastUsedAt: now };
    return { list: sortByUse(list.map((a) => (a.id === same.id ? saved : a))), saved };
  }
  if (list.length >= MAX_SAVED_ADDRESSES) return null;
  const saved: SavedAddress = { id: localId(), ...input, lastUsedAt: now };
  return { list: sortByUse([saved, ...list]), saved };
}

export function updateLocal(list: SavedAddress[], id: string, input: AddressInput, now: string): { list: SavedAddress[]; saved: SavedAddress } | null {
  const current = list.find((a) => a.id === id);
  if (!current) return null;
  const saved: SavedAddress = { ...current, ...input, lastUsedAt: now };
  return { list: sortByUse(list.map((a) => (a.id === id ? saved : a))), saved };
}

/** The saved fields of a card, without its id and date. */
export function inputOf(a: SavedAddress): AddressInput {
  return {
    label: a.label,
    fullName: a.fullName,
    phone: a.phone,
    division: a.division,
    district: a.district,
    thana: a.thana,
    addressLine: a.addressLine,
  };
}

export function removeLocal(list: SavedAddress[], id: string): SavedAddress[] {
  return list.filter((a) => a.id !== id);
}

export function markUsedLocal(list: SavedAddress[], id: string, now: string): SavedAddress[] {
  return sortByUse(list.map((a) => (a.id === id ? { ...a, lastUsedAt: now } : a)));
}

/** The profile's single address as a card, when it is complete. */
export function profileCard(profile: Profile | null): SavedAddress | null {
  if (!profile) return null;
  const division = profile.division?.trim() ?? '';
  const district = profile.district?.trim() ?? '';
  const thana = profile.thana?.trim() ?? '';
  const addressLine = profile.address_line?.trim() ?? '';
  if (!division || !district || !thana || !addressLine) return null;
  return {
    id: PROFILE_CARD_ID,
    label: 'home',
    fullName: profile.full_name?.trim() ?? '',
    phone: profile.phone?.trim() ?? '',
    division,
    district,
    thana,
    addressLine,
    lastUsedAt: '',
  };
}

interface AddressRow {
  id: string;
  label: string;
  full_name: string;
  phone: string;
  division: string;
  district: string;
  thana: string;
  address_line: string;
  last_used_at: string;
}

const ROW_COLUMNS = 'id, label, full_name, phone, division, district, thana, address_line, last_used_at';

function fromRow(row: AddressRow): SavedAddress {
  return {
    id: row.id,
    label: isLabel(row.label) ? row.label : 'other',
    fullName: row.full_name,
    phone: row.phone,
    division: row.division,
    district: row.district,
    thana: row.thana,
    addressLine: row.address_line,
    lastUsedAt: row.last_used_at,
  };
}

function toRow(input: AddressInput) {
  return {
    label: input.label,
    full_name: input.fullName,
    phone: input.phone,
    division: input.division,
    district: input.district,
    thana: input.thana,
    address_line: input.addressLine,
  };
}

export interface SavedAddressBook {
  /** Most recently used first. May hold the profile card (PROFILE_CARD_ID). */
  addresses: SavedAddress[];
  loading: boolean;
  /** Saves a new address (or updates the same place). Null if it could not. */
  add: (input: AddressInput) => Promise<SavedAddress | null>;
  update: (id: string, input: AddressInput) => Promise<SavedAddress | null>;
  remove: (id: string) => Promise<void>;
  markUsed: (id: string) => Promise<void>;
  /** 5 addresses saved: "Add another address" is hidden. */
  isFull: boolean;
}

type Store = 'local' | 'server';

export function useSavedAddresses(): SavedAddressBook {
  const { profile, isCustomer, isLoading: authLoading } = useAuth();
  const userId = isCustomer && profile ? profile.id : null;
  const [store, setStore] = useState<Store>('local');
  const [list, setList] = useState<SavedAddress[]>([]);
  const [fetching, setFetching] = useState(true);
  const [profileHidden, setProfileHidden] = useState(false);
  const listRef = useRef<SavedAddress[]>([]);

  const setBoth = useCallback((next: SavedAddress[]) => {
    listRef.current = next;
    setList(next);
  }, []);

  useEffect(() => {
    if (authLoading) return;
    let alive = true;
    const useLocal = () => {
      setStore('local');
      setBoth(readLocalAddresses());
      setFetching(false);
    };
    if (!userId) {
      useLocal();
      return;
    }
    setFetching(true);
    supabase
      .from('customer_addresses')
      .select(ROW_COLUMNS)
      .eq('user_id', userId)
      .order('last_used_at', { ascending: false })
      .returns<AddressRow[]>()
      .then(
        ({ data, error }) => {
          if (!alive) return;
          // Table missing (migration 091 not run yet, 42P01 / PGRST205),
          // no permission, or offline: this browser keeps them instead.
          if (error || !data) {
            useLocal();
            return;
          }
          setStore('server');
          setBoth(data.map(fromRow));
          setFetching(false);
        },
        () => {
          if (alive) useLocal();
        }
      );
    return () => {
      alive = false;
    };
  }, [authLoading, userId, setBoth]);

  const fromProfile = useMemo(() => profileCard(isCustomer ? profile : null), [isCustomer, profile]);
  const addresses = useMemo(() => {
    if (list.length > 0 || profileHidden || !fromProfile) return list;
    return [fromProfile];
  }, [list, profileHidden, fromProfile]);

  const fromProfileRef = useRef<SavedAddress | null>(null);
  fromProfileRef.current = list.length === 0 && !profileHidden ? fromProfile : null;

  const insertOne = useCallback(
    async (input: AddressInput, now: string): Promise<SavedAddress | null> => {
      const current = listRef.current;
      if (store === 'local' || !userId) {
        const result = addLocal(current, input, now);
        if (!result) return null;
        writeLocalAddresses(result.list);
        setBoth(result.list);
        return result.saved;
      }
      const same = current.find((a) => samePlace(a, { phone: input.phone, addressLine: input.addressLine }));
      if (same) {
        const { data, error } = await supabase
          .from('customer_addresses')
          .update({ ...toRow(input), last_used_at: now })
          .eq('id', same.id)
          .select(ROW_COLUMNS)
          .returns<AddressRow[]>();
        if (error || !data || data.length === 0) return null;
        const saved = fromRow(data[0]);
        setBoth(sortByUse(listRef.current.map((a) => (a.id === saved.id ? saved : a))));
        return saved;
      }
      if (current.length >= MAX_SAVED_ADDRESSES) return null;
      const { data, error } = await supabase
        .from('customer_addresses')
        .insert({ ...toRow(input), user_id: userId, last_used_at: now })
        .select(ROW_COLUMNS)
        .returns<AddressRow[]>();
      if (error || !data || data.length === 0) return null;
      const saved = fromRow(data[0]);
      setBoth(sortByUse([saved, ...listRef.current]));
      return saved;
    },
    [store, userId, setBoth]
  );

  const add = useCallback(
    async (input: AddressInput): Promise<SavedAddress | null> => {
      const now = new Date();
      // The profile's address was shown as a card but never saved: keep it
      // as the first "Home" row, just before the new one (so the new one is
      // still listed first).
      const pending = fromProfileRef.current;
      fromProfileRef.current = null;
      if (pending && pending.fullName && pending.phone && !samePlace(pending, input)) {
        await insertOne(inputOf(pending), new Date(now.getTime() - 1000).toISOString());
      }
      return insertOne(input, now.toISOString());
    },
    [insertOne]
  );

  const update = useCallback(
    async (id: string, input: AddressInput): Promise<SavedAddress | null> => {
      const now = new Date().toISOString();
      // Editing the profile card saves it as the first real row.
      if (id === PROFILE_CARD_ID) {
        fromProfileRef.current = null;
        return insertOne(input, now);
      }
      if (store === 'local' || !userId) {
        const result = updateLocal(listRef.current, id, input, now);
        if (!result) return null;
        writeLocalAddresses(result.list);
        setBoth(result.list);
        return result.saved;
      }
      const { data, error } = await supabase
        .from('customer_addresses')
        .update({ ...toRow(input), last_used_at: now })
        .eq('id', id)
        .select(ROW_COLUMNS)
        .returns<AddressRow[]>();
      if (error || !data || data.length === 0) return null;
      const saved = fromRow(data[0]);
      setBoth(sortByUse(listRef.current.map((a) => (a.id === id ? saved : a))));
      return saved;
    },
    [store, userId, insertOne, setBoth]
  );

  const remove = useCallback(
    async (id: string): Promise<void> => {
      // The profile card is not a saved row: it is only hidden on this
      // visit (the profile keeps its single address, as the Account page
      // and admin use it).
      if (id === PROFILE_CARD_ID) {
        setProfileHidden(true);
        return;
      }
      if (store === 'local' || !userId) {
        const next = removeLocal(listRef.current, id);
        writeLocalAddresses(next);
        setBoth(next);
        if (next.length === 0) setProfileHidden(true);
        return;
      }
      const { error } = await supabase.from('customer_addresses').delete().eq('id', id);
      if (error) return;
      const next = removeLocal(listRef.current, id);
      setBoth(next);
      if (next.length === 0) setProfileHidden(true);
    },
    [store, userId, setBoth]
  );

  const markUsed = useCallback(
    async (id: string): Promise<void> => {
      if (id === PROFILE_CARD_ID) return;
      const now = new Date().toISOString();
      if (store === 'local' || !userId) {
        const next = markUsedLocal(listRef.current, id, now);
        writeLocalAddresses(next);
        setBoth(next);
        return;
      }
      const { error } = await supabase.from('customer_addresses').update({ last_used_at: now }).eq('id', id);
      if (error) return;
      setBoth(markUsedLocal(listRef.current, id, now));
    },
    [store, userId, setBoth]
  );

  return {
    addresses,
    loading: authLoading || fetching,
    add,
    update,
    remove,
    markUsed,
    isFull: list.length >= MAX_SAVED_ADDRESSES,
  };
}
