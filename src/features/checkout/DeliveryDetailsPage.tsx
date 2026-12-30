// Step 2 of the checkout flow. Collects delivery zone selection and
// customer address. Reads/writes via useCheckoutState. Redirects back to
// /cart if the cart is empty (nothing to deliver), and routes to
// OrderSummaryPage on a valid submit.
// Fix 149: the approved new design (styles: fix149-delivery.css, all under
// .dd). Several saved addresses (savedAddresses.ts), a country code in
// front of the phone number (lib/phoneCountry.ts), a headline and a van on
// the stepper that follow the form, and a light vibration on taps.
import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { BackButton } from '../../components/shared/BackButton';
import { PickerSheet, type PickerOption } from '../../components/shared/PickerSheet';
import { ThanaPickerSheet } from '../../components/checkout/ThanaPickerSheet';
import { BD_DIVISIONS, BD_DISTRICTS } from '../../data/bangladeshGeo';
import { formatTaka } from '../../lib/format';
import { useDocumentTitle } from '../../hooks/useDocumentTitle';
import { useAuth } from '../../contexts/AuthContext';
import { useProducts } from '../../contexts/ProductContext';
import { guestCheckoutOn } from '../../lib/guestCheckout';
import '../../styles/fix170.css';
import { zoneForAddress } from '../../lib/deliveryZones';
import { tapFeel } from '../../lib/haptics';
import {
  DEFAULT_PHONE_COUNTRY,
  PHONE_COUNTRIES,
  isValidPhoneFor,
  phoneCountryByCode,
  phoneForStorage,
  prettyStoredPhone,
  splitStoredPhone,
} from '../../lib/phoneCountry';
import { useCheckoutState } from './useCheckoutState';
import { CheckoutProgressBar } from './CheckoutProgressBar';
import { DELIVERY_ZONES, emptyDeliveryAddress, type DeliveryAddress } from './types';
import { readDeliveryDraft, writeDeliveryDraft } from '../../lib/deliveryDraft';
import {
  PROFILE_CARD_ID,
  inputOf,
  samePlace,
  useSavedAddresses,
  type AddressInput,
  type AddressLabel,
  type SavedAddress,
} from './savedAddresses';

type Mode = 'first' | 'saved' | 'adding' | 'editing';
type FieldKey = keyof DeliveryAddress;
type FieldErrors = Partial<Record<FieldKey, string>>;
type OpenPicker = 'division' | 'district' | 'thana' | null;

const FIELD_ORDER: readonly FieldKey[] = ['fullName', 'phone', 'division', 'district', 'thana', 'fullAddress'];
const CONTACT_FIELDS: readonly FieldKey[] = ['fullName', 'phone'];
const PLACE_FIELDS: readonly FieldKey[] = ['division', 'district', 'thana', 'fullAddress'];

const ICON = {
  fill: 'none',
  stroke: 'currentColor',
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  viewBox: '0 0 24 24',
  'aria-hidden': true,
} as const;

const CHECK_ICON_12 = (
  <svg {...ICON} width="12" height="12" strokeWidth="4">
    <path d="M5 12l5 5 9-10" />
  </svg>
);
const CHEVRON_14 = (
  <svg {...ICON} width="14" height="14" strokeWidth="2.6">
    <path d="M6 9l6 6 6-6" />
  </svg>
);
const CHEVRON_16 = (
  <svg {...ICON} width="16" height="16" strokeWidth="2.4">
    <path d="M6 9l6 6 6-6" />
  </svg>
);
const HOME_ICON = (
  <svg {...ICON} width="16" height="16" strokeWidth="2.2">
    <path d="M3 11l9-8 9 8M5 10v10h14V10" />
  </svg>
);
const OFFICE_ICON = (
  <svg {...ICON} width="16" height="16" strokeWidth="2.2">
    <rect x="3" y="7" width="18" height="13" rx="2" />
    <path d="M9 7V4h6v3" />
  </svg>
);
const PIN_ICON = (
  <svg {...ICON} width="16" height="16" strokeWidth="2.2">
    <path d="M12 21s7-6.2 7-12a7 7 0 0 0-14 0c0 5.8 7 12 7 12z" />
    <circle cx="12" cy="9" r="2.5" />
  </svg>
);
const PLUS_ICON = (
  <svg {...ICON} width="18" height="18" strokeWidth="2.4">
    <path d="M12 5v14M5 12h14" />
  </svg>
);

