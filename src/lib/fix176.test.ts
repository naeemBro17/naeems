import { describe, expect, it } from 'vitest';
import { bookingFormProblem, cleanBookingForm } from '../components/admin/BookingQuestionsPanel';
import { firstOrderMin } from './firstOrder';
import {
  bookingMessage,
  bookingWhatsAppUrl,
  defaultBookingForm,
  joinBangla,
  parseBookingForm,
  stopsHere,
  type BookingAnswers,
} from './bookingQuestions';

const pick = (...ids: string[]) => ({ picked: ids, text: '' });

const GOOD: BookingAnswers = {
  problem: { picked: ['problem-1', 'problem-4'], text: '' },
  'skin-type': pick('skin-type-1'),
  age: pick('age-2'),
  'basic-budget': pick('basic-budget-2'),
  'sunscreen-budget': pick('sunscreen-budget-2'),
  'sunscreen-days': pick('sunscreen-days-2'),
  education: pick('education-3'),
  married: pick('married-2'),
};

describe('Fix 176: the booking message', () => {
  const form = defaultBookingForm();

  it('is the approved text, in the approved order', () => {
    expect(bookingMessage(form, GOOD)).toBe(
      'আসসালামু আলাইকুম। একটা স্কিন কনসালটেশন নিতে চাই। আমার বয়স 18 থেকে 24। স্কিন টাইপ অয়েলি। সমস্যা হলো ব্রণ আর মেছতা। বেসিক স্কিনকেয়ারের বাজেট ৳2,500 থেকে 4,000। সানস্ক্রিনের বাজেট ৳1,400 থেকে 2,000। 50ml সানস্ক্রিন যায় 30 থেকে 50 দিন। পড়াশোনা অনার্স। আমি অবিবাহিত। সাথে আমার ছবি দিচ্ছি।'
    );
  });

  it('says what was agreed after a stop, leaves a quiet answer out, adds own words', () => {
    const text = bookingMessage(form, {
      ...GOOD,
      problem: { picked: [], text: '  চুলকায়।  রাতে ' },
      'skin-type': pick('skin-type-6'),
      'basic-budget': pick('basic-budget-1'),
      'sunscreen-days': pick('sunscreen-days-4'),
      education: pick('education-5'),
    });
    expect(text).toContain('আরও বলতে চাই: চুলকায়। রাতে।');
    expect(text).not.toContain('সমস্যা হলো');
    expect(text).toContain('স্কিন টাইপ জানি না।');
    expect(text).toContain('বেসিক স্কিনকেয়ারে ৳2,500 খরচ করতে রাজি।');
    expect(text).toContain('এতদিন সানস্ক্রিন লাগাতাম না, এখন থেকে নিয়ম মেনে লাগাব।');
    expect(text).not.toContain('পড়াশোনা');
  });

  it('a question of his own joins by itself; one switched off does not', () => {
    const own = defaultBookingForm();
    own.questions.push({
      ...own.questions[1],
      id: 'sleep',
      text: 'ঘুম কত ঘণ্টা?',
      sentence: 'আমার ঘুম হয় {answer}',
      place: 100,
      options: [{ id: 's1', label: '৬ ঘণ্টা', stop: false, say: '', quiet: false }],
    });
    own.questions[7].active = false;
    const text = bookingMessage(own, { ...GOOD, sleep: pick('s1') });
    expect(text).toContain('আমার ঘুম হয় ৬ ঘণ্টা। সাথে আমার ছবি দিচ্ছি।');
    expect(text).not.toContain('অবিবাহিত');
  });

  it('stops only on the marked answers', () => {
    const budget = form.questions[3];
    expect(stopsHere(budget, pick('basic-budget-1'))).toBe(true);
    expect(stopsHere(budget, pick('basic-budget-2'))).toBe(false);
    expect(stopsHere({ ...budget, gate_title: '', gate_text: '' }, pick('basic-budget-1'))).toBe(false);
  });

  it('joins in Bangla', () => {
    expect(joinBangla(['ক'])).toBe('ক');
    expect(joinBangla(['ক', 'খ', 'গ'])).toBe('ক, খ আর গ');
  });
});

describe('Fix 176: the saved questions', () => {
  it('nothing, broken text or no question that is on = the defaults', () => {
    for (const raw of [undefined, null, '', '{', '[]', '{"questions":[]}', '{"questions":[{"id":"a","text":"b","options":[]}]}']) {
      expect(parseBookingForm(raw).questions).toHaveLength(8);
    }
    const off = defaultBookingForm();
    off.questions.forEach((q) => (q.active = false));
    expect(parseBookingForm(JSON.stringify(off)).questions.every((q) => q.active)).toBe(true);
  });

  it('comes back exactly as saved', () => {
    const form = cleanBookingForm(defaultBookingForm());
    expect(parseBookingForm(JSON.stringify(form))).toEqual(form);
    expect(bookingFormProblem(form)).toBeNull();
  });

  it('tells what is wrong before saving', () => {
    const form = defaultBookingForm();
    form.questions[1].text = ' ';
    expect(bookingFormProblem(form)).toBe('Question 2 has no question written.');
    const few = defaultBookingForm();
    few.questions[7].options = few.questions[7].options.slice(0, 1);
    expect(bookingFormProblem(few)).toContain('at least two answers');
    const mute = defaultBookingForm();
    mute.questions[2].options[0].stop = true;
    expect(bookingFormProblem(mute)).toContain('no words for the stop screen');
  });
});

describe('Fix 176: WhatsApp', () => {
  it("his own number first, then the shop's, then the built-in one", () => {
    const shop = { shop_whatsapp_number: '01711111111', expert_whatsapp_url: '' };
    expect(bookingWhatsAppUrl({ whatsapp: '01822222222' }, shop, 'হাই')).toBe(`https://wa.me/8801822222222?text=${encodeURIComponent('হাই')}`);
    expect(bookingWhatsAppUrl({ whatsapp: '' }, shop, 'a b')).toBe('https://wa.me/8801711111111?text=a%20b');
    expect(bookingWhatsAppUrl({ whatsapp: '' }, { shop_whatsapp_number: '', expert_whatsapp_url: '' }, 'a')).toBe('https://wa.me/8801560040012?text=a');
  });
});

describe('Fix 176: the first order has one discount', () => {
  it('reads the smallest order like the database does', () => {
    expect(firstOrderMin('2000')).toBe(2000);
    for (const raw of [undefined, null, '', '0', '-5', '12.5', 'abc', '99999999']) expect(firstOrderMin(raw)).toBe(1500);
  });
});
