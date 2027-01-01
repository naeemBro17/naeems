// Fix 176: the Orb booking (/book). The questions, their answers, the gates
// and the message that is written for the customer. Everything here can be
// changed in Admin → Banner, Expert page, Texts → Booking questions; it is
// saved as JSON in app_settings under 'booking_form'. Missing or broken =
// the defaults below.
import { whatsAppUrl } from './expertLinks';
import { whatsAppChatUrl } from './phone';
import { DEFAULT_FALLBACK_WHATSAPP } from './shopFallback';

export interface BookingOption {
  id: string;
  label: string;
  /** Picking it opens the question's "stop" screen first. */
  stop: boolean;
  /** Its own sentence in the message; '' = the question's sentence. */
  say: string;
  /** True = this answer is left out of the message. */
  quiet: boolean;
}

export interface BookingQuestion {
  id: string;
  text: string;
  hint: string;
  /** More than one answer may be picked. */
  many: boolean;
  /** A box for the customer's own words (only with `many`). */
  allow_text: boolean;
  options: BookingOption[];
  /** "আমার বয়স {answer}।" */
  sentence: string;
  /** What the Orb says while it notes the answer. */
  wait: string;
  gate_title: string;
  gate_text: string;
  gate_yes: string;
  gate_no: string;
  active: boolean;
  /** Its place in the message; the same number keeps the order asked. */
  place: number;
}

export interface BookingForm {
  /** '' = the shop's own WhatsApp number. */
  whatsapp: string;
  opening: string;
  closing: string;
  questions: BookingQuestion[];
}

export interface BookingAnswer {
  picked: string[];
  text: string;
}

export type BookingAnswers = Record<string, BookingAnswer | undefined>;

export const BOOKING_TEXT_MAX = 300;
export const BOOKING_LABEL_MAX = 60;
export const BOOKING_QUESTIONS_MAX = 15;
export const DEFAULT_WAIT = 'উত্তরটা নোট করছি';

type OptionSeed = string | [label: string, extra: Partial<BookingOption>];

function options(questionId: string, seeds: OptionSeed[]): BookingOption[] {
  return seeds.map((seed, i) => {
    const [label, extra] = typeof seed === 'string' ? [seed, {}] : seed;
    return { id: `${questionId}-${i + 1}`, label, stop: false, say: '', quiet: false, ...extra };
  });
}

function question(
  seed: Pick<BookingQuestion, 'id' | 'text' | 'sentence' | 'wait' | 'place'> & Partial<BookingQuestion>,
  answers: OptionSeed[]
): BookingQuestion {
  return {
    hint: '',
    many: false,
    allow_text: false,
    gate_title: '',
    gate_text: '',
    gate_yes: '',
    gate_no: '',
    active: true,
    ...seed,
    options: options(seed.id, answers),
  };
}

