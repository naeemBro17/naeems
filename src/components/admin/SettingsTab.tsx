import { appBuild, appVersionNumber } from '../../lib/appVersion';
import { MoneyInput } from '../shared/MoneyInput';
import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
} from 'react';
import { useNavigate } from 'react-router-dom';
import { supabase, uploadAdminImage } from '../../lib/supabase';
import { clearSwr } from '../../lib/swrCache';
import { IMAGE_ACCEPT, isAcceptedImageType, MAX_IMAGE_BYTES } from '../../lib/imageResize';
import { useAuth } from '../../contexts/AuthContext';
import { useProducts, type TextSettingKey } from '../../contexts/ProductContext';
import { useToast } from '../../hooks/useToast';
import type { AppSettings } from '../../types';
import { CourierPanel, LowStockPanel, OrderLimitDeliveryPanel, OrderNumberPanel, SafetyLocksPanel } from './SettingsExtraPanels';
import { TwoStepCard } from './TwoStepCard';
import { DueReminderPanel } from './money/DueReminderPanel';
import { InvoiceSettingsPanel } from './InvoiceSettingsPanel';
import { AdvanceDiscountPanel } from './AdvanceDiscountPanel';
import { SubPages, type SubPage } from './ui/SubPages';
import { FileDropArea } from './FileDropArea';

const PASSWORD_MIN_LENGTH = 8;
const EXPERT_PHOTO_PATH = 'settings/expert-photo.webp';

/** The plain-text expert-profile keys the Settings form edits. */
const PROFILE_FIELDS = [
  { key: 'expert_location', label: 'Location', placeholder: 'Dhaka, Bangladesh' },
  { key: 'expert_title', label: 'Title', placeholder: 'Skincare Expert & Consultant' },
  {
    key: 'expert_reply_time',
    label: 'Reply Time',
    placeholder: 'Typically replies within a few hours',
  },
  { key: 'expert_facebook_url', label: 'Facebook URL', placeholder: 'https://facebook.com/...' },
  {
    key: 'expert_whatsapp_url',
    label: 'WhatsApp (link or phone number)',
    placeholder: '8801XXXXXXXXX',
  },
  { key: 'expert_instagram_url', label: 'Instagram URL', placeholder: 'https://instagram.com/...' },
  { key: 'expert_instagram_handle', label: 'Instagram Handle', placeholder: '@naeem.skin' },
  { key: 'expert_threads_url', label: 'Threads URL', placeholder: 'https://threads.net/...' },
  { key: 'expert_threads_handle', label: 'Threads Handle', placeholder: '@naeem.skin' },
  { key: 'expert_youtube_url', label: 'YouTube URL', placeholder: 'https://youtube.com/@...' },
  {
    key: 'expert_appointment_url',
    label: 'Appointment Booking URL',
    placeholder: 'https://calendly.com/...',
  },
  { key: 'expert_stat_1_value', label: 'Stat 1 Value', placeholder: '500+' },
  { key: 'expert_stat_1_label', label: 'Stat 1 Label', placeholder: 'Happy Clients' },
  { key: 'expert_stat_2_value', label: 'Stat 2 Value', placeholder: '5+' },
  { key: 'expert_stat_2_label', label: 'Stat 2 Label', placeholder: 'Rating' },
  { key: 'expert_stat_3_value', label: 'Stat 3 Value', placeholder: '3yr' },
  { key: 'expert_stat_3_label', label: 'Stat 3 Label', placeholder: 'Expertise' },
] as const satisfies readonly { key: TextSettingKey; label: string; placeholder: string }[];

type ProfileFieldKey = (typeof PROFILE_FIELDS)[number]['key'];

function blankProfileFields(): Record<ProfileFieldKey, string> {
  const blank = {} as Record<ProfileFieldKey, string>;
  for (const { key } of PROFILE_FIELDS) blank[key] = '';
  return blank;
}

