import type { ProductListItem, Category, AppSettings, Brand } from '../types';

const CACHE_KEY = 'price_hub_v1';

export interface CachedData {
  products: ProductListItem[];
  categories: Category[];
  /** Optional for backward compatibility with caches written before Group 1. */
  settings?: AppSettings;
  /** Optional: absent in caches written before Batch 26. */
  brands?: Brand[];
}

export function saveCache(data: CachedData): void {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(data));
  } catch {
    // localStorage full or unavailable — fail silently
  }
}

export function loadCache(): CachedData | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    return raw ? (JSON.parse(raw) as CachedData) : null;
  } catch {
    return null;
  }
}

export function clearCache(): void {
  localStorage.removeItem(CACHE_KEY);
}
