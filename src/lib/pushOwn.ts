import { resolveBanner, emptyBannerSlide, type BannerShop } from './bannerSlides';
import { supabase } from './supabase';

/**
 * Fix 181: Naeem's own messages and the daily sunscreen reminder. The
 * database (migration-110) decides who gets what and when; this file only
 * talks to it and puts times into words.
 */

export const OWN_TITLE_MAX = 50;
export const OWN_BODY_MAX = 110;

export type MessageTarget = 'shop' | 'home' | 'product' | 'brand' | 'category' | 'campaign' | 'contact';

export interface OwnMessage {
  id: string;
  title: string;
  body: string;
  target: { kind?: MessageTarget; id?: string };
  url: string;
  send_at: string;
  state: 'waiting' | 'sent' | 'missed';
  sent_at: string | null;
  reached: number;
  tapped: number;
}

export interface DailyLine {
  id: string;
  sort: number;
  title: string;
  body: string;
}

export interface OwnOverview {
  /** Phones that said yes to offers and have room this week. */
  can_get: number;
  daily: { on: boolean; minute: number; last_sort: number; sent_today: boolean | null; people: number };
  lines: DailyLine[];
  messages: OwnMessage[];
}

/* ---------- times in words (always Bangladesh time) ---------- */

/** 540 → "9:00 am". */
export function clockOf(minute: number): string {
  const h = Math.floor(minute / 60);
  const m = String(minute % 60).padStart(2, '0');
  return `${h % 12 === 0 ? 12 : h % 12}:${m} ${h < 12 ? 'am' : 'pm'}`;
}

/** 540 → "Every morning at 9", 1110 → "Every evening at 6:30". */
export function dailyWords(minute: number): string {
  const h = Math.floor(minute / 60);
  const m = minute % 60;
  const part = h < 12 ? 'morning' : h < 17 ? 'afternoon' : 'evening';
  return `Every ${part} at ${h % 12 === 0 ? 12 : h % 12}${m === 0 ? '' : `:${String(m).padStart(2, '0')}`}`;
}

/** Every quarter of an hour between two minutes of the day. */
export function quarterHours(from: number, to: number): number[] {
  const out: number[] = [];
  for (let m = from; m <= to; m += 15) out.push(m);
  return out;
}

/** "2027-01-08" + 1140 → the moment it is 7:00 pm that day in Bangladesh. */
export function sendAtIso(day: string, minute: number): string {
  const time = `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
  return new Date(`${day}T${time}:00+06:00`).toISOString();
}

export function dayAndMinute(iso: string): { day: string; minute: number } {
  const local = new Date(new Date(iso).getTime() + 6 * 60 * 60 * 1000);
  return { day: local.toISOString().slice(0, 10), minute: local.getUTCHours() * 60 + local.getUTCMinutes() };
}

/** "Fri 8 Jan, 7:00 pm". */
export function whenWords(iso: string): string {
  const day = new Date(iso).toLocaleDateString('en-GB', { timeZone: 'Asia/Dhaka', weekday: 'short', day: 'numeric', month: 'short' }).replace(',', '');
  return `${day}, ${clockOf(dayAndMinute(iso).minute)}`;
}

/** Between 9 pm and 8 am a message wakes people up: the admin is told. */
export function isSleepingTime(minute: number): boolean {
  return minute >= 21 * 60 || minute < 8 * 60;
}

/** The line that goes out next: after the last one, then from the start. */
export function nextLineId(lines: readonly DailyLine[], lastSort: number): string | null {
  const sorted = [...lines].sort((a, b) => a.sort - b.sort);
  return (sorted.find((l) => l.sort > lastSort) ?? sorted[0])?.id ?? null;
}

/* ---------- what a message opens ---------- */

export const TARGET_LABELS: [MessageTarget, string][] = [
  ['shop', 'The shop'],
  ['product', 'A product'],
  ['category', 'A category'],
  ['brand', 'A brand'],
  ['campaign', 'A campaign'],
  ['contact', 'Talk with Naeem'],
  ['home', 'Home'],
];

/** The shop's own address for it; null = nothing chosen yet, or it is gone. */
export function targetUrl(kind: MessageTarget, id: string, shop: BannerShop): string | null {
  if (kind === 'home') return '/';
  const found = resolveBanner({ ...emptyBannerSlide(), target: kind, target_id: id }, shop);
  return found && !found.external && found.href.startsWith('/') ? found.href : null;
}

/* ---------- the database ---------- */

const SORRY = 'That did not work. Please try again.';

export async function fetchOwn(): Promise<OwnOverview | null> {
  const { data, error } = await supabase.rpc('admin_push_own');
  return error || !data ? null : (data as OwnOverview);
}

export async function saveMessage(input: {
  id: string;
  title: string;
  body: string;
  target: { kind: MessageTarget; id: string };
  url: string;
  sendAt: string | null;
}): Promise<{ reached: number; error: string | null }> {
  const { data, error } = await supabase.rpc('admin_push_message_save', {
    p_id: input.id,
    p_title: input.title,
    p_body: input.body,
    p_target: input.target,
    p_url: input.url,
    p_send_at: input.sendAt,
  });
  if (error) return { reached: 0, error: error.message || SORRY };
  return { reached: (data as { reached: number }).reached, error: null };
}

export async function deleteMessage(id: string): Promise<boolean> {
  const { data, error } = await supabase.rpc('admin_push_message_delete', { p_id: id });
  return !error && data === true;
}

export async function tryMessage(key: string | null, title: string, body: string, url: string): Promise<boolean> {
  const { data, error } = await supabase.rpc('admin_push_try', { p_key: key, p_title: title, p_body: body, p_url: url });
  return !error && data === true;
}

export async function saveDaily(next: { on?: boolean; minute?: number }): Promise<boolean> {
  const { data, error } = await supabase.rpc('admin_push_daily_set', { p_on: next.on ?? null, p_minute: next.minute ?? null });
  return !error && data === true;
}

/** No id adds a line at the end; an id with empty words deletes it. */
export async function saveLine(id: string | null, title: string, body: string): Promise<string | null> {
  const { data, error } = await supabase.rpc('admin_push_line', { p_id: id, p_title: title, p_body: body });
  return error ? error.message || SORRY : data === true ? null : SORRY;
}

/* ---------- the customer's switch ---------- */

export interface SunscreenReminder {
  /** The reminder runs at all. */
  live: boolean;
  minute: number;
  on: boolean;
}

/** `on` left out only looks. null = not there (the database update has not run). */
export async function sunscreenReminder(key: string | null, on?: boolean): Promise<SunscreenReminder | null> {
  const { data, error } = await supabase.rpc('push_sunscreen', { p_key: key, p_on: on ?? null });
  return error || !data ? null : (data as SunscreenReminder);
}