function readProfileFields(settings: AppSettings): Record<ProfileFieldKey, string> {
  const values = {} as Record<ProfileFieldKey, string>;
  for (const { key } of PROFILE_FIELDS) values[key] = settings[key];
  return values;
}

/** Expert contact settings — powers the /contact page and the floating button. */
export function ExpertSettingsPanel() {
  const { settings, refetch } = useProducts();
  const { showToast } = useToast();
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [messengerLink, setMessengerLink] = useState('');
  const [expertName, setExpertName] = useState('');
  const [expertBio, setExpertBio] = useState('');
  // Every additional expert-profile key, kept in one record so the form and
  // the save payload stay in step as fields are added.
  const [profileFields, setProfileFields] = useState<Record<ProfileFieldKey, string>>(
    () => blankProfileFields()
  );
  const [storedPhotoUrl, setStoredPhotoUrl] = useState('');
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const [pendingPreview, setPendingPreview] = useState<string | null>(null);
  const [photoRemoved, setPhotoRemoved] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  // Sync local fields from context whenever the fetched settings change.
  useEffect(() => {
    setMessengerLink(settings.messenger_link);
    setExpertName(settings.expert_name);
    setExpertBio(settings.expert_bio);
    setProfileFields(readProfileFields(settings));
    setStoredPhotoUrl(settings.expert_photo_url);
    setPendingFile(null);
    setPendingPreview(null);
    setPhotoRemoved(false);
    setFileError(null);
  }, [settings]);

  // Object URL for the pending photo preview; revoked on change/unmount.
  useEffect(() => {
    if (!pendingFile) {
      setPendingPreview(null);
      return;
    }
    const url = URL.createObjectURL(pendingFile);
    setPendingPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [pendingFile]);

  const displayPhoto = pendingPreview ?? (photoRemoved ? null : storedPhotoUrl || null);

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) handleFile(file);
  };

  // Fix 149: a chosen or dropped photo both end here.
  const handleFile = (file: File) => {
    if (!isAcceptedImageType(file)) {
      setFileError('Choose a JPG, PNG, WebP or AVIF image.');
      return;
    }
    if (file.size > MAX_IMAGE_BYTES) {
      setFileError('Image exceeds 10MB.');
      return;
    }
    setFileError(null);
    setPhotoRemoved(false);
    setPendingFile(file);
  };

  const handleRemovePhoto = () => {
    setPendingFile(null);
    setPhotoRemoved(true);
    setFileError(null);
  };

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    setIsSaving(true);
    try {
      let finalPhotoUrl = storedPhotoUrl;
      if (pendingFile) {
        // Batch 40: a new file name for every upload (uploadAdminImage).
        finalPhotoUrl = await uploadAdminImage(EXPERT_PHOTO_PATH, pendingFile);
      } else if (photoRemoved) {
        finalPhotoUrl = '';
      }

      const { error } = await supabase.from('app_settings').upsert(
        [
          { key: 'messenger_link', value: messengerLink.trim() },
          { key: 'expert_name', value: expertName.trim() },
          { key: 'expert_bio', value: expertBio },
          { key: 'expert_photo_url', value: finalPhotoUrl },
          ...PROFILE_FIELDS.map(({ key }) => ({
            key,
            value: profileFields[key].trim(),
          })),
        ],
        { onConflict: 'key' }
      );
      if (error) throw error;

      await refetch();
      showToast('Contact settings saved');
    } catch (error) {
      console.error('Settings save failed:', error);
      showToast('Could not save contact settings. Please try again.', 'error');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="admin-panel">
      <h3 className="admin-panel__title">Talk to an Expert</h3>
      <p className="admin-panel__description">
        Shown on the contact page and the floating chat button on the homepage.
      </p>
      <form onSubmit={handleSave} className="form" noValidate>
        <div className="form-field">
          <label className="form-label" htmlFor="settings-messenger">
            Messenger Link
          </label>
          <input
            id="settings-messenger"
            type="url"
            className="form-input"
            placeholder="https://m.me/your-page-username"
            value={messengerLink}
            onChange={(e) => setMessengerLink(e.target.value)}
          />
        </div>

        <div className="form-field">
          <label className="form-label" htmlFor="settings-expert-name">
            Expert Name
          </label>
          <input
            id="settings-expert-name"
            type="text"
            className="form-input"
            value={expertName}
            onChange={(e) => setExpertName(e.target.value)}
          />
        </div>

        <div className="form-field">
          <label className="form-label" htmlFor="settings-expert-bio">
            Expert Bio
          </label>
          <textarea
            id="settings-expert-bio"
            className="form-input form-textarea"
            rows={4}
            placeholder="A short intro — who you are and what you can help with."
            value={expertBio}
            onChange={(e) => setExpertBio(e.target.value)}
          />
        </div>

        <div className="form-field">
          <span className="form-label">Expert Photo</span>
          <div className="expert-photo-uploader">
            <FileDropArea
              accept={IMAGE_ACCEPT}
              onFiles={(files) => handleFile(files[0])}
              label="Upload expert photo"
              className="photo-drop"
            >
            <div className="expert-photo-uploader__preview">
              {displayPhoto ? (
                <img src={displayPhoto} alt="Expert" />
              ) : (
                <svg
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <circle cx="12" cy="8" r="4" />
                  <path d="M4 21v-1a6 6 0 016-6h4a6 6 0 016 6v1" />
                </svg>
              )}
            </div>
            </FileDropArea>
            <div className="expert-photo-uploader__actions">
              <button
                type="button"
                className="button button--secondary button--small"
                onClick={() => fileInputRef.current?.click()}
              >
                {displayPhoto ? 'Change photo' : 'Upload photo'}
              </button>
              {displayPhoto && (
                <button
                  type="button"
                  className="button button--danger-outline button--small"
                  onClick={handleRemovePhoto}
                >
                  Remove photo
                </button>
              )}
            </div>
          </div>
          <input
            ref={fileInputRef}
            type="file"
            accept={IMAGE_ACCEPT}
            onChange={handleFileChange}
            className="visually-hidden"
            aria-label="Choose expert photo"
          />
          {fileError && (
            <p className="form-error" role="alert">
              {fileError}
            </p>
          )}
        </div>

        {PROFILE_FIELDS.map(({ key, label, placeholder }) => (
          <div className="form-field" key={key}>
            <label className="form-label" htmlFor={`settings-${key}`}>
              {label}
            </label>
            <input
              id={`settings-${key}`}
              type="text"
              className="form-input"
              placeholder={placeholder}
              value={profileFields[key]}
              onChange={(e) =>
                setProfileFields((current) => ({ ...current, [key]: e.target.value }))
              }
            />
          </div>
        ))}

        <button type="submit" className="button button--primary" disabled={isSaving}>
          {isSaving ? <span className="spinner" aria-hidden="true" /> : 'Save'}
        </button>
      </form>
    </div>
  );
}