const LABEL_ICON: Record<AddressLabel, ReactNode> = { home: HOME_ICON, office: OFFICE_ICON, other: PIN_ICON };
const LABEL_TEXT: Record<AddressLabel, string> = { home: 'Home', office: 'Office', other: 'Other' };
const LABEL_ORDER: readonly AddressLabel[] = ['home', 'office', 'other'];

function toOptions(rows: { id: string; name: string; bnName: string }[]): PickerOption[] {
  return rows.map((r) => ({ id: r.id, label: r.name, searchAlias: r.bnName }));
}

/** A stored address (draft, checkout state) back into the form: the phone
 *  splits into its country and the typed part. */
function fromStored(address: DeliveryAddress): { form: DeliveryAddress; country: string } {
  if (!address.phone.trim()) return { form: address, country: DEFAULT_PHONE_COUNTRY };
  const { country, typed } = splitStoredPhone(address.phone);
  return { form: { ...address, phone: typed }, country };
}

function fromCard(card: SavedAddress): { form: DeliveryAddress; country: string } {
  return fromStored({
    fullName: card.fullName,
    phone: card.phone,
    division: card.division,
    district: card.district,
    thana: card.thana,
    fullAddress: card.addressLine,
  });
}

function fieldValidity(form: DeliveryAddress, country: string): Record<FieldKey, boolean> {
  return {
    fullName: (form.fullName.match(/\p{L}/gu)?.length ?? 0) >= 2,
    phone: isValidPhoneFor(country, form.phone),
    division: form.division.trim() !== '',
    district: form.district.trim() !== '',
    thana: form.thana.trim() !== '',
    fullAddress: form.fullAddress.trim().length >= 5,
  };
}

function validateForm(form: DeliveryAddress, country: string): FieldErrors {
  const ok = fieldValidity(form, country);
  const errors: FieldErrors = {};
  if (!ok.fullName) errors.fullName = 'Full name is required';
  if (form.phone.trim() === '') errors.phone = 'Phone number is required';
  else if (!ok.phone) errors.phone = 'Enter a valid phone number for the country you chose.';
  if (!ok.division) errors.division = 'Select a division';
  if (!ok.district) errors.district = 'Select a district';
  if (!ok.thana) errors.thana = 'Select a thana/upazila';
  if (form.fullAddress.trim() === '') errors.fullAddress = 'Full address is required';
  else if (!ok.fullAddress) errors.fullAddress = 'Add a little more: house, road or a landmark';
  return errors;
}

function hasTyped(form: DeliveryAddress): boolean {
  return FIELD_ORDER.some((key) => form[key].trim() !== '');
}

/** Re-plays a one-off CSS animation class on an element. */
function replay(el: HTMLElement | null, cls: string): void {
  if (!el) return;
  el.classList.remove(cls);
  void el.offsetWidth;
  el.classList.add(cls);
}

