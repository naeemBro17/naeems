// Batch 72: the one list of concerns (acne, anti aging...). Products carry
// them in products.skin_conditions; Naeem adds new ones right from the
// product editor; the list itself lives in app_settings.concern_list.

/** Until Naeem adds his own: the old tags plus Home's concern cards. */
export const DEFAULT_CONCERN_LIST: readonly string[] = [
  'Acne',
  'Hyperpigmentation',
  'Dark Spots',
  'Anti aging',
  'Sensitive',
  'Dehydrated',
  'Hydration',
  'Brightening',
  'Redness',
  'Uneven Texture',
];

/** The longest concern name. */
export const CONCERN_MAX = 24;

/** "Anti-Aging", "anti aging" and "Anti aging" are the same concern. */
export function concernKey(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, '');
}

export function sameConcern(a: string, b: string): boolean {
  return concernKey(a) === concernKey(b);
}

/** Fix 72.7: one concern of the list. `mySkin` = shown in "My skin"
 *  (null = never set: on, except the product types / ingredients below). */
export interface ConcernEntry {
  name: string;
  mySkin: boolean | null;
}

/** Product types and ingredients, not skin concerns: off in "My skin"
 *  until Naeem switches them on. They still work everywhere else. */
export const NOT_IN_MY_SKIN: readonly string[] = ['Razor', 'Face Mask', 'Sheet Mask', 'Hydrogel', 'Salicylic Acid', 'Aloe Vera'];

export function showsInMySkin(entry: ConcernEntry): boolean {
  if (entry.mySkin !== null) return entry.mySkin;
  return !NOT_IN_MY_SKIN.some((n) => sameConcern(n, entry.name));
}

/**
 * app_settings.concern_list: a JSON array of names, or (Fix 72.7) of
 * { name, my_skin } for a concern whose "Show in My skin" switch was set.
 * Unset = the defaults.
 */
export function parseConcernEntries(raw: string | null | undefined): ConcernEntry[] {
  const defaults = () => DEFAULT_CONCERN_LIST.map((name) => ({ name, mySkin: null }));
  if (raw === null || raw === undefined || raw.trim() === '') return defaults();
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return defaults();
  }
  if (!Array.isArray(parsed)) return defaults();
  const out: ConcernEntry[] = [];
  for (const item of parsed) {
    let rawName: unknown = item;
    let mySkin: boolean | null = null;
    if (typeof item === 'object' && item !== null && !Array.isArray(item)) {
      const record = item as Record<string, unknown>;
      rawName = record.name;
      if (typeof record.my_skin === 'boolean') mySkin = record.my_skin;
    }
    if (typeof rawName !== 'string') continue;
    const name = rawName.trim().slice(0, CONCERN_MAX);
    if (name === '' || out.some((e) => sameConcern(e.name, name))) continue;
    out.push({ name, mySkin });
  }
  return out;
}

/** The list as it is stored: a plain name unless the switch was set. */
export function serializeConcernEntries(entries: readonly ConcernEntry[]): string {
  return JSON.stringify(entries.map((e) => (e.mySkin === null ? e.name : { name: e.name, my_skin: e.mySkin })));
}

/** The names of app_settings.concern_list; unset = the defaults. */
export function parseConcernList(raw: string | null | undefined): string[] {
  return parseConcernEntries(raw).map((e) => e.name);
}

/** The entries with one more name (unchanged when it is already there). */
export function withConcernEntry(entries: readonly ConcernEntry[], name: string): ConcernEntry[] {
  const clean = name.trim().slice(0, CONCERN_MAX);
  if (clean === '' || entries.some((e) => sameConcern(e.name, clean))) return [...entries];
  return [...entries, { name: clean, mySkin: null }];
}

/** The list with one more name (unchanged when it is already there). */
export function withConcern(list: readonly string[], name: string): string[] {
  const clean = name.trim().slice(0, CONCERN_MAX);
  if (clean === '' || list.some((n) => sameConcern(n, clean))) return [...list];
  return [...list, clean];
}

/** Names from the list that start with (or contain) what was typed. */
export function matchConcerns(list: readonly string[], typed: string): string[] {
  const k = concernKey(typed);
  if (k === '') return [];
  const starts = list.filter((n) => concernKey(n).startsWith(k));
  const contains = list.filter((n) => !starts.includes(n) && concernKey(n).includes(k));
  return [...starts, ...contains];
}

export function productHasConcern(conditions: readonly string[] | null | undefined, concern: string): boolean {
  return (conditions ?? []).some((c) => sameConcern(c, concern));
}