/** The WhatsApp number OrderSuccessPage sends the manual order handoff to. */
function ShopWhatsAppPanel() {
  const { settings, refetch } = useProducts();
  const { showToast } = useToast();

  const [whatsAppNumber, setWhatsAppNumber] = useState('');
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    setWhatsAppNumber(settings.shop_whatsapp_number);
  }, [settings]);

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    setIsSaving(true);
    const { error } = await supabase
      .from('app_settings')
      .upsert([{ key: 'shop_whatsapp_number', value: whatsAppNumber.trim() }], {
        onConflict: 'key',
      });
    setIsSaving(false);
    if (error) {
      console.error('WhatsApp number save failed:', error);
      showToast('Could not save the WhatsApp number. Please try again.', 'error');
      return;
    }
    await refetch();
    showToast('WhatsApp number saved');
  };

  return (
    <div className="admin-panel">
      <h3 className="admin-panel__title">Checkout WhatsApp Number</h3>
      <p className="admin-panel__description">
        Customers send their order summary here from the checkout confirmation screen.
      </p>
      <form onSubmit={handleSave} className="form" noValidate>
        <div className="form-field">
          <label className="form-label" htmlFor="settings-shop-whatsapp">
            WhatsApp number (or link)
          </label>
          <input
            id="settings-shop-whatsapp"
            type="text"
            className="form-input"
            placeholder="8801XXXXXXXXX"
            value={whatsAppNumber}
            onChange={(e) => setWhatsAppNumber(e.target.value)}
          />
        </div>
        <button type="submit" className="button button--primary" disabled={isSaving}>
          {isSaving ? <span className="spinner" aria-hidden="true" /> : 'Save'}
        </button>
      </form>
    </div>
  );
}

