import { useEffect, useMemo, useState } from 'react';
import { useProducts } from '../../../contexts/ProductContext';
import { usePush } from '../../../hooks/usePush';
import { useToast } from '../../../hooks/useToast';
import { dhakaToday, type BannerShop } from '../../../lib/bannerSlides';
import { fetchAdminCampaigns, type AdminCampaign } from '../../../lib/campaignsAdmin';
import { dialogClosed } from '../../../lib/dialogClosed';
import { pushKey, turnOnProblem, turnOnPush } from '../../../lib/push';
import {
  clockOf,
  dayAndMinute,
  deleteMessage,
  isSleepingTime,
  OWN_BODY_MAX,
  OWN_TITLE_MAX,
  quarterHours,
  saveMessage,
  sendAtIso,
  TARGET_LABELS,
  targetUrl,
  tryMessage,
  whenWords,
  type MessageTarget,
  type OwnMessage,
} from '../../../lib/pushOwn';
import { ConfirmDialog } from '../../shared/ConfirmDialog';
import { ProductPick } from '../banners/BannerEditor';
import { AdminPageHeader } from '../ui/AdminUi';
import { PhonePreview } from './PhonePreview';
import '../../../styles/fix174-banners.css';

const TIMES = quarterHours(0, 24 * 60 - 15);

/**
 * Fix 181: writing one message. A waiting message opens here to be changed;
 * a sent one opens as a fresh copy, so what was sent stays as it was.
 */