export function DeliveryDetailsPage() {
  useDocumentTitle("Delivery Details | NAEEM'S");
  const { isEmpty, isCatalogLoading, zoneId, setZoneId, address, setAddress, deliveryFree } = useCheckoutState();
  const { isCustomer, updateOwnProfile, session, isLoading: isAuthLoading, signInWithGoogle } = useAuth();
  // Fix 170: a visitor without login gets the short form (one "Your area").
  const { settings } = useProducts();
  const guest = !session && !isAuthLoading && guestCheckoutOn(settings);
  const book = useSavedAddresses();
  const navigate = useNavigate();

  // Batch 71: what was typed but not sent yet comes back (sessionStorage,
  // until the order is placed).
  const [start] = useState(() => fromStored(readDeliveryDraft() ?? address));
  const [form, setForm] = useState<DeliveryAddress>(start.form);
  const [country, setCountry] = useState<string>(start.country);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [mode, setMode] = useState<Mode | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [label, setLabel] = useState<AddressLabel>('home');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [openPicker, setOpenPicker] = useState<OpenPicker>(null);
  const [focusAsk, setFocusAsk] = useState<{ key: FieldKey; n: number } | null>(null);
  const [pulse, setPulse] = useState(false);
  const addressAtMount = useRef(address);
  const pulsed = useRef(false);
  const headRef = useRef<HTMLDivElement>(null);
  const headText = useRef<string | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const phoneRef = useRef<HTMLInputElement>(null);
  const addressRef = useRef<HTMLTextAreaElement>(null);
  const districtCell = useRef<HTMLDivElement>(null);
  const thanaCell = useRef<HTMLDivElement>(null);

  const addresses = book.addresses;
  const addressesRef = useRef(addresses);
  addressesRef.current = addresses;

  // Keep the local draft in sync if the shared address changes elsewhere
  // (e.g. the customer went back from Order Summary to edit it) — but not
  // on the first render, which would throw the kept draft away.
  useEffect(() => {
    if (address === addressAtMount.current) return;
    addressAtMount.current = address;
    const next = fromStored(address);
    setForm(next.form);
    setCountry(next.country);
  }, [address]);

  useEffect(() => {
    const digits = form.phone.replace(/\D/g, '');
    const phone =
      country === DEFAULT_PHONE_COUNTRY ? form.phone : digits ? `${phoneCountryByCode(country).dial}${digits}` : '';
    writeDeliveryDraft({ ...form, phone });
  }, [form, country]);

  const defaultLabel = (list: SavedAddress[], exceptId: string | null): AddressLabel =>
    list.some((a) => a.label === 'home' && a.id !== exceptId) ? 'other' : 'home';

  // Once the address book is read: saved cards when there are any (the
  // most recently used one picked), unless a new address was being typed.
  useEffect(() => {
    if (book.loading || mode !== null) return;
    const list = addressesRef.current;
    if (list.length === 0) {
      setLabel('home');
      setMode('first');
      return;
    }
    const typedPhone = phoneForStorage(country, form.phone);
    const match = hasTyped(form) ? list.find((a) => samePlace(a, { phone: typedPhone, addressLine: form.fullAddress })) : undefined;
    if (!hasTyped(form) || match) {
      setSelectedId(match?.id ?? list[0].id);
      setMode('saved');
      return;
    }
    setLabel(defaultLabel(list, null));
    setMode('adding');
    // Decided once, when the book has loaded.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [book.loading, mode]);

  // The delivery zone follows the picked card.
  useEffect(() => {
    if (mode !== 'saved' || !selectedId) return;
    const card = addressesRef.current.find((a) => a.id === selectedId);
    if (card) setZoneId(zoneForAddress(card.district || null, card.thana || null));
  }, [mode, selectedId, setZoneId]);

  const validity = useMemo(() => fieldValidity(form, country), [form, country]);
  const validCount = FIELD_ORDER.filter((key) => validity[key]).length;
  const progress = mode === 'saved' ? 1 : validCount / FIELD_ORDER.length;

  const [title, subtitle] =
    mode === 'saved'
      ? ['Welcome back.', 'Deliver to a saved address, or add a new one.']
      : progress === 0
        ? ['Where should we deliver?', guest ? 'Takes less than a minute. No login needed.' : 'Takes less than a minute.']
        : progress < 1
          ? ['Looking good so far.', 'Just a few more details.']
          : ['All set.', 'Tap continue when you are ready.'];

  useEffect(() => {
    if (headText.current !== null && headText.current !== title) replay(headRef.current, 'sw');
    headText.current = title;
  }, [title]);

  useEffect(() => {
    if (mode === null || mode === 'saved' || progress < 1 || pulsed.current) return;
    pulsed.current = true;
    setPulse(true);
  }, [mode, progress]);

  // A failed Continue: the first wrong field gets the focus, or its picker opens.
  useEffect(() => {
    if (!focusAsk) return;
    const { key } = focusAsk;
    if (key === 'fullName') nameRef.current?.focus();
    else if (key === 'phone') phoneRef.current?.focus();
    else if (key === 'fullAddress') addressRef.current?.focus();
    // Fix 170: a visitor picks the area first; the district only after a
    // typed area.
    else if (guest) setOpenPicker(form.thana && !form.district ? 'district' : 'thana');
    else setOpenPicker(key);
    // Only a new ask moves the focus.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusAsk]);

  const divisionOptions = useMemo(() => toOptions(BD_DIVISIONS), []);
  const selectedDivision = BD_DIVISIONS.find((d) => d.name === form.division) ?? null;
  const allDistrictOptions = useMemo(() => toOptions(BD_DISTRICTS), []);
  const districtOptions = useMemo(() => {
    if (!selectedDivision) return [];
    return toOptions(BD_DISTRICTS.filter((d) => d.divisionId === selectedDivision.id));
  }, [selectedDivision]);
  const selectedDistrict = BD_DISTRICTS.find((d) => d.name === form.district) ?? null;

  // Cart items resolve against the product catalog, which is still empty on
  // a cold load straight onto this route (e.g. returning from the Google
  // OAuth redirect) — wait for it rather than bouncing a customer whose
  // cart is actually fine back to an apparently-empty cart page.
  if (isCatalogLoading) {
    return (
      <div className="full-screen-center" aria-label="Loading your cart">
        <span className="spinner spinner--large" aria-hidden="true" />
      </div>
    );
  }

  if (isEmpty) {
    return <Navigate to="/cart" replace />;
  }

  const updateField = (patch: Partial<DeliveryAddress>) => {
    setForm((current) => ({ ...current, ...patch }));
    setErrors((current) => {
      const keys = Object.keys(patch) as FieldKey[];
      if (!keys.some((key) => current[key])) return current;
      const next = { ...current };
      for (const key of keys) delete next[key];
      return next;
    });
  };

  const handlePickDivision = (option: PickerOption) => {
    updateField({ division: option.label, district: '', thana: '' });
    setZoneId(zoneForAddress(null, null));
    replay(districtCell.current, 'nudge');
  };

  const handlePickDistrict = (option: PickerOption) => {
    updateField({ district: option.label, thana: '' });
    setZoneId(zoneForAddress(option.label, null));
    replay(thanaCell.current, 'nudge');
  };

  // Batch 30 Part 6: a thana found under another district (by searching)
  // moves the address to that district (and its division) too.
  const handlePickThana = (thana: string, fromDistrict: string | null) => {
    if (fromDistrict && fromDistrict !== form.district) {
      const district = BD_DISTRICTS.find((d) => d.name === fromDistrict) ?? null;
      const division = district ? (BD_DIVISIONS.find((d) => d.id === district.divisionId)?.name ?? form.division) : form.division;
      updateField({ thana, district: fromDistrict, division });
      setZoneId(zoneForAddress(fromDistrict, thana));
      return;
    }
    updateField({ thana });
    setZoneId(zoneForAddress(form.district || null, thana));
  };

  // Fix 170: the visitor's one search. A found area brings its district and
  // division; a typed one leaves them to be picked.
  const handlePickArea = (thana: string, fromDistrict: string | null) => {
    const district = BD_DISTRICTS.find((d) => d.name === fromDistrict) ?? null;
    const division = district ? (BD_DIVISIONS.find((d) => d.id === district.divisionId)?.name ?? '') : '';
    updateField({ thana, district: district?.name ?? '', division });
    setZoneId(zoneForAddress(district?.name ?? null, thana));
  };

  const handlePickTypedDistrict = (option: PickerOption) => {
    const district = BD_DISTRICTS.find((d) => d.name === option.label) ?? null;
    const division = district ? (BD_DIVISIONS.find((d) => d.id === district.divisionId)?.name ?? '') : '';
    updateField({ district: option.label, division });
    setZoneId(zoneForAddress(option.label, form.thana));
  };

  const openForm = (next: { form: DeliveryAddress; country: string }, nextMode: Mode, id: string | null, nextLabel: AddressLabel) => {
    setForm(next.form);
    setCountry(next.country);
    setErrors({});
    setEditingId(id);
    setLabel(nextLabel);
    setConfirmDelete(false);
    setMode(nextMode);
  };

  const startAdd = () => {
    tapFeel(8);
    openForm({ form: emptyDeliveryAddress(), country: DEFAULT_PHONE_COUNTRY }, 'adding', null, defaultLabel(addresses, null));
  };

  const startEdit = (card: SavedAddress) => {
    tapFeel(8);
    openForm(fromCard(card), 'editing', card.id, card.label);
  };

  const showSaved = () => {
    tapFeel(8);
    setErrors({});
    setConfirmDelete(false);
    if (!selectedId || !addresses.some((a) => a.id === selectedId)) setSelectedId(addresses[0]?.id ?? null);
    setMode('saved');
  };

  const selectCard = (id: string) => {
    tapFeel(8);
    setSelectedId(id);
  };

  const fail = (nextErrors: FieldErrors) => {
    setErrors(nextErrors);
    tapFeel([20, 40, 20]);
    const first = FIELD_ORDER.find((key) => nextErrors[key]);
    if (first) setFocusAsk((current) => ({ key: first, n: (current?.n ?? 0) + 1 }));
  };

  const handleDelete = () => {
    if (!editingId) return;
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    tapFeel([20, 40, 20]);
    const id = editingId;
    void book.remove(id);
    const left = addresses.filter((a) => a.id !== id);
    if (left.length > 0) {
      setSelectedId(left[0].id);
      setErrors({});
      setConfirmDelete(false);
      setEditingId(null);
      setMode('saved');
      return;
    }
    openForm({ form: emptyDeliveryAddress(), country: DEFAULT_PHONE_COUNTRY }, 'first', null, 'home');
  };

  const finish = (final: DeliveryAddress, save: () => Promise<unknown>) => {
    setErrors({});
    setAddress(final);
    // Remembered for next time — never blocking the next step on it.
    void save();
    // Remember these details on the customer's profile for next visit — not
    // blocking navigation on it, and never for admin/wholesaler sessions
    // (they aren't customer profiles and shouldn't gain address fields).
    if (isCustomer) {
      void updateOwnProfile({
        full_name: final.fullName,
        phone: final.phone,
        division: final.division,
        district: final.district,
        thana: final.thana,
        address_line: final.fullAddress,
      });
    }
    tapFeel(14);
    navigate('/checkout/summary');
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (mode === null) return;

    if (mode === 'saved') {
      const card = addresses.find((a) => a.id === selectedId) ?? addresses[0];
      if (!card) return;
      const filled = fromCard(card);
      const cardErrors = validateForm(filled.form, filled.country);
      if (Object.keys(cardErrors).length > 0) {
        // An old saved address with something missing: fix it first.
        openForm(filled, 'editing', card.id, card.label);
        fail(cardErrors);
        return;
      }
      finish(
        {
          fullName: card.fullName.trim(),
          phone: card.phone,
          division: card.division,
          district: card.district,
          thana: card.thana,
          fullAddress: card.addressLine.trim(),
        },
        () => (card.id === PROFILE_CARD_ID ? book.add(inputOf(card)) : book.markUsed(card.id))
      );
      return;
    }

    const formErrors = validateForm(form, country);
    if (Object.keys(formErrors).length > 0) {
      fail(formErrors);
      return;
    }
    const final: DeliveryAddress = {
      fullName: form.fullName.trim(),
      phone: phoneForStorage(country, form.phone),
      division: form.division,
      district: form.district,
      thana: form.thana,
      fullAddress: form.fullAddress.trim(),
    };
    const input: AddressInput = {
      label,
      fullName: final.fullName,
      phone: final.phone,
      division: final.division,
      district: final.district,
      thana: final.thana,
      addressLine: final.fullAddress,
    };
    finish(final, () => (mode === 'editing' && editingId ? book.update(editingId, input) : book.add(input)));
  };

  const cellClass = (key: FieldKey, extra = '') =>
    `c focus-host${extra}${validity[key] && (key === 'fullName' || key === 'phone' || key === 'fullAddress') ? ' ok' : ''}${errors[key] ? ' bad' : ''}`;

  const errorsFor = (keys: readonly FieldKey[]) => {
    const list = keys.map((key) => errors[key]).filter((m): m is string => Boolean(m));
    if (list.length === 0) return null;
    return (
      <div className="err" role="alert" data-testid="delivery-error">
        {list.map((message) => (
          <p key={message}>{message}</p>
        ))}
      </div>
    );
  };

  const phoneCountry = phoneCountryByCode(country);
  const isFormMode = mode === 'first' || mode === 'adding' || mode === 'editing';

  return (
    <div className="viewer-shell detail-shell dd" data-testid="delivery-page" data-mode={mode ?? 'loading'}>
      <header className="detail-header">
        <BackButton />
        <h1 className="detail-header__title">Delivery Details</h1>
        <div className="detail-header__actions">
          {guest && (
            <button type="button" className="g170-login" onClick={() => void signInWithGoogle(`${window.location.origin}/checkout/delivery`)} data-testid="guest-login">
              Log in
            </button>
          )}
        </div>
      </header>

      <CheckoutProgressBar currentStep={2} deliveryProgress={progress} />

      <form id="delivery-details-form" onSubmit={handleSubmit} noValidate>
        <main className="in">
          <div className="hd" ref={headRef} data-testid="delivery-headline">
            <h2>{title}</h2>
            <p>{subtitle}</p>
          </div>

          <fieldset className="zones" aria-label="Delivery area">
            {DELIVERY_ZONES.map((z) => (
              <label className="zone" key={z.id} data-testid="delivery-zone">
                <input
                  type="radio"
                  name="zone"
                  checked={zoneId === z.id}
                  onChange={() => {
                    tapFeel(8);
                    setZoneId(z.id);
                  }}
                />
                <span>
                  <small>{z.label}</small>
                  <b>{deliveryFree ? 'Free' : formatTaka(z.fee)}</b>
                </span>
              </label>
            ))}
          </fieldset>

          {mode === null && (
            <div className="delivery-wait" aria-label="Loading your addresses">
              <span className="spinner" aria-hidden="true" />
            </div>
          )}

          {mode === 'saved' && (
            <div className="cards" role="radiogroup" aria-label="Saved addresses">
              {addresses.map((a) => (
                <label className="ad" key={a.id} data-testid="saved-address">
                  <input type="radio" name="saved" checked={selectedId === a.id} onChange={() => selectCard(a.id)} />
                  <div className="adc">
                    <div className="t">
                      <span className="lab">
                        {LABEL_ICON[a.label]}
                        {LABEL_TEXT[a.label]}
                      </span>
                      <span className="rd">{CHECK_ICON_12}</span>
                    </div>
                    <b>{a.fullName}</b>
                    <span className="s">{prettyStoredPhone(a.phone)}</span>
                    <p>
                      {a.addressLine}, {a.thana}, {a.district}
                    </p>
                    <button type="button" className="ed" onClick={() => startEdit(a)}>
                      Edit
                    </button>
                  </div>
                </label>
              ))}
            </div>
          )}
          {mode === 'saved' && !book.isFull && (
            <button type="button" className="add" onClick={startAdd} data-testid="add-address">
              {PLUS_ICON} Add another address
            </button>
          )}

          {isFormMode && mode !== 'first' && addresses.length > 0 && (
            <button type="button" className="lnk" onClick={showSaved}>
              Use a saved address
            </button>
          )}

          {isFormMode && (
            <div className="block">
              <label className={cellClass('fullName')}>
                <i>Full name</i>
                <input
                  ref={nameRef}
                  id="delivery-name"
                  type="text"
                  autoComplete="name"
                  value={form.fullName}
                  aria-invalid={errors.fullName ? true : undefined}
                  onChange={(e) => updateField({ fullName: e.target.value })}
                />
                <b className="tick">{CHECK_ICON_12}</b>
              </label>
              <div className={cellClass('phone')}>
                <i id="delivery-phone-label">Phone number</i>
                <div className="phrow">
                  <label className="cc">
                    <span>
                      {phoneCountry.code} {phoneCountry.dial}
                    </span>
                    {CHEVRON_14}
                    <select
                      aria-label="Country code"
                      value={country}
                      data-testid="delivery-country"
                      onChange={(e) => {
                        tapFeel(8);
                        setCountry(e.target.value);
                        setErrors((current) => {
                          if (!current.phone) return current;
                          const next = { ...current };
                          delete next.phone;
                          return next;
                        });
                      }}
                    >
                      {PHONE_COUNTRIES.map((c) => (
                        <option key={c.code} value={c.code}>
                          {c.name} ({c.dial})
                        </option>
                      ))}
                    </select>
                  </label>
                  <input
                    ref={phoneRef}
                    id="delivery-phone"
                    type="tel"
                    inputMode="numeric"
                    autoComplete="tel-national"
                    aria-labelledby="delivery-phone-label"
                    aria-invalid={errors.phone ? true : undefined}
                    value={form.phone}
                    onChange={(e) => updateField({ phone: e.target.value })}
                  />
                </div>
                <b className="tick">{CHECK_ICON_12}</b>
              </div>
            </div>
          )}
          {isFormMode && errorsFor(CONTACT_FIELDS)}

          {isFormMode && (
            <div className="block">
              {guest ? (
                <>
                  <div className={cellClass('thana')} ref={thanaCell}>
                    <i id="delivery-thana-label">Your area</i>
                    <button
                      type="button"
                      id="delivery-thana"
                      className={`pk${form.thana ? '' : ' none'}`}
                      aria-labelledby="delivery-thana-label delivery-thana"
                      onClick={() => setOpenPicker('thana')}
                    >
                      {form.thana ? [form.thana, form.district].filter(Boolean).join(', ') : 'Search, like Mirpur or Savar'}
                    </button>
                    {CHEVRON_16}
                  </div>
                  {form.thana !== '' && (form.district === '' || errors.district) && (
                    <div className={cellClass('district')} ref={districtCell}>
                      <i id="delivery-district-label">District</i>
                      <button
                        type="button"
                        id="delivery-district"
                        className={`pk${form.district ? '' : ' none'}`}
                        aria-labelledby="delivery-district-label delivery-district"
                        onClick={() => setOpenPicker('district')}
                      >
                        {form.district || 'Select district'}
                      </button>
                      {CHEVRON_16}
                    </div>
                  )}
                </>
              ) : (
              <>
              <div className={cellClass('division')}>
                <i id="delivery-division-label">Division</i>
                <button
                  type="button"
                  id="delivery-division"
                  className={`pk${form.division ? '' : ' none'}`}
                  aria-labelledby="delivery-division-label delivery-division"
                  onClick={() => setOpenPicker('division')}
                >
                  {form.division || 'Select division'}
                </button>
                {CHEVRON_16}
              </div>
              <div className={cellClass('district', ' h')} ref={districtCell}>
                <i id="delivery-district-label">District</i>
                <button
                  type="button"
                  id="delivery-district"
                  className={`pk${form.district ? '' : ' none'}`}
                  aria-labelledby="delivery-district-label delivery-district"
                  disabled={!selectedDivision}
                  onClick={() => selectedDivision && setOpenPicker('district')}
                >
                  {form.district || 'Select district'}
                </button>
                {CHEVRON_16}
              </div>
              <div className={cellClass('thana', ' h')} ref={thanaCell}>
                <i id="delivery-thana-label">Thana / Upazila</i>
                <button
                  type="button"
                  id="delivery-thana"
                  className={`pk${form.thana ? '' : ' none'}`}
                  aria-labelledby="delivery-thana-label delivery-thana"
                  disabled={!selectedDistrict}
                  onClick={() => selectedDistrict && setOpenPicker('thana')}
                >
                  {form.thana || 'Select thana'}
                </button>
                {CHEVRON_16}
              </div>
              </>
              )}
              <label className={cellClass('fullAddress')}>
                <i>House / road / landmark</i>
                <textarea
                  ref={addressRef}
                  id="delivery-address"
                  autoComplete="street-address"
                  value={form.fullAddress}
                  aria-invalid={errors.fullAddress ? true : undefined}
                  onChange={(e) => updateField({ fullAddress: e.target.value })}
                />
                <b className="tick">{CHECK_ICON_12}</b>
              </label>
            </div>
          )}
          {isFormMode && !guest && errorsFor(PLACE_FIELDS)}
          {isFormMode && guest && PLACE_FIELDS.some((key) => errors[key]) && (
            <div className="err" role="alert" data-testid="delivery-error">
              {(errors.thana || errors.district || errors.division) && (
                <p>{form.thana && !form.district ? 'Pick your district.' : !form.thana ? 'Search and pick your area.' : ''}</p>
              )}
              {errors.fullAddress && <p>{errors.fullAddress}</p>}
            </div>
          )}

          {isFormMode && !guest && (
            <div className="save">
              <b id="delivery-label-title">Save this address as</b>
              <div className="chips" role="radiogroup" aria-labelledby="delivery-label-title">
                {LABEL_ORDER.map((value) => (
                  <label className="chip" key={value}>
                    <input
                      type="radio"
                      name="label"
                      value={value}
                      checked={label === value}
                      onChange={() => {
                        tapFeel(8);
                        setLabel(value);
                      }}
                    />
                    <span>
                      {LABEL_ICON[value]}
                      {LABEL_TEXT[value]}
                    </span>
                  </label>
                ))}
              </div>
            </div>
          )}

          {mode === 'editing' && (
            <button type="button" className="lnk del" onClick={handleDelete} data-testid="delete-address">
              {confirmDelete ? 'Tap again to delete' : 'Delete this address'}
            </button>
          )}
        </main>
      </form>

      <div className="go">
        <button type="submit" form="delivery-details-form" className={pulse ? 'pulse' : undefined}>
          {guest && isFormMode ? 'Continue' : 'Save and continue'}
        </button>
      </div>

      <PickerSheet
        isOpen={openPicker === 'division'}
        onClose={() => setOpenPicker(null)}
        title="Select division"
        options={divisionOptions}
        selectedId={selectedDivision?.id ?? null}
        onSelect={handlePickDivision}
        searchPlaceholder="Search division..."
      />
      <PickerSheet
        isOpen={openPicker === 'district'}
        onClose={() => setOpenPicker(null)}
        title="Select district"
        options={guest ? allDistrictOptions : districtOptions}
        selectedId={selectedDistrict?.id ?? null}
        onSelect={guest ? handlePickTypedDistrict : handlePickDistrict}
        searchPlaceholder="Search district..."
      />
      <ThanaPickerSheet
        isOpen={openPicker === 'thana'}
        onClose={() => setOpenPicker(null)}
        district={guest ? '' : form.district}
        selectedThana={form.thana}
        onPick={guest ? handlePickArea : handlePickThana}
        areaWording={guest}
      />
    </div>
  );
}