/** Fix 91: the links behind FOLLOW US in the shop footer (Home and Account). */
const SOCIAL_FIELDS = [
  { key: 'social_facebook_url', label: 'Facebook page link', placeholder: 'https://facebook.com/...' },
  { key: 'social_group_url', label: 'Facebook group link', placeholder: 'https://facebook.com/groups/...' },
  { key: 'social_youtube_url', label: 'YouTube link', placeholder: 'https://youtube.com/@...' },
  { key: 'social_instagram_url', label: 'Instagram link', placeholder: 'https://instagram.com/...' },
  { key: 'social_threads_url', label: 'Threads link', placeholder: 'https://threads.net/@...' },
] as const satisfies readonly { key: TextSettingKey; label: string; placeholder: string }[];

type SocialFieldKey = (typeof SOCIAL_FIELDS)[number]['key'];

function readSocialFields(settings: AppSettings): Record<SocialFieldKey, string> {
  const values = {} as Record<SocialFieldKey, string>;
  for (const { key } of SOCIAL_FIELDS) values[key] = settings[key];
  return values;
}

function SocialLinksPanel() {
  const { settings, refetch } = useProducts();
  const { showToast } = useToast();
  const [values, setValues] = useState<Record<SocialFieldKey, string>>(() => readSocialFields(settings));
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    setValues(readSocialFields(settings));
  }, [settings]);

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    setIsSaving(true);
    const { error } = await supabase
      .from('app_settings')
      .upsert(
        SOCIAL_FIELDS.map(({ key }) => ({ key, value: values[key].trim() })),
        { onConflict: 'key' }
      );
    setIsSaving(false);
    if (error) {
      console.error('Social links save failed:', error);
      showToast('Could not save the social links. Please try again.', 'error');
      return;
    }
    await refetch();
    showToast('Social links saved');
  };

  return (
    <div className="admin-panel" data-testid="settings-social-links">
      <h3 className="admin-panel__title">Social links</h3>
      <p className="admin-panel__description">
        Shown as FOLLOW US at the bottom of Home and Account. Leave a link empty to hide that icon. WhatsApp uses the
        same number as Need help on the Account page.
      </p>
      <form onSubmit={handleSave} className="form" noValidate>
        {SOCIAL_FIELDS.map(({ key, label, placeholder }) => (
          <div className="form-field" key={key}>
            <label className="form-label" htmlFor={`settings-${key}`}>
              {label}
            </label>
            <input
              id={`settings-${key}`}
              type="url"
              inputMode="url"
              className="form-input"
              placeholder={placeholder}
              value={values[key]}
              onChange={(e) => setValues((v) => ({ ...v, [key]: e.target.value }))}
            />
          </div>
        ))}
        <button type="submit" className="button button--primary" disabled={isSaving}>
          {isSaving ? <span className="spinner" aria-hidden="true" /> : 'Save'}
        </button>
      </form>
    </div>
  );
}

/** "Inventory mode" (Batch 38; Batch 39 makes it work). The switch shows
 *  the state; turning it On or Off happens on Inventory → Inventory mode,
 *  after the check screen and with the password typed again (the database
 *  refuses any other way — migration-042). */