export function defaultBookingForm(): BookingForm {
  return {
    whatsapp: '',
    opening: 'আসসালামু আলাইকুম। একটা স্কিন কনসালটেশন নিতে চাই।',
    closing: 'সাথে আমার ছবি দিচ্ছি।',
    questions: [
      question(
        {
          id: 'problem',
          text: 'স্কিনে কী কী সমস্যা?',
          hint: 'একের বেশি বেছে নিতে পারেন',
          many: true,
          allow_text: true,
          sentence: 'সমস্যা হলো {answer}।',
          wait: 'সমস্যাগুলো নোট করছি',
          place: 3,
        },
        ['ব্রণ', 'ব্রণের দাগ', 'কালো দাগ', 'মেছতা', 'রোদে পোড়া', 'বড় পোরস', 'ব্ল্যাকহেডস', 'ডার্ক সার্কেল', 'বয়সের ছাপ', 'রুক্ষ স্কিন']
      ),
      question(
        { id: 'skin-type', text: 'আপনার স্কিন টাইপ কী?', sentence: 'স্কিন টাইপ {answer}।', wait: 'স্কিন টাইপ মিলিয়ে নিচ্ছি', place: 2 },
        ['অয়েলি', 'ড্রাই', 'কম্বিনেশন', 'নরমাল', 'সেনসিটিভ', 'জানি না']
      ),
      question(
        { id: 'age', text: 'আপনার বয়স কত?', sentence: 'আমার বয়স {answer}।', wait: 'উত্তরগুলো নোট করছি', place: 1 },
        ['18-এর কম', '18 থেকে 24', '25 থেকে 34', '35 থেকে 44', '45 বা বেশি']
      ),
      question(
        {
          id: 'basic-budget',
          text: 'বেসিক স্কিনকেয়ারের বাজেট কত?',
          hint: 'ক্লিনজার, ময়েশ্চারাইজার আর সানস্ক্রিন মিলিয়ে',
          sentence: 'বেসিক স্কিনকেয়ারের বাজেট {answer}।',
          wait: 'বাজেট মিলিয়ে দেখছি',
          place: 4,
          gate_title: 'এই বাজেটে ভালো রুটিন হয় না',
          gate_text:
            'তিনটা অথেন্টিক প্রোডাক্ট মিলিয়ে অন্তত ৳2,500 লাগে। কমে গেলে কোনো একটা বাদ দিতে হয়, তখন রেজাল্টও কমে যায়। ক্লিনজার আর ময়েশ্চারাইজার একবার কিনলে সাধারণত কয়েক মাস চলে।',
          gate_yes: '৳2,500 করতে পারব',
          gate_no: 'এখন পারছি না',
        },
        [['৳2,500-এর কম', { stop: true, say: 'বেসিক স্কিনকেয়ারে ৳2,500 খরচ করতে রাজি।' }], '৳2,500 থেকে 4,000', '৳4,000-এর বেশি']
      ),
      question(
        {
          id: 'sunscreen-budget',
          text: '50ml একটা সানস্ক্রিনে কত খরচ করবেন?',
          sentence: 'সানস্ক্রিনের বাজেট {answer}।',
          wait: 'হিসাবটা মিলিয়ে নিচ্ছি',
          place: 5,
          gate_title: 'সানস্ক্রিনে কম দিলে চলবে না',
          gate_text:
            'দাগ, মেছতা, বয়সের ছাপ, সবকিছুর আসল ভরসা সানস্ক্রিন। এটা ঠিক না থাকলে বাকি প্রোডাক্টের টাকাও নষ্ট। ভালো একটার জন্য অন্তত ৳1,400 রাখতে হবে।',
          gate_yes: '৳1,400 দিতে পারব',
          gate_no: 'এত দিতে চাই না',
        },
        [['৳1,400-এর কম', { stop: true, say: 'সানস্ক্রিনে ৳1,400 দিতে রাজি।' }], '৳1,400 থেকে 2,000', '৳2,000-এর বেশি']
      ),
      question(
        {
          id: 'sunscreen-days',
          text: '50ml সানস্ক্রিন আপনার কতদিন যায়?',
          sentence: '50ml সানস্ক্রিন যায় {answer}।',
          wait: 'প্রায় শেষ',
          place: 6,
          gate_title: 'তাহলে তো স্কিন কভার হচ্ছে না',
          gate_text:
            'মুখ আর গলায় প্রতিদিন দুই আঙুল পরিমাণ লাগালে 50ml-এ মোটামুটি দেড় মাস যায়। এর বেশি গেলে বুঝবেন কম লাগাচ্ছেন। এই অভ্যাসটা না বদলালে কোনো রুটিনই কাজ করবে না।',
          gate_yes: 'কথা দিলাম, ঠিকমতো লাগাব',
          gate_no: 'আমি এভাবেই লাগাব',
        },
        [
          '30 দিনের কম',
          '30 থেকে 50 দিন',
          ['50 দিনের বেশি', { stop: true, say: 'আগে 50ml সানস্ক্রিন 50 দিনের বেশি যেত, এখন থেকে নিয়ম মেনে লাগাব।' }],
          ['সানস্ক্রিন লাগাই না', { stop: true, say: 'এতদিন সানস্ক্রিন লাগাতাম না, এখন থেকে নিয়ম মেনে লাগাব।' }],
        ]
      ),
      question(
        { id: 'education', text: 'পড়াশোনা কতদূর?', sentence: 'পড়াশোনা {answer}।', wait: 'আর একটা প্রশ্ন', place: 7 },
        ['স্কুল', 'কলেজ', 'অনার্স', 'মাস্টার্স বা বেশি', ['অন্য কিছু', { quiet: true }]]
      ),
      question(
        { id: 'married', text: 'আপনি কি বিবাহিত?', sentence: 'আমি {answer}।', wait: 'সব উত্তর একসাথে করছি', place: 8 },
        ['বিবাহিত', 'অবিবাহিত']
      ),
    ],
  };
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown, fallback = ''): string => (typeof v === 'string' ? v : fallback);

function readOption(raw: unknown): BookingOption | null {
  if (!isRecord(raw) || str(raw.label).trim() === '' || str(raw.id) === '') return null;
  return { id: str(raw.id), label: str(raw.label).trim(), stop: raw.stop === true, say: str(raw.say), quiet: raw.quiet === true };
}

