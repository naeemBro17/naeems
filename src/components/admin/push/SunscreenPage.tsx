import { useState } from 'react';
import { useToast } from '../../../hooks/useToast';
import { dialogClosed } from '../../../lib/dialogClosed';
import { clockOf, nextLineId, OWN_BODY_MAX, OWN_TITLE_MAX, quarterHours, saveDaily, saveLine, type DailyLine, type OwnOverview } from '../../../lib/pushOwn';
import { ConfirmDialog } from '../../shared/ConfirmDialog';
import { Modal } from '../../shared/Modal';
import { AdminIcon } from '../ui/AdminIcon';
import { AdminPageHeader } from '../ui/AdminUi';
import { PhonePreview } from './PhonePreview';

const TIMES = quarterHours(6 * 60, 21 * 60);

/** Adding or changing one line of the reminder. */
function LineSheet({ line, onClose, onSaved }: { line: DailyLine | 'new'; onClose: () => void; onSaved: () => void }) {
  const { showToast } = useToast();
  const old = line === 'new' ? null : line;
  const [title, setTitle] = useState(old?.title ?? '');
  const [body, setBody] = useState(old?.body ?? '');
  const [saving, setSaving] = useState(false);
  const [removing, setRemoving] = useState(false);

  const write = async (t: string, b: string, done: string) => {
    setSaving(true);
    const error = await saveLine(old?.id ?? null, t, b);
    setSaving(false);
    if (removing) {
      setRemoving(false);
      await dialogClosed();
    }
    if (error) {
      showToast(error, 'error');
      return;
    }
    showToast(done);
    onSaved();
  };

  return (
    <Modal isOpen onClose={onClose} title={old ? 'Edit line' : 'Add a line'}>
      <div className="n181-sheet">
        <PhonePreview title={title} body={body} />
        <label className="n181__label" htmlFor="line-title">
          First line
          <span>
            {title.length} / {OWN_TITLE_MAX}
          </span>
        </label>
        <input id="line-title" className="form-input" type="text" maxLength={OWN_TITLE_MAX} value={title} onChange={(e) => setTitle(e.target.value)} data-testid="line-title" />
        <label className="n181__label" htmlFor="line-body">
          Second line
          <span>
            {body.length} / {OWN_BODY_MAX}
          </span>
        </label>
        <textarea id="line-body" className="form-input form-textarea" rows={2} maxLength={OWN_BODY_MAX} value={body} onChange={(e) => setBody(e.target.value)} data-testid="line-body" />
        <div className={old ? 'n181-two n181__end' : 'n181__end'}>
          {old && (
            <button type="button" className="n174-adm__test" onClick={() => setRemoving(true)} disabled={saving}>
              Delete
            </button>
          )}
          <button
            type="button"
            className="button button--primary"
            disabled={saving || title.trim() === '' || body.trim() === ''}
            onClick={() => void write(title, body, old ? 'Saved' : 'Added at the end of the list')}
            data-testid="line-save"
          >
            {saving ? <span className="spinner" aria-hidden="true" /> : 'Save'}
          </button>
        </div>
      </div>
      <ConfirmDialog isOpen={removing} title="Delete this line?" message="It will not be sent any more." onConfirm={() => write('', '', 'Deleted')} onClose={() => setRemoving(false)} />
    </Modal>
  );
}

/** Fix 181: the daily sunscreen reminder: on or off, when, and its lines. */
export function SunscreenPage({ data, onChanged, onBack }: { data: OwnOverview; onChanged: () => void; onBack: () => void }) {
  const { showToast } = useToast();
  const [open, setOpen] = useState<DailyLine | 'new' | null>(null);
  const { daily, lines } = data;
  const nextId = nextLineId(lines, daily.last_sort);
  const next = lines.find((l) => l.id === nextId);

  const save = async (change: { on?: boolean; minute?: number }) => {
    if (!(await saveDaily(change))) showToast('Could not save. Please try again.', 'error');
    onChanged();
  };

  return (
    <section aria-label="Sunscreen reminder" className="n174-adm n181" data-testid="push-sunscreen-page">
      <AdminPageHeader title="Sunscreen reminder" onBack={onBack} />
      {next && <PhonePreview title={next.title} body={next.body} />}
      <div className="n174-adm__card n181__gap">
        <div className="n174-set__row">
          <div>
            <b>{daily.on ? 'Reminder is on' : 'Reminder is off'}</b>
            <span>{daily.people === 1 ? '1 person' : `${daily.people} people`} turned it on</span>
          </div>
          <button type="button" className={`n174-switch${daily.on ? ' is-on' : ''}`} role="switch" aria-checked={daily.on} aria-label="Sunscreen reminder" onClick={() => void save({ on: !daily.on })} data-testid="daily-switch">
            <i />
          </button>
        </div>
        <div className="n174-set__row">
          <div>
            <b>Time</b>
            <span>Every day</span>
          </div>
          <select className="form-input form-select n181__time" value={daily.minute} onChange={(e) => void save({ minute: Number(e.target.value) })} aria-label="Time" data-testid="daily-time">
            {TIMES.map((m) => (
              <option key={m} value={m}>
                {clockOf(m)}
              </option>
            ))}
          </select>
        </div>
      </div>

      <h2 className="n174-adm__h">
        {lines.length} {lines.length === 1 ? 'line' : 'lines'}, one each day, then again from the start
      </h2>
      <div className="n174-adm__card">
        {lines.map((line) => (
          <button key={line.id} type="button" className="n174-set__row n181-row" onClick={() => setOpen(line)} data-testid="daily-line">
            <div>
              <b>{line.title}</b>
              <span>{line.body}</span>
            </div>
            {line.id === nextId && <em>Next</em>}
            <AdminIcon name="chevron-right" />
          </button>
        ))}
        <button type="button" className="n174-set__row n181-row n181-row--add" onClick={() => setOpen('new')} data-testid="daily-add">
          <AdminIcon name="plus" />
          <b>Add a line</b>
        </button>
      </div>
      {open && (
        <LineSheet
          key={open === 'new' ? 'new' : open.id}
          line={open}
          onClose={() => setOpen(null)}
          onSaved={() => {
            setOpen(null);
            onChanged();
          }}
        />
      )}
    </section>
  );
}