function InventoryModePanel() {
  const { settings } = useProducts();
  const navigate = useNavigate();
  const isOn = settings.inventory_mode === 'true';
  return (
    <div className="admin-panel">
      <h3 className="admin-panel__title">Inventory mode</h3>
      <div className="form-field form-field--toggle settings-switch-row">
        <span className="settings-switch-row__text">
          <span className="toggle-label" id="settings-inventory-mode-label">
            Inventory mode
          </span>
          <span className="admin-panel__description settings-switch-row__hint" data-testid="inventory-mode-note">
            {isOn ? 'On: sales take stock from lots.' : 'Off. Turn it On after your opening stock (L-000) is confirmed.'}
          </span>
        </span>
        <button
          type="button"
          className={`toggle${isOn ? ' toggle--on' : ''}`}
          role="switch"
          aria-checked={isOn}
          aria-labelledby="settings-inventory-mode-label"
          disabled
          data-testid="inventory-mode-switch"
        >
          <span className="toggle__thumb" />
        </button>
      </div>
      <p className="admin-panel__description">
        {isOn
          ? 'Every sale takes stock from lots (earliest expiry first); the stock numbers on products come from the lots.'
          : 'While Off, the shop works exactly as before: checkout, orders and the stock numbers on products are not changed by lots.'}
      </p>
      <button
        type="button"
        className="button button--secondary"
        onClick={() => navigate({ search: '?tab=inventory&inv=mode' })}
        data-testid="inventory-mode-open"
      >
        {isOn ? 'Inventory mode settings' : 'Check and turn On…'}
      </button>
    </div>
  );
}

/** Batch 35 Part 6: "Show rider's phone to customers" — default Off. It
 *  only ever matters while an order is Out for delivery and Steadfast names
 *  the rider. app_settings can only be changed by the Super Admin (checked
 *  in the database) and every change is written to the Activity Log. */
function DeliveryTrackingPanel() {
  const { settings, refetch } = useProducts();
  const { showToast } = useToast();
  const [isSaving, setIsSaving] = useState(false);
  const isOn = settings.show_rider_phone === 'true';

  const handleToggle = async () => {
    setIsSaving(true);
    const { error } = await supabase
      .from('app_settings')
      .upsert([{ key: 'show_rider_phone', value: isOn ? 'false' : 'true' }], { onConflict: 'key' });
    setIsSaving(false);
    if (error) {
      console.error('Rider phone setting save failed:', error);
      showToast('Could not save. Please try again.', 'error');
      return;
    }
    await refetch();
    showToast(isOn ? "Rider's phone hidden from customers" : "Rider's phone shown to customers");
  };

  return (
    <div className="admin-panel">
      <h3 className="admin-panel__title">Delivery</h3>
      <div className="form-field form-field--toggle settings-switch-row">
        <span className="settings-switch-row__text">
          <span className="toggle-label" id="settings-rider-phone-label">
            Show rider&apos;s phone to customers
          </span>
          <span className="admin-panel__description settings-switch-row__hint">Only while the order is Out for delivery.</span>
        </span>
        <button
          type="button"
          className={`toggle${isOn ? ' toggle--on' : ''}`}
          onClick={() => void handleToggle()}
          role="switch"
          aria-checked={isOn}
          aria-labelledby="settings-rider-phone-label"
          disabled={isSaving}
          data-testid="rider-phone-switch"
        >
          <span className="toggle__thumb" />
        </button>
      </div>
    </div>
  );
}

/** bKash advance-payment number + the two delivery zone fees (Batch 18) —
 *  the same app_settings rows place_order() reads server-side
 *  (migration-021), so a change here takes effect for both what the
 *  customer sees at checkout and what the order is actually priced at. */