function readQuestion(raw: unknown, index: number): BookingQuestion | null {
  if (!isRecord(raw) || str(raw.id) === '' || str(raw.text).trim() === '' || !Array.isArray(raw.options)) return null;
  const list = raw.options.map(readOption).filter((o): o is BookingOption => o !== null);
  if (list.length === 0) return null;
  return {
    id: str(raw.id),
    text: str(raw.text).trim(),
    hint: str(raw.hint),
    many: raw.many === true,
    allow_text: raw.allow_text === true,
    options: list,
    sentence: str(raw.sentence),
    wait: str(raw.wait).trim() || DEFAULT_WAIT,
    gate_title: str(raw.gate_title),
    gate_text: str(raw.gate_text),
    gate_yes: str(raw.gate_yes),
    gate_no: str(raw.gate_no),
    active: raw.active !== false,
    place: typeof raw.place === 'number' && Number.isFinite(raw.place) ? raw.place : 100 + index,
  };
}

/** The saved form, or the defaults when nothing usable is saved. */
export function parseBookingForm(raw: string | null | undefined): BookingForm {
  const base = defaultBookingForm();
  if (!raw || raw.trim() === '') return base;
  try {
    const data: unknown = JSON.parse(raw);
    if (!isRecord(data) || !Array.isArray(data.questions)) return base;
    const questions = data.questions.map(readQuestion).filter((q): q is BookingQuestion => q !== null);
    return {
      whatsapp: str(data.whatsapp),
      opening: str(data.opening, base.opening),
      closing: str(data.closing, base.closing),
      questions: questions.some((q) => q.active) ? questions : base.questions,
    };
  } catch {
    return base;
  }
}

/** An answer that stops, but only when its screen has words to show. */
export function stopsHere(q: BookingQuestion, answer: BookingAnswer): boolean {
  if (q.gate_title.trim() === '' && q.gate_text.trim() === '') return false;
  return q.options.some((o) => o.stop && answer.picked.includes(o.id));
}

/** ব্রণ, মেছতা আর কালো দাগ */
export function joinBangla(list: readonly string[]): string {
  if (list.length < 2) return list.join('');
  return `${list.slice(0, -1).join(', ')} আর ${list[list.length - 1]}`;
}

const withStop = (text: string): string => (/[।?!.]$/.test(text) ? text : `${text}।`);

function sentencesFor(q: BookingQuestion, answer: BookingAnswer): string[] {
  const picked = q.options.filter((o) => answer.picked.includes(o.id) && !o.quiet);
  const lines: string[] = [];
  const plain = picked.filter((o) => o.say.trim() === '').map((o) => o.label);
  if (plain.length > 0) {
    const pattern = q.sentence.includes('{answer}') ? q.sentence : `${q.sentence} {answer}`;
    lines.push(withStop(pattern.replace('{answer}', () => joinBangla(plain)).trim()));
  }
  for (const o of picked) if (o.say.trim() !== '') lines.push(withStop(o.say.trim()));
  const extra = answer.text.replace(/\s+/g, ' ').trim().replace(/[।.]+$/, '');
  if (q.many && q.allow_text && extra !== '') lines.push(`আরও বলতে চাই: ${extra}।`);
  return lines;
}

/** The message the customer sends, in the order of `place`. */
export function bookingMessage(form: BookingForm, answers: BookingAnswers): string {
  const asked = form.questions
    .map((q, i) => ({ q, i }))
    .filter(({ q }) => q.active)
    .sort((a, b) => a.q.place - b.q.place || a.i - b.i);
  const lines = [form.opening.trim()];
  for (const { q } of asked) {
    const answer = answers[q.id];
    if (answer) lines.push(...sentencesFor(q, answer));
  }
  lines.push(form.closing.trim());
  return lines.filter((line) => line !== '').join(' ');
}

/** WhatsApp with the message already written. */
export function bookingWhatsAppUrl(
  form: Pick<BookingForm, 'whatsapp'>,
  settings: { shop_whatsapp_number?: string | null; expert_whatsapp_url?: string | null },
  message: string
): string {
  const base =
    whatsAppUrl(form.whatsapp) ??
    whatsAppChatUrl(settings.shop_whatsapp_number) ??
    whatsAppUrl(settings.expert_whatsapp_url ?? '') ??
    `https://wa.me/${DEFAULT_FALLBACK_WHATSAPP}`;
  return `${base}${base.includes('?') ? '&' : '?'}text=${encodeURIComponent(message)}`;
}