export function MessagePage({ from, canGet, onDone, onBack }: { from: OwnMessage | null; canGet: number; onDone: () => void; onBack: () => void }) {
  const { products, brands, categories, variantsFor } = useProducts();
  const { status } = usePush();
  const { showToast } = useToast();
  const editing = from?.state === 'waiting' ? from : null;
  const start = editing ? dayAndMinute(editing.send_at) : null;

  // Made once: a second tap on Send is the same message, never a second one.
  const [id] = useState(() => editing?.id ?? crypto.randomUUID());
  const [title, setTitle] = useState(from?.title ?? '');
  const [body, setBody] = useState(from?.body ?? '');
  const [kind, setKind] = useState<MessageTarget>(from?.target.kind ?? 'shop');
  const [targetId, setTargetId] = useState(from?.target.id ?? '');
  const [later, setLater] = useState(editing !== null);
  const [day, setDay] = useState(start?.day ?? dhakaToday());
  const [minute, setMinute] = useState(start?.minute ?? 19 * 60);
  const [campaigns, setCampaigns] = useState<AdminCampaign[]>([]);
  const [asking, setAsking] = useState<'send' | 'delete' | null>(null);
  const [trying, setTrying] = useState(false);

  useEffect(() => {
    let live = true;
    void fetchAdminCampaigns().then((r) => {
      if (live) setCampaigns(r.campaigns);
    });
    return () => {
      live = false;
    };
  }, []);

  const shop = useMemo<BannerShop>(() => ({ products, brands, categories, campaigns, variantsFor }), [products, brands, categories, campaigns, variantsFor]);
  const url = targetUrl(kind, targetId, shop);
  const sendAt = later && day !== '' ? sendAtIso(day, minute) : null;
  const options =
    kind === 'brand'
      ? brands.map((b) => ({ id: b.id, name: b.name }))
      : kind === 'category'
        ? categories.map((c) => ({ id: c.id, name: c.name }))
        : kind === 'campaign'
          ? campaigns.filter((c) => Date.parse(c.ends_at) > Date.now() || c.id === targetId).map((c) => ({ id: c.id, name: c.name }))
          : null;

  const problem =
    title.trim() === ''
      ? 'Write a title first.'
      : body.trim() === ''
        ? 'Write the message first.'
        : url === null
          ? `Choose ${TARGET_LABELS.find(([k]) => k === kind)?.[1].toLowerCase() ?? 'what it opens'} first.`
          : later && (sendAt === null || Date.parse(sendAt) <= Date.now())
            ? 'That time is already over. Choose a later one.'
            : null;

  const send = async () => {
    if (url === null) return;
    const result = await saveMessage({ id, title: title.trim(), body: body.trim(), target: { kind, id: targetId }, url, sendAt });
    setAsking(null);
    if (result.error) {
      showToast(result.error, 'error');
      return;
    }
    showToast(sendAt ? `Saved. It goes out ${whenWords(sendAt)}.` : result.reached === 1 ? 'On its way to 1 phone.' : `On its way to ${result.reached} phones.`);
    await dialogClosed();
    onDone();
  };

  const remove = async () => {
    const ok = await deleteMessage(id);
    setAsking(null);
    showToast(ok ? 'Deleted. Nobody gets it.' : 'It could not be deleted. It may have gone out already.', ok ? undefined : 'error');
    await dialogClosed();
    onDone();
  };

  const tryIt = async () => {
    if (problem && !problem.startsWith('That time')) {
      showToast(problem, 'error');
      return;
    }
    setTrying(true);
    if (status !== 'on') {
      const result = await turnOnPush();
      if (result !== 'on') {
        setTrying(false);
        showToast(turnOnProblem(result) ?? 'Tap Allow to get it.', 'error');
        return;
      }
    }
    const ok = await tryMessage(pushKey(), title, body, url ?? '/');
    setTrying(false);
    showToast(ok ? 'Sent to this phone only.' : 'It could not be sent. Please try again.', ok ? undefined : 'error');
  };

  const nowMinute = dayAndMinute(new Date().toISOString()).minute;
  const sleeping = isSleepingTime(later ? minute : nowMinute);
  const phones = canGet === 1 ? '1 phone' : `${canGet} phones`;

  return (
    <section aria-label={editing ? 'Edit message' : 'New message'} className="n174-adm n181" data-testid="push-message-page">
      <AdminPageHeader
        title={editing ? 'Edit message' : 'New message'}
        onBack={onBack}
        menu={editing ? [{ label: 'Delete', icon: 'trash', danger: true, onSelect: () => setAsking('delete') }] : undefined}
      />
      <PhonePreview title={title} body={body} />

      <label className="n181__label" htmlFor="own-title">
        Title
        <span>
          {title.length} / {OWN_TITLE_MAX}
        </span>
      </label>
      <input id="own-title" className="form-input" type="text" maxLength={OWN_TITLE_MAX} value={title} onChange={(e) => setTitle(e.target.value)} data-testid="own-title" />

      <label className="n181__label" htmlFor="own-body">
        Message
        <span>
          {body.length} / {OWN_BODY_MAX}
        </span>
      </label>
      <textarea id="own-body" className="form-input form-textarea" rows={2} maxLength={OWN_BODY_MAX} value={body} onChange={(e) => setBody(e.target.value)} data-testid="own-body" />

      <label className="n181__label" htmlFor="own-opens">
        Opens
      </label>
      <select
        id="own-opens"
        className="form-input form-select"
        value={kind}
        onChange={(e) => {
          setKind(TARGET_LABELS.find(([k]) => k === e.target.value)?.[0] ?? 'shop');
          setTargetId('');
        }}
        data-testid="own-opens"
      >
        {TARGET_LABELS.map(([k, label]) => (
          <option key={k} value={k}>
            {label}
          </option>
        ))}
      </select>
      {kind === 'product' && (
        <div className="n181__sub">
          <ProductPick key={kind} shop={shop} value={targetId} onPick={(p) => setTargetId(p.id)} />
        </div>
      )}
      {options && (
        <select className="form-input form-select n181__sub" value={targetId} onChange={(e) => setTargetId(e.target.value)} aria-label="Which one" data-testid="own-which">
          <option value="">{options.length === 0 ? 'There is none right now' : 'Choose one'}</option>
          {options.map((o) => (
            <option key={o.id} value={o.id}>
              {o.name}
            </option>
          ))}
        </select>
      )}

      <p className="n181__label" id="own-when">
        When
      </p>
      <div className="n181-seg" role="radiogroup" aria-labelledby="own-when">
        <button type="button" role="radio" aria-checked={!later} className={later ? undefined : 'is-on'} onClick={() => setLater(false)}>
          Now
        </button>
        <button type="button" role="radio" aria-checked={later} className={later ? 'is-on' : undefined} onClick={() => setLater(true)} data-testid="own-later">
          Pick a time
        </button>
      </div>
      {later && (
        <div className="n181-two n181__sub">
          <input className="form-input" type="date" min={dhakaToday()} value={day} onChange={(e) => setDay(e.target.value)} aria-label="Day" data-testid="own-day" />
          <select className="form-input form-select" value={minute} onChange={(e) => setMinute(Number(e.target.value))} aria-label="Time" data-testid="own-time">
            {TIMES.map((m) => (
              <option key={m} value={m}>
                {clockOf(m)}
              </option>
            ))}
          </select>
        </div>
      )}

      <p className="n181__who">
        <b>{phones}</b> can get it{later ? ' as of now' : ''}. Only people who said yes to offers, and nobody gets more than 2 offers a week.
        {sleeping && ' Many people are asleep at that time.'}
      </p>
      <div className="n181-two n181__end">
        <button type="button" className="n174-adm__test" onClick={() => void tryIt()} disabled={trying} data-testid="own-try">
          {trying ? <span className="spinner" aria-hidden="true" /> : 'Try on my phone'}
        </button>
        <button type="button" className="button button--primary" onClick={() => (problem ? showToast(problem, 'error') : setAsking('send'))} data-testid="own-send">
          {later ? 'Save' : 'Send'}
        </button>
      </div>

      <ConfirmDialog
        isOpen={asking === 'send'}
        title={sendAt ? 'Save this message?' : `Send to ${phones} now?`}
        message={sendAt ? `It goes out by itself ${whenWords(sendAt)}. Until then you can change or delete it.` : 'A message that has gone out can’t be taken back.'}
        confirmLabel={sendAt ? 'Save' : 'Send'}
        danger={false}
        onConfirm={send}
        onClose={() => setAsking(null)}
      />
      <ConfirmDialog isOpen={asking === 'delete'} title="Delete this message?" message="It has not gone out yet. Nobody will get it." onConfirm={remove} onClose={() => setAsking(null)} />
    </section>
  );
}
