import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { useNavigate } from 'react-router-dom';
import { useProducts } from '../contexts/ProductContext';
import { useAppNavigate } from '../hooks/useAppNavigate';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { BookingOrb, CALM_ORB, type OrbLook } from '../components/booking/BookingOrb';
import {
  BOOKING_TEXT_MAX,
  bookingMessage,
  bookingWhatsAppUrl,
  parseBookingForm,
  stopsHere,
  type BookingAnswer,
  type BookingAnswers,
  type BookingForm,
  type BookingQuestion,
} from '../lib/bookingQuestions';
import { endFlight, flightWaiting, landFlight } from '../lib/orbFlight';
import { orbSound, wakeOrbSound } from '../lib/orbSound';
import { navigateBack, prefersReducedMotion } from '../lib/viewTransition';
import '../styles/fix176-booking.css';

/* Fix 176: /book. The Orb says hello, asks one question at a time, notes
   each answer, writes the message for the customer and opens WhatsApp with
   it. Naeem chose every pause: things happen one after another, never all
   at once with the tap. Nothing is saved anywhere; the answers leave only
   in the message the customer sends. */

type Screen =
  | { kind: 'empty' }
  | { kind: 'line'; text: string; dots: boolean }
  | { kind: 'ask'; index: number; back: boolean }
  | { kind: 'gate'; index: number; back: boolean }
  | { kind: 'bye'; index: number }
  | { kind: 'jobs'; ready: number }
  | { kind: 'done'; message: string };

type Wait = (ms: number) => Promise<void>;

/** Thrown inside a running scene when the page closed or a newer scene began. */
const STOPPED = Symbol('stopped');

/** Milliseconds, in the order they happen. */
const TIME = {
  land: 720,
  hello: 2100,
  beforeBlink: 500,
  arrange: 1650,
  beforeBlink2: 450,
  almost: 1300,
  letsGo: 1150,
  lookAfterTap: 280,
  answerPause: 900,
  nextPause: 260,
  note: 1650,
  job: 1500,
  /** Writing takes longer than sorting (Naeem, 1 Jan 2027). */
  writeJob: 3500,
  jobGap: 260,
  word: 48,
} as const;

const NO_ANSWER: BookingAnswer = { picked: [], text: '' };

function BackIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M19 12H5M11 6l-6 6 6 6" />
    </svg>
  );
}

function TickIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M5 12.5l4.5 4.5L19 7.5" />
    </svg>
  );
}

/** What the three ticks at the end say; the middle one only names the skin
 *  problem and the budget while those questions are still asked. */
function jobLines(form: BookingForm): readonly (readonly [doing: string, done: string])[] {
  const asked = (id: string) => form.questions.some((q) => q.active && q.id === id);
  const both = asked('problem') && (asked('basic-budget') || asked('sunscreen-budget'));
  return [
    ['উত্তরগুলো গুছিয়ে নিচ্ছি', 'উত্তরগুলো গোছানো হলো'],
    both
      ? ['স্কিনের সমস্যা আর বাজেট সাজাচ্ছি', 'সমস্যা আর বাজেট সাজানো হলো']
      : ['সব তথ্য সাজাচ্ছি', 'সব তথ্য সাজানো হলো'],
    ['আপনার হয়ে মেসেজটা লিখছি', 'মেসেজটা লেখা হলো'],
  ];
}