function OrderPaymentSettingsPanel() {
  const { settings, refetch } = useProducts();
  const { showToast } = useToast();

  const [bkashNumber, setBkashNumber] = useState('');
  const [feeInsideDhaka, setFeeInsideDhaka] = useState('');
  const [feeOutsideDhaka, setFeeOutsideDhaka] = useState('');
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    setBkashNumber(settings.shop_bkash_number);
    setFeeInsideDhaka(settings.delivery_fee_inside_dhaka);
    setFeeOutsideDhaka(settings.delivery_fee_outside_dhaka);
  }, [settings]);

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    const inside = Number(feeInsideDhaka);
    const outside = Number(feeOutsideDhaka);
    if (!Number.isFinite(inside) || inside < 0 || !Number.isFinite(outside) || outside < 0) {
      showToast('Delivery fees must be a positive number', 'error');
      return;
    }
    setIsSaving(true);
    const { error } = await supabase.from('app_settings').upsert(
      [
        { key: 'shop_bkash_number', value: bkashNumber.trim() },
        { key: 'delivery_fee_inside_dhaka', value: String(inside) },
        { key: 'delivery_fee_outside_dhaka', value: String(outside) },
      ],
      { onConflict: 'key' }
    );
    setIsSaving(false);
    if (error) {
      console.error('Order payment settings save failed:', error);
      showToast('Could not save. Please try again.', 'error');
      return;
    }
    await refetch();
    showToast('Saved');
  };

  return (
    <div className="admin-panel">
      <h3 className="admin-panel__title">Orders: Payment &amp; Delivery</h3>
      <p className="admin-panel__description">
        The number customers send advance payment to with bKash or Nagad — the shop gets both on
        this one number (leave blank to hide bKash and Nagad at checkout), and the delivery fee for
        each zone.
      </p>
      <form onSubmit={handleSave} className="form" noValidate>
        <div className="form-field">
          <label className="form-label" htmlFor="settings-bkash-number">
            bKash / Nagad number
          </label>
          <input
            id="settings-bkash-number"
            type="text"
            className="form-input"
            placeholder="01XXXXXXXXX"
            value={bkashNumber}
            onChange={(e) => setBkashNumber(e.target.value)}
          />
        </div>
        <div className="form-row">
          <div className="form-field">
            <label className="form-label" htmlFor="settings-fee-inside">
              Inside Dhaka fee (৳)
            </label>
            <MoneyInput
              id="settings-fee-inside"
              min="0"
              value={feeInsideDhaka}
              onChange={(e) => setFeeInsideDhaka(e.target.value)}
            />
          </div>
          <div className="form-field">
            <label className="form-label" htmlFor="settings-fee-outside">
              Outside Dhaka fee (৳)
            </label>
            <MoneyInput
              id="settings-fee-outside"
              min="0"
              value={feeOutsideDhaka}
              onChange={(e) => setFeeOutsideDhaka(e.target.value)}
            />
          </div>
        </div>
        <button type="submit" className="button button--primary" disabled={isSaving}>
          {isSaving ? <span className="spinner" aria-hidden="true" /> : 'Save'}
        </button>
      </form>
    </div>
  );
}

/** Facebook Pixel + GA4 Measurement IDs (Batch 19 Part 2) — blank means that
 *  tracker never loads on the site at all, no errors either way. */
