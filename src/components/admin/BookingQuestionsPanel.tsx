import { useEffect, useState } from 'react';
import { useProducts } from '../../contexts/ProductContext';
import {
  BOOKING_LABEL_MAX,
  BOOKING_QUESTIONS_MAX,
  DEFAULT_WAIT,
  bookingMessage,
  defaultBookingForm,
  parseBookingForm,
  type BookingAnswers,
  type BookingForm,
  type BookingOption,
  type BookingQuestion,
} from '../../lib/bookingQuestions';
import { ConfirmDialog } from '../shared/ConfirmDialog';
import { Switch } from '../shared/Switch';
import { SaveRow, useSaveKey } from './useSaveKey';
import '../../styles/batch71-admin.css';
import '../../styles/fix176-admin.css';

function newId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}${Math.floor(Math.random() * 1000).toString(36)}`;
}

function move<T>(list: readonly T[], index: number, by: -1 | 1): T[] {
  const next = [...list];
  const to = index + by;
  if (to < 0 || to >= next.length) return next;
  const [item] = next.splice(index, 1);
  next.splice(to, 0, item);
  return next;
}

const blankOption = (): BookingOption => ({ id: newId('o'), label: '', stop: false, say: '', quiet: false });

function blankQuestion(): BookingQuestion {
  return {
    id: newId('q'),
    text: '',
    hint: '',
    many: false,
    allow_text: false,
    options: [blankOption(), blankOption()],
    sentence: '',
    wait: DEFAULT_WAIT,
    gate_title: '',
    gate_text: '',
    gate_yes: '',
    gate_no: '',
    active: true,
    place: 100,
  };
}

/** What stops a save, in words Naeem can act on; null = fine. */
export function bookingFormProblem(form: BookingForm): string | null {
  if (!form.questions.some((q) => q.active)) return 'Keep at least one question on.';
  for (const [i, q] of form.questions.entries()) {
    const name = q.text.trim() === '' ? `Question ${i + 1}` : `"${q.text.trim()}"`;
    if (q.text.trim() === '') return `${name} has no question written.`;
    if (q.options.filter((o) => o.label.trim() !== '').length < 2) return `${name} needs at least two answers.`;
    const stops = q.options.some((o) => o.stop && o.label.trim() !== '');
    if (stops && q.gate_title.trim() === '' && q.gate_text.trim() === '') return `${name} has an answer that stops, but no words for the stop screen.`;
  }
  return null;
}

/** Trims everything and drops empty answers. */
export function cleanBookingForm(form: BookingForm): BookingForm {
  return {
    whatsapp: form.whatsapp.trim(),
    opening: form.opening.trim(),
    closing: form.closing.trim(),
    questions: form.questions.map((q) => ({
      ...q,
      text: q.text.trim(),
      hint: q.hint.trim(),
      allow_text: q.many && q.allow_text,
      sentence: q.sentence.trim(),
      wait: q.wait.trim() || DEFAULT_WAIT,
      gate_title: q.gate_title.trim(),
      gate_text: q.gate_text.trim(),
      gate_yes: q.gate_yes.trim(),
      gate_no: q.gate_no.trim(),
      options: q.options.filter((o) => o.label.trim() !== '').map((o) => ({ ...o, label: o.label.trim(), say: o.say.trim() })),
    })),
  };
}

/** An example message: the first answer of every question. */
function exampleMessage(form: BookingForm): string {
  const clean = cleanBookingForm(form);
  const answers: BookingAnswers = {};
  for (const q of clean.questions) {
    const first = q.options.find((o) => !o.stop && !o.quiet) ?? q.options[0];
    if (first) answers[q.id] = { picked: [first.id], text: '' };
  }
  return bookingMessage(clean, answers);
}

/**
 * Fix 176: Admin → Banner, Expert page, Texts → Booking questions. What the
 * Orb asks on /book, what each answer writes in the WhatsApp message, and
 * which answers stop to explain first. Saved as one JSON setting.
 */
export function BookingQuestionsPanel() {
  const { settings } = useProducts();
  const save = useSaveKey();
  const saved = settings.booking_form ?? '';
  const [form, setForm] = useState<BookingForm>(() => parseBookingForm(saved));
  const [openId, setOpenId] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [deleteAt, setDeleteAt] = useState<number | null>(null);
  const [confirmDefaults, setConfirmDefaults] = useState(false);

  useEffect(() => {
    if (!dirty) setForm(parseBookingForm(saved));
  }, [saved, dirty]);

  const edit = (next: BookingForm) => {
    setForm(next);
    setDirty(true);
    setProblem(null);
  };
  const setQuestions = (questions: BookingQuestion[]) => edit({ ...form, questions });
  const update = (index: number, patch: Partial<BookingQuestion>) =>
    setQuestions(form.questions.map((q, i) => (i === index ? { ...q, ...patch } : q)));

  const handleSave = async () => {
    const wrong = bookingFormProblem(form);
    if (wrong !== null) {
      setProblem(wrong);
      return;
    }
    setBusy(true);
    if (await save('booking_form', JSON.stringify(cleanBookingForm(form)))) setDirty(false);
    setBusy(false);
  };

  const asked = form.questions.filter((q) => q.active).length;

  return (
    <div className="admin-panel" data-testid="booking-questions-panel">
      <h3 className="admin-panel__title">Booking questions</h3>
      <p className="admin-panel__description">
        What the Orb asks after &quot;Book Appointment&quot;. The answers go into a WhatsApp message; nothing is saved in the shop. {asked}{' '}
        {asked === 1 ? 'question is' : 'questions are'} on now. More than 8 makes people leave halfway.
      </p>

      <ol className="b71a-list">
        {form.questions.map((q, index) => (
          <li key={q.id} className={`b71a-item${q.id === openId ? ' b71a-item--on' : ''}`}>
            <div className="bqa-head">
              <button
                type="button"
                className="bqa-open"
                aria-expanded={q.id === openId}
                onClick={() => setOpenId(q.id === openId ? null : q.id)}
              >
                <b>{index + 1}.</b> {q.text.trim() === '' ? 'New question' : q.text}
              </button>
              <Switch checked={q.active} onChange={(active) => update(index, { active })} label={`Ask question ${index + 1}`} />
            </div>
            {q.id === openId && (
              <QuestionFields
                question={q}
                first={index === 0}
                last={index === form.questions.length - 1}
                onChange={(patch) => update(index, patch)}
                onMove={(by) => setQuestions(move(form.questions, index, by))}
                onDelete={() => setDeleteAt(index)}
              />
            )}
          </li>
        ))}
      </ol>

      <div className="b71a-actions">
        <button
          type="button"
          className="button button--secondary"
          disabled={form.questions.length >= BOOKING_QUESTIONS_MAX}
          onClick={() => {
            const added = blankQuestion();
            setQuestions([...form.questions, added]);
            setOpenId(added.id);
          }}
        >
          Add question
        </button>
        <button type="button" className="button button--secondary" onClick={() => setConfirmDefaults(true)}>
          Use the first 8 questions
        </button>
      </div>

      <h4 className="bqa-sub">The message</h4>
      <label className="bqa-field">
        Starts with
        <textarea className="form-input form-textarea" rows={2} value={form.opening} onChange={(e) => edit({ ...form, opening: e.target.value })} />
      </label>
      <label className="bqa-field">
        Ends with
        <input className="form-input" value={form.closing} onChange={(e) => edit({ ...form, closing: e.target.value })} />
      </label>
      <label className="bqa-field">
        WhatsApp number
        <input
          className="form-input"
          inputMode="tel"
          value={form.whatsapp}
          placeholder="Empty = the shop's WhatsApp number"
          onChange={(e) => edit({ ...form, whatsapp: e.target.value })}
        />
      </label>
      <div className="b71a-preview" aria-label="Example message">
        <small className="bqa-small">Example, with the first answers</small>
        <p className="bqa-example" lang="bn">
          {exampleMessage(form)}
        </p>
      </div>

      {problem !== null && (
        <p className="form-error" role="alert">
          {problem}
        </p>
      )}
      <SaveRow busy={busy} dirty={dirty} onSave={() => void handleSave()} />

      <ConfirmDialog
        isOpen={deleteAt !== null}
        title="Delete this question?"
        message={deleteAt !== null ? form.questions[deleteAt]?.text || 'This empty question' : ''}
        onConfirm={() => {
          if (deleteAt !== null) setQuestions(form.questions.filter((_, i) => i !== deleteAt));
          setDeleteAt(null);
        }}
        onClose={() => setDeleteAt(null)}
      />
      <ConfirmDialog
        isOpen={confirmDefaults}
        title="Use the first 8 questions?"
        message="Your own changes here are replaced by the questions this page started with. Press Save after to keep it."
        confirmLabel="Use them"
        onConfirm={() => {
          edit({ ...defaultBookingForm(), whatsapp: form.whatsapp });
          setOpenId(null);
          setConfirmDefaults(false);
        }}
        onClose={() => setConfirmDefaults(false)}
      />
    </div>
  );
}

function QuestionFields({
  question: q,
  first,
  last,
  onChange,
  onMove,
  onDelete,
}: {
  question: BookingQuestion;
  first: boolean;
  last: boolean;
  onChange: (patch: Partial<BookingQuestion>) => void;
  onMove: (by: -1 | 1) => void;
  onDelete: () => void;
}) {
  const setOption = (index: number, patch: Partial<BookingOption>) =>
    onChange({ options: q.options.map((o, i) => (i === index ? { ...o, ...patch } : o)) });
  const stops = q.options.some((o) => o.stop);
  return (
    <div className="bqa-body">
      <label className="bqa-field">
        Question
        <input className="form-input" value={q.text} onChange={(e) => onChange({ text: e.target.value })} />
      </label>
      <label className="bqa-field">
        Small line under it
        <input className="form-input" value={q.hint} placeholder="Can stay empty" onChange={(e) => onChange({ hint: e.target.value })} />
      </label>

      <div className="b71a-switch-row">
        <span>More than one answer</span>
        <Switch checked={q.many} onChange={(many) => onChange({ many })} label="More than one answer" />
      </div>
      {q.many && (
        <div className="b71a-switch-row">
          <span>A box to write in their own words</span>
          <Switch checked={q.allow_text} onChange={(allow_text) => onChange({ allow_text })} label="A box to write in their own words" />
        </div>
      )}

      <h4 className="bqa-sub">Answers</h4>
      <ol className="bqa-options">
        {q.options.map((o, i) => (
          <li key={o.id}>
            <div className="b71a-link">
              <input
                className="form-input"
                value={o.label}
                maxLength={BOOKING_LABEL_MAX}
                aria-label={`Answer ${i + 1}`}
                placeholder={`Answer ${i + 1}`}
                onChange={(e) => setOption(i, { label: e.target.value })}
              />
              <button
                type="button"
                className="button button--secondary button--small"
                disabled={q.options.length <= 2}
                onClick={() => onChange({ options: q.options.filter((_, at) => at !== i) })}
                aria-label={`Remove answer ${i + 1}`}
              >
                Remove
              </button>
            </div>
            <div className="b71a-switches">
              <label>
                <Switch checked={o.stop} onChange={(stop) => setOption(i, { stop })} label={`Stop on answer ${i + 1}`} />
                Stop here
              </label>
              <label>
                <Switch checked={o.quiet} onChange={(quiet) => setOption(i, { quiet })} label={`Leave answer ${i + 1} out of the message`} />
                Not in message
              </label>
            </div>
            {!o.quiet && (
              <input
                className="form-input"
                value={o.say}
                aria-label={`Own sentence for answer ${i + 1}`}
                placeholder="Own sentence (can stay empty)"
                onChange={(e) => setOption(i, { say: e.target.value })}
              />
            )}
          </li>
        ))}
      </ol>
      <button type="button" className="button button--secondary" onClick={() => onChange({ options: [...q.options, blankOption()] })}>
        Add answer
      </button>

      {stops && (
        <>
          <h4 className="bqa-sub">The stop screen</h4>
          <p className="form-helper">
            Shown after an answer with &quot;Stop here&quot;. If they agree, the booking goes on. Write that answer&apos;s own sentence above so the
            message says what they agreed to.
          </p>
          <label className="bqa-field">
            Title
            <input className="form-input" value={q.gate_title} onChange={(e) => onChange({ gate_title: e.target.value })} />
          </label>
          <label className="bqa-field">
            Why
            <textarea className="form-input form-textarea" rows={4} value={q.gate_text} onChange={(e) => onChange({ gate_text: e.target.value })} />
          </label>
          <div className="b71a-two">
            <label className="bqa-field">
              Yes button
              <input className="form-input" value={q.gate_yes} placeholder="ঠিক আছে" onChange={(e) => onChange({ gate_yes: e.target.value })} />
            </label>
            <label className="bqa-field">
              No button
              <input className="form-input" value={q.gate_no} placeholder="না" onChange={(e) => onChange({ gate_no: e.target.value })} />
            </label>
          </div>
        </>
      )}

      <label className="bqa-field">
        Sentence in the message
        <input
          className="form-input"
          value={q.sentence}
          placeholder="আমার ঘুম হয় {answer}।"
          onChange={(e) => onChange({ sentence: e.target.value })}
        />
      </label>
      <p className="form-helper">{'{answer}'} becomes what the customer picked.</p>
      <label className="bqa-field">
        The Orb says while noting it
        <input className="form-input" value={q.wait} onChange={(e) => onChange({ wait: e.target.value })} />
      </label>

      <div className="b71a-actions">
        <button type="button" className="button button--secondary button--small" disabled={first} onClick={() => onMove(-1)}>
          Move up
        </button>
        <button type="button" className="button button--secondary button--small" disabled={last} onClick={() => onMove(1)}>
          Move down
        </button>
        <button type="button" className="button button--secondary button--small" onClick={onDelete}>
          Delete
        </button>
      </div>
    </div>
  );
}