export function BookingPage() {
  useDocumentTitle("Book an appointment | NAEEM'S");
  const { settings, isLoading } = useProducts();
  const navigate = useNavigate();
  const go = useAppNavigate();

  const saved = useMemo(() => parseBookingForm(settings.booking_form), [settings.booking_form]);
  const latest = useRef(saved);
  latest.current = saved;
  const loading = useRef(isLoading);
  loading.current = isLoading;
  // The questions are fixed once the first one shows: a late settings load
  // must not change them under the customer's finger.
  const [form, setForm] = useState<BookingForm>(saved);
  const asked = useMemo<BookingQuestion[]>(() => form.questions.filter((q) => q.active), [form]);

  const [screen, setScreen] = useState<Screen>({ kind: 'empty' });
  const [leaving, setLeaving] = useState<'' | 'out' | 'back'>('');
  const [stage, setStage] = useState<'' | 'hello' | 'cook'>('');
  const [orb, setOrb] = useState<OrbLook>(() => ({ ...CALM_ORB, hidden: true }));
  const [answers, setAnswers] = useState<BookingAnswers>({});
  const answersRef = useRef<BookingAnswers>({});

  const orbRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const scene = useRef(0);
  const busy = useRef(true);
  const lookTimer = useRef(0);
  const calm = useRef(prefersReducedMotion());

  const mood = useCallback((patch: Partial<OrbLook>) => setOrb((now) => ({ ...now, ...patch })), []);

  /** Runs one scene; a newer one (or leaving the page) ends it quietly. */
  const play = useCallback((job: (wait: Wait) => Promise<void>) => {
    scene.current += 1;
    const mine = scene.current;
    const wait: Wait = (ms) =>
      new Promise((resolve, reject) => {
        window.setTimeout(() => (scene.current === mine ? resolve() : reject(STOPPED)), ms);
      });
    job(wait).catch((reason: unknown) => {
      if (reason !== STOPPED) console.error('Booking scene failed:', reason);
    });
  }, []);

  const bodyMove = useCallback((frames: Keyframe[], duration: number) => {
    if (calm.current) return;
    orbRef.current?.querySelector('.bk-body')?.animate(frames, { duration, easing: 'ease' });
  }, []);

  /** One blink of the open eyes. With its sound only while the Orb is free. */
  const blink = useCallback((withSound: boolean) => {
    if (!calm.current) {
      orbRef.current
        ?.querySelector('.bk-open')
        ?.animate([{ transform: 'none' }, { transform: 'scaleY(.07)', offset: 0.45 }, { transform: 'none' }], { duration: 240 });
    }
    if (withSound) orbSound.blink();
  }, []);

  /* ------------------------------------------------------------ scenes */

  const showQuestion = useCallback(
    (index: number, back = false) => {
      window.clearTimeout(lookTimer.current);
      setStage('');
      setLeaving('');
      mood({ thinking: false, happy: false, x: 0, y: 1.5 });
      setScreen({ kind: 'ask', index, back });
      busy.current = false;
      if (!back && index > 0) orbSound.say();
    },
    [mood]
  );

  /** On a slow line the shop's own questions may still be on their way:
   *  they get up to 4 more seconds, then the first eight are used. */
  const firstQuestion = useCallback(
    async (wait: Wait) => {
      for (let i = 0; i < 40 && loading.current; i += 1) await wait(100);
      setForm(latest.current);
      showQuestion(0);
    },
    [showQuestion]
  );

  const hello = useCallback(
    () =>
      play(async (wait) => {
        busy.current = true;
        if (calm.current) {
          endFlight();
          mood({ hidden: false });
          await firstQuestion(wait);
          return;
        }
        if (flightWaiting() && orbRef.current) {
          await landFlight(orbRef.current.getBoundingClientRect());
          mood({ hidden: false, waking: true });
          // Both are in the same place for a moment, so there is no gap.
          await wait(60);
          endFlight();
        } else {
          mood({ hidden: false, waking: true, dropping: true });
        }
        setStage('hello');
        await wait(330);
        orbSound.blink();
        await wait(TIME.land - 330);
        mood({ waking: false, dropping: false, happy: true });
        orbSound.say();
        setScreen({ kind: 'line', text: 'হাই! আমি আপনাকে হেল্প করব', dots: true });
        await wait(TIME.hello);
        mood({ happy: false });
        setScreen({ kind: 'line', text: 'প্রশ্নগুলো গুছিয়ে নিই', dots: true });
        await wait(TIME.beforeBlink);
        blink(true);
        await wait(TIME.arrange);
        setScreen({ kind: 'line', text: 'প্রায় শেষ', dots: true });
        await wait(TIME.beforeBlink2);
        blink(true);
        await wait(TIME.almost);
        mood({ happy: true });
        orbSound.say();
        setScreen({ kind: 'line', text: 'চলুন', dots: false });
        await wait(TIME.letsGo);
        mood({ happy: false });
        setLeaving('out');
        await wait(420);
        setStage('');
        setScreen({ kind: 'empty' });
        await wait(380);
        await firstQuestion(wait);
      }),
    [blink, firstQuestion, mood, play]
  );

  useEffect(() => {
    hello();
    const wake = () => wakeOrbSound();
    window.addEventListener('pointerdown', wake, { passive: true });
    return () => {
      scene.current += 1;
      window.clearTimeout(lookTimer.current);
      window.removeEventListener('pointerdown', wake);
      endFlight();
    };
    // Once, when the page opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** The Orb looks at what was tapped a moment later, without a sound; quick
   *  taps count as one look. */
  const lookAt = useCallback(
    (el: HTMLElement) => {
      window.clearTimeout(lookTimer.current);
      lookTimer.current = window.setTimeout(() => {
        const box = orbRef.current?.getBoundingClientRect();
        if (!box || !el.isConnected) return;
        const at = el.getBoundingClientRect();
        const x = (at.left + at.width / 2 - box.left - box.width / 2) / 22;
        mood({ x: Math.max(-5, Math.min(5, x)), y: 4 });
        blink(false);
      }, TIME.lookAfterTap);
    },
    [blink, mood]
  );

  /** The chosen answers fly into the Orb. */
  const sendAnswers = useCallback(
    async (wait: Wait) => {
      orbSound.send();
      const chosen = Array.from(contentRef.current?.querySelectorAll<HTMLElement>('[aria-pressed="true"]') ?? []);
      const target = orbRef.current?.getBoundingClientRect();
      setLeaving('out');
      if (calm.current || !target || chosen.length === 0) {
        await wait(300);
        return;
      }
      chosen.forEach((el, i) => {
        const at = el.getBoundingClientRect();
        const copy = el.cloneNode(true) as HTMLElement;
        copy.classList.add('bk-sent');
        copy.setAttribute('aria-hidden', 'true');
        Object.assign(copy.style, { left: `${at.left}px`, top: `${at.top}px`, width: `${at.width}px`, height: `${at.height}px` });
        document.body.append(copy);
        el.style.visibility = 'hidden';
        const dx = target.left + target.width / 2 - at.left - at.width / 2;
        const dy = target.top + target.width / 2 - at.top - at.height / 2;
        const flight = copy.animate(
          [
            { transform: 'none', opacity: 1 },
            { transform: `translate(${dx * 0.25}px, ${dy * 0.45}px) scale(.8)`, opacity: 1, offset: 0.5 },
            { transform: `translate(${dx}px, ${dy}px) scale(.12)`, opacity: 0.15 },
          ],
          { duration: 480, delay: i * 45, easing: 'cubic-bezier(.5,0,.3,1)', fill: 'both' }
        );
        const remove = () => copy.remove();
        flight.finished.then(remove, remove);
      });
      await wait(480 + (chosen.length - 1) * 45);
      bodyMove(
        [
          { transform: 'none' },
          { transform: 'scale(1.1,.86)', offset: 0.3 },
          { transform: 'scale(.95,1.07) translateY(-4px)', offset: 0.6 },
          { transform: 'none' },
        ],
        500
      );
    },
    [bodyMove]
  );

  /** Blinks with the glass sound, three times, once the work is over. */
  const rest = useCallback(
    async (wait: Wait, first: number) => {
      await wait(first);
      mood({ happy: false });
      blink(true);
      await wait(3600);
      blink(true);
      await wait(4000);
      blink(true);
    },
    [blink, mood]
  );

  const writeMessage = useCallback(
    async (wait: Wait) => {
      setStage('cook');
      setLeaving('');
      mood({ thinking: true, x: 0, y: 0 });
      for (let i = 0; i < 3; i += 1) {
        setScreen({ kind: 'jobs', ready: i });
        orbSound.wait(i * 2);
        if (i < 2) {
          await wait(TIME.job);
        } else {
          await wait(TIME.writeJob / 2);
          orbSound.wait(5);
          await wait(TIME.writeJob / 2);
        }
        setScreen({ kind: 'jobs', ready: i + 1 });
        orbSound.tap();
        await wait(TIME.jobGap);
      }
      await wait(420);
      setLeaving('out');
      await wait(200);
      const message = bookingMessage(form, answersRef.current);
      window.scrollTo(0, 0);
      setStage('');
      setLeaving('');
      mood({ thinking: false, happy: true, won: true });
      orbSound.say();
      setScreen({ kind: 'done', message });
      busy.current = false;
      await wait(1300);
      mood({ won: false });
      await rest(wait, message.split(' ').length * TIME.word);
    },
    [form, mood, rest]
  );

  /** The answer is sent; the Orb notes it; the next question comes. */
  const next = useCallback(
    async (wait: Wait, index: number) => {
      await sendAnswers(wait);
      window.scrollTo(0, 0);
      if (index + 1 >= asked.length) {
        await writeMessage(wait);
        return;
      }
      setLeaving('');
      mood({ thinking: true, x: 0, y: 0 });
      setScreen({ kind: 'line', text: asked[index].wait, dots: true });
      orbSound.wait(index);
      await wait(TIME.note);
      showQuestion(index + 1);
    },
    [asked, mood, sendAnswers, showQuestion, writeMessage]
  );

  /* -------------------------------------------------------------- taps */

  const setAnswer = (id: string, answer: BookingAnswer) => {
    answersRef.current = { ...answersRef.current, [id]: answer };
    setAnswers(answersRef.current);
  };

  const afterAnswer = async (wait: Wait, index: number) => {
    const q = asked[index];
    if (!stopsHere(q, answersRef.current[q.id] ?? NO_ANSWER)) {
      await next(wait, index);
      return;
    }
    await sendAnswers(wait);
    await wait(260);
    window.scrollTo(0, 0);
    setLeaving('');
    mood({ x: 0, y: 1.5 });
    orbSound.say();
    setScreen({ kind: 'gate', index, back: false });
    busy.current = false;
  };

  const pickOne = (index: number, optionId: string, el: HTMLElement) => {
    if (busy.current) return;
    busy.current = true;
    setAnswer(asked[index].id, { picked: [optionId], text: '' });
    orbSound.tap();
    lookAt(el);
    play(async (wait) => {
      await wait(TIME.answerPause);
      await afterAnswer(wait, index);
    });
  };

  const toggle = (index: number, optionId: string, el: HTMLElement) => {
    if (busy.current) return;
    const q = asked[index];
    const now = answersRef.current[q.id] ?? NO_ANSWER;
    const has = now.picked.includes(optionId);
    setAnswer(q.id, { ...now, picked: has ? now.picked.filter((id) => id !== optionId) : [...now.picked, optionId] });
    orbSound.tap();
    lookAt(el);
  };

  const nextTapped = (index: number) => {
    if (busy.current) return;
    busy.current = true;
    window.clearTimeout(lookTimer.current);
    orbSound.tap();
    play(async (wait) => {
      await wait(TIME.nextPause);
      await afterAnswer(wait, index);
    });
  };

  const gateYes = (index: number, el: HTMLElement) => {
    if (busy.current) return;
    busy.current = true;
    orbSound.tap();
    lookAt(el);
    play(async (wait) => {
      await wait(760);
      await next(wait, index);
    });
  };

  const gateNo = (index: number) => {
    if (busy.current) return;
    busy.current = true;
    orbSound.tap();
    play(async (wait) => {
      setLeaving('out');
      await wait(200);
      window.scrollTo(0, 0);
      setLeaving('');
      mood({ happy: true, x: 0, y: 0 });
      orbSound.say();
      setScreen({ kind: 'bye', index });
      busy.current = false;
      await rest(wait, 1600);
    });
  };

  /** Slides back to an earlier screen, without the waits. */
  const slideBack = (show: () => void) => {
    busy.current = true;
    play(async (wait) => {
      setLeaving('back');
      await wait(200);
      window.scrollTo(0, 0);
      show();
    });
  };

  const backToGate = (index: number) => {
    if (busy.current) return;
    orbSound.tap();
    slideBack(() => {
      setLeaving('');
      mood({ happy: false, x: 0, y: 1.5 });
      setScreen({ kind: 'gate', index, back: true });
      busy.current = false;
    });
  };

  const goBack = () => {
    if (screen.kind === 'gate' && !busy.current) {
      slideBack(() => showQuestion(screen.index, true));
      return;
    }
    if (screen.kind === 'ask' && screen.index > 0) {
      if (!busy.current) slideBack(() => showQuestion(screen.index - 1, true));
      return;
    }
    navigateBack(navigate);
  };

  const copyMessage = (message: string) => {
    // The message is already in the link; the copy is for a phone where
    // WhatsApp opens without it.
    navigator.clipboard?.writeText(message).catch(() => undefined);
  };

  /* ------------------------------------------------------------ screen */

  const at = screen.kind === 'ask' || screen.kind === 'gate' ? screen.index : null;
  const motion = leaving === 'out' ? ' bk-out' : leaving === 'back' ? ' bk-out bk-out--back' : '';
  const enter = (back: boolean) => (leaving !== '' ? motion : back ? ' bk-in bk-in--back' : ' bk-in');
  const jobs = jobLines(form);

  return (
    <main className="bk" lang="bn" data-testid="booking-page">
      <div className={`bk-top${at === null ? ' bk-top--quiet' : ''}`}>
        <button type="button" className="bk-back" onClick={goBack} aria-label="পিছনে" tabIndex={at === null ? -1 : 0}>
          <BackIcon />
        </button>
        <div className="bk-steps" aria-hidden="true">
          {asked.map((q, i) => (
            <i key={q.id} className={at !== null && i <= at ? 'bk-on' : ''} />
          ))}
        </div>
      </div>

      <div className={`bk-stage${stage !== '' ? ` bk-stage--${stage}` : ''}`}>
        <BookingOrb ref={orbRef} look={orb} />
        <div aria-live="polite">
          {screen.kind === 'line' && (
            <p key={screen.text} className={`bk-line${leaving === 'out' ? ' bk-out' : ' bk-rise'}`}>
              <span>
                {screen.text}
                {screen.dots ? '…' : ''}
              </span>
            </p>
          )}
          {screen.kind === 'ask' && (
            <div key={`q-${screen.index}`} className={enter(screen.back)}>
              <h1 className="bk-title">{asked[screen.index].text}</h1>
              {asked[screen.index].hint.trim() !== '' && <p className="bk-hint">{asked[screen.index].hint}</p>}
            </div>
          )}
          {screen.kind === 'gate' && (
            <div key={`g-${screen.index}`} className={enter(screen.back)}>
              <h1 className="bk-title">{asked[screen.index].gate_title || asked[screen.index].text}</h1>
              <p className="bk-say">{asked[screen.index].gate_text}</p>
            </div>
          )}
          {screen.kind === 'bye' && (
            <div className={enter(false)}>
              <h1 className="bk-title">সত্যি বলে দেওয়ার জন্য ধন্যবাদ 🧡</h1>
              <p className="bk-say">
                এখন কনসালটেশন নিলে আপনার লাভ হবে না, তাই শুধু শুধু সময় নষ্ট করাব না। যখন রেডি হবেন, আবার আসবেন। ততদিন চাইলে শপ
                থেকে নিজেই একটা একটা করে শুরু করতে পারেন।
              </p>
            </div>
          )}
          {screen.kind === 'jobs' && (
            <ol className={`bk-jobs${leaving === 'out' ? ' bk-out' : ''}`}>
              {jobs.map(([doing, done], i) => (
                <li key={doing} className={i < screen.ready ? 'bk-ok' : i === screen.ready ? 'bk-now' : ''}>
                  <i>
                    <TickIcon />
                  </i>
                  <span>{i < screen.ready ? done : `${doing}…`}</span>
                </li>
              ))}
            </ol>
          )}
          {screen.kind === 'done' && (
            <div className="bk-in">
              <h1 className="bk-title">আপনার মেসেজ রেডি</h1>
            </div>
          )}
        </div>
      </div>

      <div ref={contentRef}>
        {screen.kind === 'ask' && (
          <div key={`a-${screen.index}`} className={enter(screen.back)}>
            <Answers
              question={asked[screen.index]}
              answer={answers[asked[screen.index].id] ?? NO_ANSWER}
              onPick={(id, el) => (asked[screen.index].many ? toggle(screen.index, id, el) : pickOne(screen.index, id, el))}
              onText={(text) => {
                const id = asked[screen.index].id;
                setAnswer(id, { ...(answersRef.current[id] ?? NO_ANSWER), text });
              }}
              onNext={() => nextTapped(screen.index)}
            />
          </div>
        )}
        {screen.kind === 'gate' && (
          <div key={`b-${screen.index}`} className={enter(screen.back)}>
            <button type="button" className="bk-btn" onClick={(e) => gateYes(screen.index, e.currentTarget)}>
              {asked[screen.index].gate_yes || 'ঠিক আছে'}
            </button>
            <button type="button" className="bk-plain" onClick={() => gateNo(screen.index)}>
              {asked[screen.index].gate_no || 'না'}
            </button>
          </div>
        )}
        {screen.kind === 'bye' && (
          <div className={enter(false)}>
            <button type="button" className="bk-btn" onClick={() => go('/shop')}>
              শপ ঘুরে দেখুন
            </button>
            <button type="button" className="bk-plain" onClick={() => backToGate(screen.index)}>
              মত বদলেছি, ফিরে যাই
            </button>
          </div>
        )}
        {screen.kind === 'done' && (
          <Message
            message={screen.message}
            href={bookingWhatsAppUrl(form, settings, screen.message)}
            onSend={() => {
              orbSound.tap();
              copyMessage(screen.message);
            }}
            onShop={() => go('/shop')}
          />
        )}
      </div>
    </main>
  );
}

function Answers({
  question,
  answer,
  onPick,
  onText,
  onNext,
}: {
  question: BookingQuestion;
  answer: BookingAnswer;
  onPick: (optionId: string, el: HTMLElement) => void;
  onText: (text: string) => void;
  onNext: () => void;
}) {
  const order = (i: number): CSSProperties => ({ '--bk-i': i }) as CSSProperties;
  if (!question.many) {
    return (
      <div className="bk-list" role="group" aria-label={question.text}>
        {question.options.map((o, i) => (
          <button
            key={o.id}
            type="button"
            className="bk-row"
            style={order(i)}
            aria-pressed={answer.picked.includes(o.id)}
            onClick={(e) => onPick(o.id, e.currentTarget)}
          >
            {o.label}
          </button>
        ))}
      </div>
    );
  }
  const empty = answer.picked.length === 0 && (!question.allow_text || answer.text.trim() === '');
  return (
    <>
      <div className="bk-pills" role="group" aria-label={question.text}>
        {question.options.map((o, i) => (
          <button
            key={o.id}
            type="button"
            className="bk-pill"
            style={order(i)}
            aria-pressed={answer.picked.includes(o.id)}
            onClick={(e) => onPick(o.id, e.currentTarget)}
          >
            {o.label}
          </button>
        ))}
      </div>
      {question.allow_text && (
        <textarea
          className="bk-more"
          rows={1}
          maxLength={BOOKING_TEXT_MAX}
          value={answer.text}
          placeholder="আর কিছু বলতে চান? (না লিখলেও হবে)"
          aria-label="আর কিছু বলতে চান?"
          onChange={(e) => {
            onText(e.target.value);
            e.target.style.height = 'auto';
            e.target.style.height = `${e.target.scrollHeight + 2}px`;
          }}
        />
      )}
      <button type="button" className="bk-btn bk-next" disabled={empty} onClick={onNext}>
        পরের প্রশ্ন
      </button>
    </>
  );
}

function Message({ message, href, onSend, onShop }: { message: string; href: string; onSend: () => void; onShop: () => void }) {
  const words = message.split(' ');
  return (
    <div>
      <p className="bk-msg" aria-label={message}>
        {words.map((word, i) => (
          <span key={i} className="bk-word" style={{ '--bk-i': i } as CSSProperties} aria-hidden="true">
            {word}{' '}
          </span>
        ))}
      </p>
      <div className="bk-late" style={{ '--bk-wait': `${words.length * TIME.word}ms` } as CSSProperties}>
        <ol className="bk-how">
          <li>
            <b>1</b>
            <span>নিচের বাটনে চাপুন, মেসেজ কপি হয়ে WhatsApp খুলবে</span>
          </li>
          <li>
            <b>2</b>
            <span>মেসেজটা পাঠিয়ে সাথে মুখের 2-3টা ক্লিয়ার ছবি দিন</span>
          </li>
        </ol>
        <a className="bk-btn bk-go" href={href} target="_blank" rel="noopener noreferrer" onClick={onSend}>
          কপি করে WhatsApp খুলুন
        </a>
        <p className="bk-tip">দিনের আলোয়, মেকআপ ছাড়া তুললে ভালো বোঝা যায়</p>
        <button type="button" className="bk-plain" onClick={onShop}>
          শপ ঘুরে দেখুন
        </button>
      </div>
    </div>
  );
}