function AdTrackingSettingsPanel() {
  const { settings, refetch } = useProducts();
  const { showToast } = useToast();

  const [fbPixelId, setFbPixelId] = useState('');
  const [gaMeasurementId, setGaMeasurementId] = useState('');
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    setFbPixelId(settings.fb_pixel_id);
    setGaMeasurementId(settings.ga_measurement_id);
  }, [settings]);

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    setIsSaving(true);
    const { error } = await supabase.from('app_settings').upsert(
      [
        { key: 'fb_pixel_id', value: fbPixelId.trim() },
        { key: 'ga_measurement_id', value: gaMeasurementId.trim() },
      ],
      { onConflict: 'key' }
    );
    setIsSaving(false);
    if (error) {
      console.error('Ad tracking settings save failed:', error);
      showToast('Could not save. Please try again.', 'error');
      return;
    }
    await refetch();
    showToast('Saved');
  };

  return (
    <div className="admin-panel">
      <h3 className="admin-panel__title">Facebook Pixel &amp; Google Analytics</h3>
      <p className="admin-panel__description">
        Paste the IDs from your Facebook Events Manager and Google Analytics here. Leave a field
        blank to keep that tracker turned off — nothing loads on the site until you fill it in.
      </p>
      <form onSubmit={handleSave} className="form" noValidate>
        <div className="form-field">
          <label className="form-label" htmlFor="settings-fb-pixel">
            Facebook Pixel ID
          </label>
          <input
            id="settings-fb-pixel"
            type="text"
            className="form-input"
            placeholder="123456789012345"
            value={fbPixelId}
            onChange={(e) => setFbPixelId(e.target.value)}
          />
        </div>
        <div className="form-field">
          <label className="form-label" htmlFor="settings-ga-id">
            Google Analytics Measurement ID
          </label>
          <input
            id="settings-ga-id"
            type="text"
            className="form-input"
            placeholder="G-XXXXXXXXXX"
            value={gaMeasurementId}
            onChange={(e) => setGaMeasurementId(e.target.value)}
          />
        </div>
        <button type="submit" className="button button--primary" disabled={isSaving}>
          {isSaving ? <span className="spinner" aria-hidden="true" /> : 'Save'}
        </button>
      </form>
    </div>
  );
}

export function SettingsTab() {
  const { signOut } = useAuth();
  const { showToast } = useToast();
  const navigate = useNavigate();

  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [isSavingPassword, setIsSavingPassword] = useState(false);
  const [isSigningOut, setIsSigningOut] = useState(false);

  const handleChangePassword = async (e: FormEvent) => {
    e.preventDefault();
    setPasswordError(null);
    if (newPassword.length < PASSWORD_MIN_LENGTH) {
      setPasswordError(`Password must be at least ${PASSWORD_MIN_LENGTH} characters`);
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordError('Passwords do not match');
      return;
    }
    setIsSavingPassword(true);
    const { error } = await supabase.auth.updateUser({ password: newPassword });
    setIsSavingPassword(false);
    if (error) {
      setPasswordError('Could not update password. Please try again.');
      return;
    }
    setNewPassword('');
    setConfirmPassword('');
    showToast('Password updated');
  };

  const handleClearCache = () => {
    clearSwr();
    showToast('Saved data cleared');
  };

  const handleSignOut = async () => {
    setIsSigningOut(true);
    // Leave /admin first so ProtectedRoute doesn't read the intentional
    // sign-out as an expired session and show the wrong toast.
    navigate('/');
    await signOut();
  };

  const otherPanels = (
    <>
      <div className="admin-panel">
        <h3 className="admin-panel__title">Change Password</h3>
        <form onSubmit={handleChangePassword} className="form" noValidate>
          <div className="form-field">
            <label className="form-label" htmlFor="settings-new-password">
              New password
            </label>
            <input
              id="settings-new-password"
              type="password"
              className="form-input"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              autoComplete="new-password"
              minLength={PASSWORD_MIN_LENGTH}
            />
          </div>
          <div className="form-field">
            <label className="form-label" htmlFor="settings-confirm-password">
              Confirm password
            </label>
            <input
              id="settings-confirm-password"
              type="password"
              className="form-input"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              autoComplete="new-password"
              minLength={PASSWORD_MIN_LENGTH}
            />
          </div>
          {passwordError && (
            <p className="form-error" role="alert">
              {passwordError}
            </p>
          )}
          <button
            type="submit"
            className="button button--primary"
            disabled={isSavingPassword || newPassword === '' || confirmPassword === ''}
          >
            {isSavingPassword ? <span className="spinner" aria-hidden="true" /> : 'Save'}
          </button>
        </form>
      </div>

      <div className="admin-panel">
        <h3 className="admin-panel__title">Clear Saved Data</h3>
        <p className="admin-panel__description">
          Removes the offline copy of products stored on this device.
        </p>
        <button type="button" className="button button--secondary" onClick={handleClearCache}>
          Clear Saved Data
        </button>
      </div>

      <div className="admin-panel">
        <h3 className="admin-panel__title">Sign Out</h3>
        <button
          type="button"
          className="button button--secondary"
          onClick={handleSignOut}
          disabled={isSigningOut}
        >
          {isSigningOut ? <span className="spinner" aria-hidden="true" /> : 'Sign Out'}
        </button>
      </div>
    </>
  );

  // Batch 25 Part 4: a grouped list; each setting opens as its own page
  // (?sset=...). Every panel is the same one as before, only moved. The
  // banner, expert page and texts moved to Store design → Banner & Texts.
  const pages: SubPage[] = [
    { id: 'order-number', group: 'ORDERS', label: 'Order number format', icon: 'receipt', render: () => <OrderNumberPanel /> },
    {
      id: 'payment',
      group: 'ORDERS',
      label: 'Delivery fees and bKash',
      icon: 'orders',
      // Batch 48: the advance-payment discount card sits under the number.
      render: () => (
        <>
          <OrderPaymentSettingsPanel />
          <AdvanceDiscountPanel />
        </>
      ),
    },
    // Batch 51.
    { id: 'order-limit', group: 'ORDERS', label: 'Order limit and delivery times', icon: 'truck', render: () => <OrderLimitDeliveryPanel /> },
    { id: 'low-stock', group: 'ORDERS', label: 'Low-stock alert', icon: 'low-stock', render: () => <LowStockPanel /> },
    { id: 'whatsapp', group: 'ORDERS', label: 'Checkout WhatsApp number', icon: 'phone', render: () => <ShopWhatsAppPanel /> },
    // Batch 37.
    { id: 'invoice', group: 'ORDERS', label: 'Invoice', icon: 'receipt', render: () => <InvoiceSettingsPanel /> },
    // Batch 41 Part 4.
    { id: 'due-reminder', group: 'ORDERS', label: 'Due reminder message', icon: 'phone', render: () => <DueReminderPanel /> },
    // Fix 91.
    { id: 'social', group: 'SHOP', label: 'Social links', icon: 'external', render: () => <SocialLinksPanel /> },
    { id: 'courier', group: 'COURIER', label: 'Steadfast', icon: 'truck', render: () => <CourierPanel /> },
    { id: 'delivery', group: 'DELIVERY', label: "Rider's phone for customers", icon: 'truck', render: () => <DeliveryTrackingPanel /> },
    // Batch 38.
    { id: 'inventory', group: 'INVENTORY', label: 'Inventory mode', icon: 'inventory', detail: 'Off', render: () => <InventoryModePanel /> },
    { id: 'tracking', group: 'TRACKING', label: 'Facebook Pixel and Google Analytics', icon: 'chart', render: () => <AdTrackingSettingsPanel /> },
    { id: 'safety', group: 'SAFETY LOCKS', label: 'Safety Locks', icon: 'lock', render: () => <SafetyLocksPanel /> },
    // Batch 34 Part 1.
    { id: 'security', group: 'SECURITY', label: 'Two-step login', icon: 'shield', render: () => <TwoStepCard /> },
    { id: 'account', group: 'OTHER', label: 'Password, saved data, sign out', icon: 'profile', render: () => otherPanels },
  ];

  return (
    <section aria-label="Settings">
      <SubPages
        title="Settings"
        param="sset"
        pages={pages}
        footer={
          // Batch 31 Part 7 / Batch 32 Part 2: which version this phone / PC runs.
          <div className="adm-app-version">
            <p className="adm-app-version__number" data-testid="app-version">
              Version {appVersionNumber()}
            </p>
            <p className="adm-app-version__build" data-testid="app-build">
              Build {appBuild()}
            </p>
          </div>
        }
      />
    </section>
  );
}
