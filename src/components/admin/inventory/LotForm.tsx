import { useCallback, useEffect, useMemo, useRef, useState, type FocusEvent as ReactFocusEvent, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { Link } from 'react-router-dom';
import { useToast } from '../../../hooks/useToast';
import { useAuth } from '../../../contexts/AuthContext';
import { useProducts } from '../../../contexts/ProductContext';
import { smartSearch } from '../../../lib/smartSearch';
import { Thumb, useProductThumbs } from './productThumbs';
import { allocateLot, rowUnits } from '../../../lib/inventory/allocation';
import {
  dhakaToday,
  fetchLot,
  fetchLots,
  fetchReceiptNos,
  fetchStockUnits,
  fetchSupplierNames,
  fetchSuppliers,
  saveLot,
  saveReceiptNo,
  saveSupplier,
  unitName,
} from '../../../lib/inventory/api';
import { buildLotTemplate, parseLotSheet, readLotFile, type LotImportProblem } from '../../../lib/inventory/lotExcel';
import { fetchAliases, saveAliases } from '../../../lib/inventory/lotPdf/aliases';
import { readInvoice, type Invoice } from '../../../lib/inventory/lotPdf/invoice';
import { aliasKey, supplierKey, type RememberedMatch } from '../../../lib/inventory/lotPdf/matching';
import { readPdfText } from '../../../lib/kaarbar/statementPdf';
import { saveBlob } from '../../../lib/inventory/xlsx';
import { fetchLotPayments, saveLotPayments } from '../../../lib/money/api';
import { moneyText, parseAmount } from '../../../lib/money/format';
import { fetchSuppliersData } from '../../../lib/suppliers/api';
import { summarise } from '../../../lib/suppliers/summary';
import { LotPaymentRows, newPayDraft, payRowsFrom, usePayAccounts, type PayDraft } from '../money/LotPayments';
import {
  LOT_CURRENCIES,
  type EntryUnit,
  type LotCurrency,
  type LotSavePayload,
  type LotSourceType,
  type LotSummary,
  type StockUnit,
  type StockUnitWord,
  type Supplier,
} from '../../../lib/inventory/types';
import { AdminPageHeader, EmptyState, SkeletonRows } from '../ui/AdminUi';
import { AdminIcon } from '../ui/AdminIcon';
import { COUNTRIES, OTHER_COUNTRY, matchCountry } from './countries';
import { LotPdfMatchSheet, type LineChoice } from './LotPdfMatchSheet';
import { LotReceipts } from './LotReceipts';
import { RenameSupplierDialog } from './RenameSupplierDialog';
import { lotTotalText } from '../../../lib/inventory/unitText';
import { useOwedStock } from '../OwedStock';
import { pickerMinusText } from '../../../lib/inventory/netStock';
import { lotWithReceipt, priceLooksWrong, similarLot } from '../../../lib/inventory/lotChecks';
import { useMediaQuery } from '../../../hooks/useMediaQuery';
import { formatLotDate } from './invFormat';
import '../../../styles/fix95-lot.css';
import '../../../styles/fix102-lot.css';
import '../../../styles/fix166.css';

interface ItemDraft {
  key: string;
  id?: string;
  productId: string;
  variantId: string | null;
  label: string;
  /** "Product · 30ml" for the screen (label keeps the old wording). */
  display: string;
  /** Packs or loose units, as typed. */
  qty: string;
  entryUnit: EntryUnit;
  packSize: number;
  stockUnit: StockUnitWord;
  /** Buy price per pack or per unit (as typed), in the lot's currency. */
  price: string;
  /** "MM/YYYY", or "" (Fix 95: set by the Month and Year dropdowns; one of
   *  the two alone is "MM/" or "/YYYY" and is refused on Save). */
  expiry: string;
}

interface CostDraft {
  key: string;
  id?: string;
  amount: string;
  date: string;
  note: string;
}

/** A supplier in the dropdown. id null = a name only typed on old lots. */
interface SupplierChoice {
  id: string | null;
  name: string;
  country: string;
  /** What is owed now (null when not known: not the Super Admin). */
  owed: number | null;
}

/** Fix 95: how this lot was paid (saved as the same "Paid for this lot"
 *  rows as before). multi = more than one payment row (an older lot). */
type PayMode = 'full' | 'later' | 'part' | 'multi';

let draftKey = 0;
const nextKey = () => `d${(draftKey += 1)}`;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;
const COST_CHIPS = ['Customs', 'Carrying', 'Packaging', 'Travel', 'Other'] as const;

/** "2027-03" → "03/2027". */
export function expiryToText(yyyyMm: string): string {
  const m = /^(\d{4})-(\d{2})/.exec(yyyyMm);
  return m ? `${m[2]}/${m[1]}` : '';
}

/** "3/2027", "03-2027", "2027-03" → "2027-03"; "" → ""; anything else → null. */
export function expiryFromText(text: string): string | null {
  const t = text.trim();
  if (t === '') return '';
  let m = /^(\d{1,2})\s*[/\-.]\s*(\d{4})$/.exec(t);
  if (m) {
    const month = Number(m[1]);
    return month >= 1 && month <= 12 ? `${m[2]}-${String(month).padStart(2, '0')}` : null;
  }
  m = /^(\d{4})\s*[/\-.]\s*(\d{1,2})$/.exec(t);
  if (m) {
    const month = Number(m[2]);
    return month >= 1 && month <= 12 ? `${m[1]}-${String(month).padStart(2, '0')}` : null;
  }
  return null;
}

/** "03/2027" → { month: '03', year: '2027' } (either may be ''). */
function expiryParts(expiry: string): { month: string; year: string } {
  const [month = '', year = ''] = expiry.split('/');
  return { month, year };
}

/** Back to the stored text: both → "MM/YYYY", none → "". */
function expiryJoin(month: string, year: string): string {
  return month === '' && year === '' ? '' : `${month}/${year}`;
}

function displayName(unit: Pick<StockUnit, 'product_name' | 'option_label'>): string {
  return unit.option_label ? `${unit.product_name} · ${unit.option_label}` : unit.product_name;
}

function draftFromUnit(unit: StockUnit, qty = '1', price = '', expiry = ''): ItemDraft {
  return {
    key: nextKey(),
    productId: unit.product_id,
    variantId: unit.variant_id,
    label: unitName(unit),
    display: displayName(unit),
    qty,
    entryUnit: 'pack',
    packSize: unit.pack_size,
    stockUnit: unit.stock_unit,
    price,
    expiry,
  };
}

const unitKey = (productId: string, variantId: string | null) => `${productId}:${variantId ?? ''}`;

/**
 * New / edit lot (Batch 38; Batch 45: compact layout; Fix 95: redesign;
 * Fix 166: the approved new layout, an optional receipt number and two
 * warnings that never block Save).
 * Four sections — Where it came from, Products, Other costs, Payment — and
 * a summary card with Save lot (the only orange element). What is saved is
 * exactly as before: the same inventory_save_lot payload and the same
 * "Paid for this lot" rows. The same form edits every lot, the opening lot
 * (L-000) too — the parts that make no sense for it are hidden.
 */
export function LotForm({
  lotId,
  addKey = null,
  onBack,
  onSaved,
}: {
  lotId: string | null;
  /** Batch 62: a new lot starts with this product ("<productId>:<variantId>"). */
  addKey?: string | null;
  onBack: () => void;
  onSaved: (id: string) => void;
}) {
  const { showToast } = useToast();
  const { isAdmin } = useAuth();
  const { refetch: refetchProducts } = useProducts();
  const [units, setUnits] = useState<StockUnit[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [code, setCode] = useState<string | null>(null);
  const [isOpening, setIsOpening] = useState(false);
  const [source, setSource] = useState<LotSourceType>('import');
  const [country, setCountry] = useState('Australia');
  const [isOtherCountry, setIsOtherCountry] = useState(false);
  const [isCountryOpen, setIsCountryOpen] = useState(false);
  // Batch 77: a country picked by hand is never replaced by the supplier's.
  const countryByHand = useRef(false);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [supplierNames, setSupplierNames] = useState<string[]>([]);
  const [owedById, setOwedById] = useState<Map<string, number> | null>(null);
  const [lotsList, setLotsList] = useState<LotSummary[]>([]);
  const [supplier, setSupplier] = useState('');
  const [isSupplierOpen, setIsSupplierOpen] = useState(false);
  // The list filters only while typing; clicking the field shows everyone.
  const [isSupplierTyping, setIsSupplierTyping] = useState(false);
  const [supplierIndex, setSupplierIndex] = useState(0);
  const [isRenameOpen, setIsRenameOpen] = useState(false);
  const [lotDate, setLotDate] = useState(dhakaToday());
  const [currency, setCurrency] = useState<LotCurrency>('BDT');
  const [rate, setRate] = useState('1');
  const [isRateOpen, setIsRateOpen] = useState(false);
  const [notes, setNotes] = useState('');
  const [isNotesOpen, setIsNotesOpen] = useState(false);
  const [costsPending, setCostsPending] = useState(false);
  const [items, setItems] = useState<ItemDraft[]>([]);
  // Fix 95: rows added from the search show at the top, newest first (the
  // lot still saves them in the order they were added, as before).
  const [addedOrder, setAddedOrder] = useState<string[]>([]);
  const [costs, setCosts] = useState<CostDraft[]>([]);
  const [query, setQuery] = useState('');
  const [resultIndex, setResultIndex] = useState(0);
  const [isResultsOpen, setIsResultsOpen] = useState(false);
  const [importProblems, setImportProblems] = useState<LotImportProblem[]>([]);
  const [isImporting, setIsImporting] = useState(false);
  // Fix 153: a supplier's invoice PDF (read here, never uploaded).
  const [pdfInvoice, setPdfInvoice] = useState<Invoice | null>(null);
  const [pdfRemembered, setPdfRemembered] = useState<Map<string, RememberedMatch>>(new Map());
  const [pdfAliasesMissing, setPdfAliasesMissing] = useState(false);
  const [isPdfOpen, setIsPdfOpen] = useState(false);
  const [isReadingPdf, setIsReadingPdf] = useState(false);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const [pdfNote, setPdfNote] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const payAccounts = usePayAccounts();
  const [payMode, setPayMode] = useState<PayMode>('later');
  const [payAccount, setPayAccount] = useState('');
  const [payAmount, setPayAmount] = useState('');
  const [payDate, setPayDate] = useState(dhakaToday());
  // "Paid in full" pays the landed total; a full payment loaded from an
  // edited lot keeps its saved amount until "Paid in full" is clicked again.
  const [payFollowsTotal, setPayFollowsTotal] = useState(true);
  const [payDrafts, setPayDrafts] = useState<PayDraft[]>([]);
  const [payLoaded, setPayLoaded] = useState('[]');
  // Fix 166: receipt numbers, read on their own. undefined = still reading,
  // null = the column is not there yet (the box is hidden).
  const [receiptNos, setReceiptNos] = useState<Map<string, string> | null | undefined>(undefined);
  const [receiptNo, setReceiptNo] = useState('');
  const receiptLoaded = useRef('');
  const [isRecentOpen, setIsRecentOpen] = useState(false);
  const [recentIndex, setRecentIndex] = useState(0);
  // A text box has the focus: the phone keyboard is open, the save bar steps aside.
  const [isTyping, setIsTyping] = useState(false);
  const isWide = useMediaQuery('(min-width: 1024px)');
  const loaded = useRef(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const pdfRef = useRef<HTMLInputElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  // Fix 102: the card just added flashes once (1.6 s), then the class goes.
  const [flashKey, setFlashKey] = useState<string | null>(null);
  const flashTimer = useRef<number | null>(null);
  const flash = (key: string) => {
    if (flashTimer.current !== null) window.clearTimeout(flashTimer.current);
    setFlashKey(key);
    flashTimer.current = window.setTimeout(() => {
      flashTimer.current = null;
      setFlashKey(null);
    }, 1600);
  };
  useEffect(
    () => () => {
      if (flashTimer.current !== null) window.clearTimeout(flashTimer.current);
    },
    []
  );
  // The new card comes into view only when it is off screen.
  useEffect(() => {
    if (!flashKey) return;
    const card = document.querySelector<HTMLElement>(`[data-f102-key="${flashKey}"]`);
    if (!card) return;
    const box = card.getBoundingClientRect();
    if (box.top >= 0 && box.bottom <= window.innerHeight) return;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    card.scrollIntoView({ block: 'nearest', behavior: reduce ? 'auto' : 'smooth' });
  }, [flashKey]);

  useEffect(() => {
    if (loaded.current) return;
    loaded.current = true;
    void (async () => {
      const [stock, supplierList, names, lotRows, nos] = await Promise.all([fetchStockUnits(), fetchSuppliers(), fetchSupplierNames(), fetchLots(), fetchReceiptNos()]);
      if (stock.kind !== 'ready') {
        setLoadError(stock.kind === 'error' ? stock.message : 'The inventory database step has not been run.');
        return;
      }
      setSuppliers(supplierList);
      setSupplierNames(names);
      setLotsList(lotRows.kind === 'ready' ? lotRows.data : []);
      setReceiptNos(nos);
      if (lotId && nos) {
        receiptLoaded.current = nos.get(lotId) ?? '';
        setReceiptNo(receiptLoaded.current);
      }
      const byKey = new Map(stock.data.map((u) => [unitKey(u.product_id, u.variant_id), u]));
      if (lotId) {
        const lot = await fetchLot(lotId);
        if (lot.kind !== 'ready' || !lot.data) {
          setLoadError(lot.kind === 'error' ? lot.message : 'Lot not found.');
          return;
        }
        const d = lot.data;
        setCode(d.code);
        setIsOpening(d.kind === 'opening');
        if (d.kind !== 'opening') {
          const pays = await fetchLotPayments(d.id);
          if (pays.kind === 'ready') {
            const drafts = pays.data.rows.map((r) => ({ ...newPayDraft(r.account_id, r.date), amount: String(r.amount) }));
            setPayDrafts(drafts);
            setPayLoaded(JSON.stringify(payRowsFrom(drafts).rows));
            if (pays.data.rows.length === 1) {
              const only = pays.data.rows[0];
              setPayMode(Math.abs(only.amount - pays.data.landed) < 0.005 ? 'full' : 'part');
              setPayAccount(only.account_id);
              setPayAmount(String(only.amount));
              setPayDate(only.date);
              setPayFollowsTotal(false);
            } else if (pays.data.rows.length > 1) {
              setPayMode('multi');
            }
          }
        }
        setSource(d.source_type ?? 'import');
        setCountry(d.country);
        setIsOtherCountry(d.country.trim() !== '' && matchCountry(d.country) === null);
        setSupplier(d.supplier);
        setLotDate(d.lot_date);
        setCurrency(d.currency);
        setRate(String(d.exchange_rate));
        setIsRateOpen(d.currency !== 'BDT');
        setNotes(d.notes);
        setIsNotesOpen(d.notes.trim() !== '' || (d.source_type ?? 'import') !== 'import');
        setCostsPending(d.costs_pending);
        setItems(
          d.lot_items.map((i) => {
            const unit = byKey.get(unitKey(i.product_id, i.variant_id));
            const packSize = Math.max(1, Number(i.pack_size) || 1);
            const entryUnit: EntryUnit = packSize > 1 && i.entry_unit === 'unit' ? 'unit' : 'pack';
            return {
              key: nextKey(),
              id: i.id,
              productId: i.product_id,
              variantId: i.variant_id,
              label: unit ? unitName(unit) : 'Unknown product',
              display: unit ? displayName(unit) : 'Unknown product',
              qty: String(entryUnit === 'pack' ? i.qty / packSize : i.qty),
              entryUnit,
              packSize,
              stockUnit: unit?.stock_unit ?? 'pcs',
              price: String(Number(i.unit_price_foreign)),
              expiry: i.expiry_date ? expiryToText(i.expiry_date.slice(0, 7)) : '',
            };
          })
        );
        setCosts(
          d.lot_costs
            .filter((c) => c.cost_type === 'other')
            .map((c) => ({ key: nextKey(), id: c.id, amount: String(c.amount_bdt), date: c.cost_date ?? '', note: c.note }))
        );
      }
      if (!lotId && addKey) {
        const start = byKey.get(addKey.includes(':') ? addKey : `${addKey}:`);
        if (start) setItems([draftFromUnit(start)]);
      }
      setUnits(stock.data);
    })();
  }, [lotId, addKey]);

  // What is owed to each supplier (the Suppliers tab's own numbers; only
  // the Super Admin can read them).
  useEffect(() => {
    if (!isAdmin) return;
    void fetchSuppliersData().then((answer) => {
      if (answer.kind !== 'ready') return;
      setOwedById(new Map(answer.data.suppliers.map((row) => [row.id, summarise(row).owed])));
    });
  }, [isAdmin]);

  // The default "paid from" account: Bank, else the first (as before).
  useEffect(() => {
    if (payAccount === '' && payAccounts.length > 0) setPayAccount(payAccounts.find((a) => a.kind === 'bank')?.id ?? payAccounts[0].id);
  }, [payAccount, payAccounts]);

  /** The small photo of each product / size; never the full-size photo. */
  const thumbs = useProductThumbs();

  /** Buying price per unit (৳) of the newest lot with each product / size
   *  (this lot left out). */
  const lastBuyPerUnit = useMemo(() => {
    const map = new Map<string, number>();
    for (const lot of lotsList) {
      if (lot.id === lotId) continue;
      for (const item of lot.lot_items) {
        const key = unitKey(item.product_id, item.variant_id);
        const qty = Number(item.qty);
        if (map.has(key) || !(qty > 0)) continue;
        const value = Number(item.buy_value_bdt) > 0 ? Number(item.buy_value_bdt) : qty * Number(item.unit_price_bdt);
        if (value > 0) map.set(key, value / qty);
      }
    }
    return map;
  }, [lotsList, lotId]);

  /** Batch 70: word by word, any order (lib/smartSearch.ts). */
  const searchUnits = useCallback(
    (q: string): StockUnit[] => (!units || q.trim() === '' ? [] : smartSearch(units, q, (u) => `${unitName(u)} ${u.sku}`).slice(0, 20)),
    [units]
  );
  const results = useMemo(() => searchUnits(query), [query, searchUnits]);
  // Fix 164: each result's stock, with the same minus as the Products list.
  const { owed, inventoryOn } = useOwedStock();
  const stockText = (u: StockUnit): string | null => {
    const minus = owed.size > 0 ? pickerMinusText(u.site_stock, owed.get(unitKey(u.product_id, u.variant_id)), inventoryOn) : null;
    if (minus) return `stock ${minus}`;
    return u.site_stock === null ? null : `stock ${u.site_stock}`;
  };

  const effectiveRate = currency === 'BDT' ? '1' : rate;
  const preview = useMemo(
    () =>
      items.length === 0
        ? null
        : allocateLot(
            items.map((i) => ({
              qty: Number(i.qty),
              entryUnit: i.entryUnit,
              packSize: i.packSize,
              unitPriceForeign: i.price.replace(/,/g, '').trim() === '' ? '0' : i.price.replace(/,/g, '').trim(),
              label: i.label,
            })),
            costs.map((c) => ({ costType: 'other' as const, amountBdt: c.amount.trim() === '' ? '0' : c.amount.replace(/,/g, '') })),
            effectiveRate
          ),
    [items, costs, effectiveRate]
  );
  // Batch 62: the total says each row's own unit word ("2 pcs, 300 ml").
  const totalUnits = useMemo(
    () =>
      lotTotalText(
        items.map((i) => ({
          units: Number.isInteger(Number(i.qty)) && Number(i.qty) > 0 ? rowUnits(Number(i.qty), i.entryUnit, i.packSize) : 0,
          unit: i.stockUnit,
        }))
      ),
    [items]
  );

  /** The supplier dropdown: every supplier, plus names only typed on old lots. */
  const supplierChoices = useMemo((): SupplierChoice[] => {
    const list: SupplierChoice[] = suppliers.map((s) => ({ id: s.id, name: s.name, country: s.country, owed: owedById?.get(s.id) ?? null }));
    const known = new Set(list.map((s) => s.name.trim().toLowerCase()));
    for (const name of supplierNames) {
      if (!known.has(name.trim().toLowerCase())) list.push({ id: null, name, country: '', owed: null });
    }
    return list.sort((a, b) => a.name.localeCompare(b.name));
  }, [suppliers, supplierNames, owedById]);

  const typed = supplier.trim();
  const filteredSuppliers = useMemo(() => {
    const q = isSupplierTyping ? typed.toLowerCase() : '';
    return q === '' ? supplierChoices : supplierChoices.filter((s) => s.name.toLowerCase().includes(q) || s.country.toLowerCase().includes(q));
  }, [supplierChoices, typed, isSupplierTyping]);
  const exactSupplier = supplierChoices.find((s) => s.name.trim().toLowerCase() === typed.toLowerCase()) ?? null;
  const offerNewSupplier = isSupplierTyping && typed !== '' && !exactSupplier;
  const supplierOptionCount = filteredSuppliers.length + (offerNewSupplier ? 1 : 0);

  /** Up to 4 suppliers of the newest lots. */
  const recentSuppliers = useMemo(() => {
    const seen = new Set<string>();
    const out: { name: string; date: string }[] = [];
    for (const lot of lotsList) {
      const name = lot.supplier.trim();
      if (!name || seen.has(name.toLowerCase())) continue;
      seen.add(name.toLowerCase());
      out.push({ name, date: lot.lot_date });
      if (out.length === 4) break;
    }
    return out;
  }, [lotsList]);

  const addItem = (unit: StockUnit) => {
    const draft = draftFromUnit(unit);
    setItems((list) => [...list, draft]);
    setAddedOrder((order) => [draft.key, ...order]);
    flash(draft.key);
    setQuery('');
    setResultIndex(0);
    setIsResultsOpen(false);
    searchRef.current?.focus();
  };
  const patchItem = (key: string, patch: Partial<ItemDraft>) =>
    setItems((list) => list.map((i) => (i.key === key ? { ...i, ...patch } : i)));
  const patchCost = (key: string, patch: Partial<CostDraft>) =>
    setCosts((list) => list.map((c) => (c.key === key ? { ...c, ...patch } : c)));

  const handleTemplate = async () => {
    if (!units) return;
    try {
      saveBlob(await buildLotTemplate(units), `lot-template-${dhakaToday()}.xlsx`);
    } catch {
      showToast('Could not make the template.', 'error');
    }
  };

  const handleImport = async (file: File | undefined) => {
    if (!file || !units) return;
    setIsImporting(true);
    try {
      const sheet = await readLotFile(file);
      const answer = parseLotSheet(sheet, units);
      const drafts = answer.rows.map((r) => draftFromUnit(r.unit, String(r.qty), r.price, r.expiry ? expiryToText(r.expiry) : ''));
      setItems((list) => [...list, ...drafts]);
      if (drafts.length > 0) flash(drafts[drafts.length - 1].key);
      setImportProblems(answer.problems);
      showToast(
        `${answer.rows.length} row${answer.rows.length === 1 ? '' : 's'} added from the file${answer.problems.length ? `, ${answer.problems.length} to check` : ''}. Nothing is saved until Save lot.`
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not read the file.', 'error');
    }
    setIsImporting(false);
    if (fileRef.current) fileRef.current.value = '';
  };

  /** Fix 153: read the invoice, then "Match the products" (nothing changes
   *  in the form until its Add button). */
  const handlePdf = async (file: File | undefined) => {
    if (pdfRef.current) pdfRef.current.value = '';
    if (!file || !units) return;
    setIsReadingPdf(true);
    setPdfError(null);
    try {
      const pieces = await readPdfText(file).catch(() => null);
      if (!pieces) {
        setPdfError('This is not a PDF that can be opened. Nothing was added.');
        return;
      }
      const answer = readInvoice(pieces, dhakaToday());
      if (!answer.invoice) {
        setPdfError(answer.error);
        return;
      }
      const remembered = await fetchAliases(supplierKey(answer.invoice.supplierName));
      setPdfRemembered(remembered.kind === 'ready' ? remembered.map : new Map());
      setPdfAliasesMissing(remembered.kind === 'missing');
      setPdfInvoice(answer.invoice);
      setIsPdfOpen(true);
    } finally {
      setIsReadingPdf(false);
    }
  };

  const addFromPdf = (choices: LineChoice[]) => {
    const inv = pdfInvoice;
    if (!inv) return;
    const squash = (name: string) => name.replace(/\s+/g, '').toLowerCase();
    const known = supplierChoices.find((c) => squash(c.name) === squash(inv.supplierName));
    const supplierName = known ? known.name : inv.supplierName;
    setSupplier(supplierName);
    setIsSupplierTyping(false);
    const bd = matchCountry(inv.supplierCountry);
    setCountry(bd ? bd.name : inv.supplierCountry);
    setIsOtherCountry(!bd);
    setCurrency(inv.currency);
    setRate('1');
    setIsRateOpen(false);
    if (inv.date) setLotDate(inv.date);
    const line = `Invoice ${inv.invoiceNo} (${supplierName})`;
    setNotes((old) => (old.includes(line) ? old : old.trim() === '' ? line : `${old.trimEnd()}\n${line}`));
    setIsNotesOpen(true);
    // Fix 166: the invoice number fills an empty receipt number box.
    setReceiptNo((old) => (old.trim() === '' ? inv.invoiceNo : old));
    setPdfNote(inv.discountPercent > 0 || inv.shipping > 0 ? 'This invoice has a discount or shipping charge. Add it by hand under Other costs.' : null);

    const matched = choices.filter((c): c is { line: LineChoice['line']; unit: StockUnit } => c.unit !== null);
    const drafts = matched.map((c) => draftFromUnit(c.unit, String(c.line.qty), String(c.line.unitPrice), ''));
    setItems((list) => [...list, ...drafts]);
    if (drafts.length > 0) flash(drafts[drafts.length - 1].key);
    setImportProblems(choices.flatMap((c, i) => (c.unit ? [] : [{ row: i + 1, name: c.line.name, reason: 'Not matched' }])));
    setIsPdfOpen(false);
    showToast(
      `${drafts.length} product${drafts.length === 1 ? '' : 's'} added from the invoice${drafts.length < choices.length ? `, ${choices.length - drafts.length} not matched` : ''}. Nothing is saved until Save lot.`
    );
    void saveAliases(
      supplierKey(inv.supplierName),
      matched.map((c) => ({ alias_key: aliasKey(c.line.name), product_id: c.unit.product_id, variant_id: c.unit.variant_id }))
    );
  };

  const landedPaisa = preview && preview.ok ? Number(preview.buyTotalPaisa + preview.allocatedOtherPaisa) : null;
  const landed = landedPaisa !== null ? landedPaisa / 100 : null;

  /** The "Paid for this lot" rows the chosen payment stands for. */
  const currentPayDrafts = (): PayDraft[] => {
    if (payMode === 'multi') return payDrafts;
    if (payMode === 'later') return [];
    const amount = payMode === 'full' && payFollowsTotal ? (landed !== null ? String(landed) : '') : payAmount;
    return [{ ...newPayDraft(payAccount, payDate), amount }];
  };
  const paidNow = (() => {
    if (payMode === 'later') return 0;
    if (payMode === 'multi') return payDrafts.reduce((s, d) => s + (parseAmount(d.amount) ?? 0), 0);
    if (payMode === 'full' && payFollowsTotal) return landed ?? 0;
    return parseAmount(payAmount) ?? 0;
  })();

  const handleSave = async () => {
    setSaveError(null);
    if (items.length === 0) {
      setSaveError('Add at least one product to the lot.');
      return;
    }
    const badExpiry = items.find((i) => expiryFromText(i.expiry) === null);
    if (badExpiry) {
      setSaveError(`Expiry of ${badExpiry.label}: pick both the month and the year.`);
      return;
    }
    const noPrice = items.find((i) => i.price.trim() === '');
    if (noPrice) {
      setSaveError(`Enter the buying price for ${noPrice.label}.`);
      return;
    }
    if (preview && !preview.ok) {
      setSaveError(preview.error);
      return;
    }
    const payments = payRowsFrom(currentPayDrafts());
    if (!isOpening && payments.error) {
      setSaveError(payments.error);
      return;
    }
    setIsSaving(true);
    // A typed supplier name joins the supplier list (Money uses it for
    // "Pay what I owe"); an existing name is reused.
    let supplierId: string | null = null;
    const supplierName = isOpening ? '' : supplier.trim();
    if (supplierName) {
      const known = suppliers.find((s) => s.name.trim().toLowerCase() === supplierName.toLowerCase());
      if (known) supplierId = known.id;
      else {
        const added = await saveSupplier(supplierName, country.trim());
        if (added.ok && added.data) supplierId = added.data;
      }
    }
    const payload: LotSavePayload = {
      ...(lotId ? { id: lotId } : {}),
      source_type: source,
      country: isOpening ? '' : country.trim(),
      supplier: supplierName,
      supplier_id: supplierId,
      lot_date: lotDate,
      currency,
      exchange_rate: effectiveRate,
      costs_pending: costsPending,
      notes,
      items: items.map((i) => {
        const month = expiryFromText(i.expiry);
        return {
          ...(i.id ? { id: i.id } : {}),
          product_id: i.productId,
          variant_id: i.variantId,
          qty: Number(i.qty),
          entry_unit: i.entryUnit,
          unit_price_foreign: i.price.replace(/,/g, '').trim(),
          expiry_date: month ? `${month}-01` : null,
        };
      }),
      costs: costs
        .filter((c) => c.amount.trim() !== '')
        .map((c) => ({
          ...(c.id ? { id: c.id } : {}),
          cost_type: 'other' as const,
          amount_bdt: c.amount.replace(/,/g, '').trim(),
          cost_date: c.date || null,
          note: c.note.trim(),
        })),
    };
    const answer = await saveLot(payload);
    if (!answer.ok || !answer.data) {
      setIsSaving(false);
      setSaveError(answer.error ?? 'Could not save the lot.');
      return;
    }
    if (!isOpening && JSON.stringify(payments.rows) !== payLoaded) {
      const paid = await saveLotPayments(answer.data, payments.rows);
      if (!paid.ok) showToast(`The lot was saved, but not its payments: ${paid.error ?? 'try again on the lot page'}`, 'error');
    }
    // Fix 166: the receipt number has its own small function, only when it changed.
    if (!isOpening && receiptNos && receiptNo.trim() !== receiptLoaded.current.trim()) {
      const saved = await saveReceiptNo(answer.data, receiptNo.trim());
      if (!saved.ok) showToast(`The lot was saved, but not its receipt number: ${saved.error ?? 'try again on Edit lot'}`, 'error');
    }
    // Stock follows the lots: the admin screens get the new numbers.
    await refetchProducts();
    setIsSaving(false);
    showToast(lotId ? 'Lot saved' : 'Lot created');
    onSaved(answer.data);
  };

  const title = lotId ? 'Edit lot' : 'New lot';

  const header = (
    <AdminPageHeader
      title={title}
      onBack={onBack}
      titleAside={
        code ? (
          <span className="f95-code n66-code" data-testid="f95-lot-code">
            {code}
          </span>
        ) : undefined
      }
    />
  );

  if (loadError) {
    return (
      <section className="inv f95 n66" aria-label={title}>
        {header}
        <EmptyState icon="alert" title="Can’t open this lot" hint={loadError} />
      </section>
    );
  }
  if (!units) {
    return (
      <section className="inv f95 n66" aria-label={title}>
        {header}
        <SkeletonRows rows={5} thumb={false} />
      </section>
    );
  }

  const money = currency === 'BDT' ? '৳' : currency;
  /** Batch 77: a known supplier's country fills in by itself (still
   *  editable; a country picked by hand stays). */
  const fillCountry = (name: string) => {
    if (countryByHand.current) return;
    const known = supplierChoices.find((s) => s.name.trim().toLowerCase() === name.trim().toLowerCase());
    const match = known ? matchCountry(known.country) : null;
    if (match) {
      setCountry(match.name);
      setIsOtherCountry(false);
    }
  };
  // Typing: on a new lot an exact supplier name fills the country (as before).
  const typeSupplier = (name: string) => {
    setSupplier(name);
    setIsSupplierOpen(true);
    setIsSupplierTyping(true);
    setSupplierIndex(0);
    if (!lotId) fillCountry(name);
  };
  // Fix 95: picking a supplier from the list (or a Recent row) fills its country.
  const chooseSupplier = (name: string) => {
    setSupplier(name);
    setIsSupplierOpen(false);
    setIsSupplierTyping(false);
    fillCountry(name);
  };
  /** Opens the whole list, the current supplier highlighted. */
  const openSuppliers = () => {
    if (isSupplierOpen) return;
    setIsSupplierOpen(true);
    setIsSupplierTyping(false);
    setSupplierIndex(Math.max(0, supplierChoices.findIndex((s) => s.name.trim().toLowerCase() === typed.toLowerCase())));
  };
  const onSupplierKey = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!isSupplierOpen) {
        openSuppliers();
        return;
      }
      if (supplierOptionCount === 0) return;
      setSupplierIndex((i) => (e.key === 'ArrowDown' ? (i + 1) % supplierOptionCount : (i - 1 + supplierOptionCount) % supplierOptionCount));
    } else if (e.key === 'Enter') {
      if (!isSupplierOpen) return;
      e.preventDefault();
      const row = filteredSuppliers[supplierIndex];
      chooseSupplier(row ? row.name : typed);
    } else if (e.key === 'Escape') {
      setIsSupplierOpen(false);
    }
  };
  /** Fix 166: Recent is a closed box ("Pick"); the same keys as Supplier. */
  const openRecent = () => {
    setIsRecentOpen(true);
    setRecentIndex(Math.max(0, recentSuppliers.findIndex((r) => r.name.toLowerCase() === typed.toLowerCase())));
  };
  const pickRecent = (name: string) => {
    chooseSupplier(name);
    setIsRecentOpen(false);
  };
  const onRecentKey = (e: ReactKeyboardEvent<HTMLButtonElement>) => {
    const count = recentSuppliers.length;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!isRecentOpen) {
        openRecent();
        return;
      }
      if (count === 0) return;
      setRecentIndex((i) => (e.key === 'ArrowDown' ? (i + 1) % count : (i - 1 + count) % count));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (!isRecentOpen) {
        openRecent();
        return;
      }
      const row = recentSuppliers[recentIndex];
      if (row) pickRecent(row.name);
    } else if (e.key === 'Escape') {
      setIsRecentOpen(false);
    }
  };
  const onSearchKey = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      setIsResultsOpen(true);
      if (results.length === 0) return;
      setResultIndex((i) => (e.key === 'ArrowDown' ? (i + 1) % results.length : (i - 1 + results.length) % results.length));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const unit = results[resultIndex];
      if (unit) addItem(unit);
    } else if (e.key === 'Escape') {
      setIsResultsOpen(false);
    }
  };
  /** Fix 166: the phone keyboard is open while a text box has the focus. */
  const isTextBox = (el: EventTarget | null): boolean =>
    el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && !['checkbox', 'radio', 'button', 'file'].includes(el.type));
  const onFocusIn = (e: ReactFocusEvent<HTMLElement>) => setIsTyping(isTextBox(e.target));
  const onFocusOut = (e: ReactFocusEvent<HTMLElement>) => {
    if (!isTextBox(e.relatedTarget)) setIsTyping(false);
  };

  const chosenCountry = matchCountry(country);
  const currentSupplier = exactSupplier && exactSupplier.id ? exactSupplier : null;
  const supplierLabel = typed || 'the supplier';
  const productsPaisa = preview && preview.ok ? Number(preview.buyTotalPaisa) : null;
  const otherPaisa = preview && preview.ok ? Number(preview.allocatedOtherPaisa) : null;
  const owedNow = landed !== null ? Math.max(0, Math.round((landed - paidNow) * 100) / 100) : null;
  const missingPrices = items.filter((i) => i.price.trim() === '').length;
  const productCount = new Set(items.map((i) => unitKey(i.productId, i.variantId))).size;
  const newestKey = addedOrder.find((k) => items.some((i) => i.key === k)) ?? null;
  // Rows added from the search first (newest first), then the rest in order.
  const shownItems = [
    ...addedOrder.map((k) => items.find((i) => i.key === k)).filter((i): i is ItemDraft => i !== undefined),
    ...items.filter((i) => !addedOrder.includes(i.key)),
  ];
  const thisYear = Number(dhakaToday().slice(0, 4));
  const countLine = `${totalUnits} · ${productCount} product${productCount === 1 ? '' : 's'}`;
  const missingText = missingPrices > 0 ? `${missingPrices} product${missingPrices === 1 ? ' has' : 's have'} no buying price` : null;

  /** "BKB · 27 Dec 2026" of another lot. */
  const lotWhere = (other: LotSummary) => [other.supplier.trim(), formatLotDate(other.lot_date)].filter((t) => t !== '').join(' · ');
  const lotLink = (other: LotSummary) => (
    <Link to={`/admin?tab=inventory&inv=lot&lot=${other.id}`} target="_blank" rel="noopener" className="n66-lk" data-testid="n66-open-lot">
      Open {other.code}
    </Link>
  );
  // Fix 166 Part A3: two warnings that never block Save.
  const receiptTwin = !isOpening && receiptNos ? lotWithReceipt(receiptNo, supplier, lotsList, receiptNos, lotId) : null;
  const billTwin =
    !lotId && !isOpening
      ? similarLot(
          supplier,
          lotDate,
          items.map((i) => ({
            key: unitKey(i.productId, i.variantId),
            units: Number.isInteger(Number(i.qty)) && Number(i.qty) > 0 ? rowUnits(Number(i.qty), i.entryUnit, i.packSize) : 0,
          })),
          lotsList,
          lotId
        )
      : null;
  const shownBillTwin = billTwin && billTwin.lot.id !== receiptTwin?.id ? billTwin : null;
  const twinProducts = (other: LotSummary) => new Set(other.lot_items.map((i) => unitKey(i.product_id, i.variant_id))).size;
  const twinBuy = (other: LotSummary) =>
    other.lot_items.reduce((sum, i) => sum + Math.round((Number(i.buy_value_bdt) > 0 ? Number(i.buy_value_bdt) : Number(i.qty) * Number(i.unit_price_bdt)) * 100), 0) / 100;
  const receiptWarn = receiptTwin && (
    <div className="n66-warn" role="status" data-testid="n66-receipt-twin">
      <b>This receipt number is already in lot {receiptTwin.code}.</b>
      <br />
      {[lotWhere(receiptTwin), `${twinProducts(receiptTwin)} product${twinProducts(receiptTwin) === 1 ? '' : 's'}`, moneyText(twinBuy(receiptTwin))].filter((t) => t !== '').join(' · ')}
      {'  '}
      {lotLink(receiptTwin)}
    </div>
  );
  const billWarn = shownBillTwin && (
    <div className="n66-warn n66-warn--bill" role="status" data-testid="n66-bill-twin">
      <b>This looks like lot {shownBillTwin.lot.code}.</b>
      <br />
      {[lotWhere(shownBillTwin.lot), `${shownBillTwin.same} of ${shownBillTwin.of} products are the same`].filter((t) => t !== '').join(' · ')}
      {'  '}
      {lotLink(shownBillTwin.lot)}
    </div>
  );

  const accountSeg = (
    <div className="f95-seg n66-seg" role="group" aria-label="Paid from" data-testid="f95-pay-account">
      {payAccounts.map((a) => (
        <button key={a.id} type="button" aria-pressed={payAccount === a.id} onClick={() => setPayAccount(a.id)}>
          {a.name}
        </button>
      ))}
    </div>
  );

  const notesArea = (
    <div className="n66-more" data-testid="f95-notes">
      {!isOpening && (
        <label>
          <span className="n66-lab">Source</span>
          <select className="n66-f" value={source} onChange={(e) => setSource(e.target.value as LotSourceType)} aria-label="Source">
            <option value="import">Import (brought from abroad)</option>
            <option value="wholesale">Wholesale (bought here)</option>
            <option value="local">Local</option>
          </select>
        </label>
      )}
      <label>
        <span className="n66-lab">Notes</span>
        <textarea className="n66-f n66-f--area" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} aria-label="Notes" />
      </label>
    </div>
  );

  const chevron = (
    <span className="n66-cv" aria-hidden="true">
      <AdminIcon name="chevron-down" className="adm-icon--sm" />
    </span>
  );

  /* --------------------------------------------------- Where it came from */
  const whereCard = (
    <div className="f95-sec n66-card" data-testid="inv-lot-top">
      <div className="n66-h">
        <i className="n66-mk n66-blue" aria-hidden="true" />
        <h2>Where it came from</h2>
        {!isOpening && (
          <span className="n66-h__end">
            {currency} · rate {effectiveRate}{' '}
            <button type="button" className="n66-lk" onClick={() => setIsRateOpen((v) => !v)} aria-expanded={isRateOpen} data-testid="f95-rate-change">
              change
            </button>
          </span>
        )}
      </div>
      {isOpening ? (
        <>
          <p className="n66-sb">Your first lot: what was on your shelf on {lotDate}. Edit quantities, buying prices and expiry like any lot.</p>
          <label className="n66-gap">
            <span className="n66-lab">Date</span>
            <input className="n66-f" type="date" value={lotDate} onChange={(e) => setLotDate(e.target.value)} aria-label="Lot date" />
          </label>
          {notesArea}
        </>
      ) : (
        <>
          <div className="n66-g2">
            <div
              className="n66-combo"
              onBlur={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setIsSupplierOpen(false);
              }}
            >
              <span className="n66-lab" id="inv-supplier-label">
                Supplier
              </span>
              <input
                className="n66-f n66-f--cv"
                value={supplier}
                onChange={(e) => typeSupplier(e.target.value)}
                onClick={openSuppliers}
                onFocus={openSuppliers}
                onKeyDown={onSupplierKey}
                role="combobox"
                aria-expanded={isSupplierOpen}
                aria-controls="f95-supplier-list"
                aria-autocomplete="list"
                aria-labelledby="inv-supplier-label"
                placeholder="Pick or type"
                autoComplete="off"
                data-testid="inv-supplier"
              />
              {chevron}
              {isSupplierOpen && (
                <div className="n66-pop" role="listbox" id="f95-supplier-list" aria-label="Suppliers" data-testid="f95-supplier-list">
                  {filteredSuppliers.map((s, index) => (
                    <div
                      key={s.id ?? `name:${s.name}`}
                      role="option"
                      aria-selected={index === supplierIndex}
                      className={`n66-pop__row${index === supplierIndex ? ' n66-pop__row--on' : ''}`}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => chooseSupplier(s.name)}
                      data-testid="f95-supplier-option"
                    >
                      <span className="n66-pop__main">
                        <span className="n66-pop__name">{s.name}</span>
                        <span className="n66-pop__sub">{s.country || 'No country set'}</span>
                      </span>
                      {s.owed !== null && <span className={`n66-pop__end${s.owed > 0 ? ' n66-red' : ''}`}>{s.owed > 0 ? `you owe ${moneyText(s.owed)}` : 'Paid'}</span>}
                    </div>
                  ))}
                  {offerNewSupplier && (
                    <div
                      role="option"
                      aria-selected={supplierIndex === filteredSuppliers.length}
                      className={`n66-pop__row${supplierIndex === filteredSuppliers.length ? ' n66-pop__row--on' : ''}`}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => chooseSupplier(typed)}
                      data-testid="f95-supplier-add"
                    >
                      <span className="n66-pop__main">
                        <span className="n66-pop__name">+ Add new supplier “{typed}”</span>
                        <span className="n66-pop__sub">Saved with the country when you save the lot</span>
                      </span>
                    </div>
                  )}
                  {supplierOptionCount === 0 && <p className="n66-pop__empty">No suppliers yet. Type a name to add one.</p>}
                </div>
              )}
            </div>

            <div
              className="n66-combo"
              onBlur={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setIsCountryOpen(false);
              }}
            >
              <span className="n66-lab" id="inv-country-label">
                Country
              </span>
              {isOtherCountry ? (
                <>
                  <input
                    className="n66-f n66-f--cv"
                    value={country}
                    onChange={(e) => {
                      countryByHand.current = true;
                      setCountry(e.target.value);
                    }}
                    aria-labelledby="inv-country-label"
                    placeholder="Country name"
                    data-testid="inv-country-other"
                  />
                  <button
                    type="button"
                    className="n66-x n66-combo__btn"
                    aria-label="Pick a country from the list"
                    onClick={() => {
                      setIsOtherCountry(false);
                      setIsCountryOpen(true);
                    }}
                  >
                    <AdminIcon name="chevron-down" className="adm-icon--sm" />
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    className="n66-f n66-f--cv n66-f--btn"
                    aria-haspopup="listbox"
                    aria-expanded={isCountryOpen}
                    aria-labelledby="inv-country-label"
                    onClick={() => setIsCountryOpen((v) => !v)}
                    data-testid="inv-country"
                  >
                    {chosenCountry ? (
                      <span className="f95-ctry">
                        {chosenCountry.flag}
                        {chosenCountry.name}
                      </span>
                    ) : (
                      <span className="n66-dim">{country || 'Pick'}</span>
                    )}
                  </button>
                  {chevron}
                </>
              )}
              {isCountryOpen && (
                <div className="n66-pop" role="listbox" aria-label="Country" data-testid="inv-country-list">
                  {COUNTRIES.map((c) => (
                    <div
                      key={c.name}
                      role="option"
                      aria-selected={chosenCountry?.name === c.name}
                      className={`n66-pop__row${chosenCountry?.name === c.name ? ' n66-pop__row--on' : ''}`}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => {
                        countryByHand.current = true;
                        setCountry(c.name);
                        setIsCountryOpen(false);
                      }}
                    >
                      <span className="f95-ctry">
                        {c.flag}
                        {c.name}
                      </span>
                    </div>
                  ))}
                  <div
                    role="option"
                    aria-selected={false}
                    className="n66-pop__row"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      setIsOtherCountry(true);
                      setIsCountryOpen(false);
                      if (matchCountry(country)) setCountry('');
                    }}
                  >
                    {OTHER_COUNTRY} (type a name)
                  </div>
                </div>
              )}
            </div>
          </div>

          <div className="n66-g2">
            <label>
              <span className="n66-lab">Date</span>
              <input className="n66-f" type="date" value={lotDate} onChange={(e) => setLotDate(e.target.value)} aria-label="Lot date" />
            </label>
            <div
              className="n66-combo"
              data-testid="f95-recent"
              onBlur={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setIsRecentOpen(false);
              }}
            >
              <span className="n66-lab" id="n66-recent-label">
                Recent
              </span>
              <button
                type="button"
                className="n66-f n66-f--cv n66-f--btn"
                aria-haspopup="listbox"
                aria-expanded={isRecentOpen}
                aria-controls="n66-recent-list"
                aria-labelledby="n66-recent-label"
                onClick={() => (isRecentOpen ? setIsRecentOpen(false) : openRecent())}
                onKeyDown={onRecentKey}
                disabled={recentSuppliers.length === 0}
                data-testid="n66-recent-box"
              >
                <span className={recentSuppliers.length === 0 ? 'n66-dim' : undefined}>{recentSuppliers.length === 0 ? 'None yet' : 'Pick'}</span>
              </button>
              {chevron}
              {isRecentOpen && (
                <div className="n66-pop" role="listbox" id="n66-recent-list" aria-label="Recent suppliers" data-testid="n66-recent-list">
                  {recentSuppliers.map((r, index) => (
                    <div
                      key={r.name}
                      role="option"
                      aria-selected={index === recentIndex}
                      className={`n66-pop__row${index === recentIndex ? ' n66-pop__row--on' : ''}`}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => pickRecent(r.name)}
                      data-testid="f95-recent-chip"
                    >
                      <span className="n66-pop__name">{r.name}</span>
                      <span className="n66-pop__end n66-dim">{formatLotDate(r.date).slice(0, -5)}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
          {isAdmin && currentSupplier && (
            <button type="button" className="n66-lk n66-gap-s" onClick={() => setIsRenameOpen(true)} data-testid="inv-supplier-rename">
              Rename {currentSupplier.name}
            </button>
          )}
          {isRateOpen && (
            <div className="n66-g2 n66-gap-s">
              <label>
                <span className="n66-lab">Currency</span>
                <select className="n66-f" value={currency} onChange={(e) => setCurrency(e.target.value as LotCurrency)} aria-label="Currency">
                  {LOT_CURRENCIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                <span className="n66-lab">Taka for 1 {currency}</span>
                <input
                  className="n66-f"
                  inputMode="decimal"
                  value={currency === 'BDT' ? '1' : rate}
                  onChange={(e) => setRate(e.target.value)}
                  disabled={currency === 'BDT'}
                  aria-label={`Taka for 1 ${currency}`}
                />
              </label>
            </div>
          )}
        </>
      )}
    </div>
  );

  /* ------------------------------------------------------------- Products */
  const productsBlock = (
    <div className="f95-sec f102-products n66-products" data-testid="inv-products">
      <div className="n66-ptitle">
        <h2>Products</h2>
        <span className="n66-ptitle__m">{items.length === 0 ? 'Search to add what you bought' : countLine}</span>
        <span className="n66-ptitle__e">
          <input ref={fileRef} type="file" accept=".xlsx,.csv,text/csv" hidden onChange={(e) => void handleImport(e.target.files?.[0])} data-testid="inv-import-input" />
          <button type="button" className="n66-lk" onClick={() => fileRef.current?.click()} disabled={isImporting} aria-label="Import from Excel" data-testid="inv-import">
            {isImporting ? 'Reading…' : isWide ? 'Import from Excel' : 'Excel'}
          </button>
          <span aria-hidden="true"> · </span>
          <button type="button" className="n66-lk n66-lk--mut" onClick={() => void handleTemplate()} data-testid="inv-template">
            template
          </button>
          {!lotId && !isOpening && (
            <>
              <span aria-hidden="true"> · </span>
              <input ref={pdfRef} type="file" accept=".pdf,application/pdf" hidden onChange={(e) => void handlePdf(e.target.files?.[0])} data-testid="inv-pdf-input" />
              <button type="button" className="n66-lk" onClick={() => pdfRef.current?.click()} disabled={isReadingPdf || !units} aria-label="Import from PDF" data-testid="inv-pdf">
                {isReadingPdf ? 'Reading…' : isWide ? 'Import from PDF' : 'PDF'}
              </button>
            </>
          )}
        </span>
      </div>
      <div
        className="n66-search"
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setIsResultsOpen(false);
        }}
      >
        <span className="n66-search__icon" aria-hidden="true">
          <AdminIcon name="search" className="adm-icon--sm" />
        </span>
        <input
          ref={searchRef}
          type="search"
          className="n66-f n66-f--search"
          placeholder="Search product to add"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setResultIndex(0);
            setIsResultsOpen(true);
          }}
          onFocus={() => setIsResultsOpen(true)}
          onKeyDown={onSearchKey}
          role="combobox"
          aria-expanded={isResultsOpen && results.length > 0}
          aria-controls="f95-results"
          aria-autocomplete="list"
          autoComplete="off"
          aria-label="Search product to add"
        />
        {isResultsOpen && results.length > 0 && (
          <div className="n66-pop" role="listbox" id="f95-results" aria-label="Products" data-testid="inv-picker">
            {results.map((u, index) => {
              const last = lastBuyPerUnit.get(unitKey(u.product_id, u.variant_id));
              return (
                <div
                  key={unitKey(u.product_id, u.variant_id)}
                  role="option"
                  aria-selected={index === resultIndex}
                  className={`n66-pop__row${index === resultIndex ? ' n66-pop__row--on' : ''}`}
                  onMouseDown={(e) => e.preventDefault()}
                  onMouseEnter={() => setResultIndex(index)}
                  onClick={() => addItem(u)}
                  data-testid="inv-picker-row"
                >
                  <Thumb url={thumbs.get(unitKey(u.product_id, u.variant_id)) ?? null} name={u.product_name} />
                  <span className="n66-pop__main">
                    <span className="n66-pop__name">{displayName(u)}</span>
                    <span className="n66-pop__sub">
                      {u.sku}
                      {u.pack_size > 1 ? ` · pack of ${u.pack_size} ${u.stock_unit}` : ''}
                      {stockText(u) && (
                        <>
                          {' · '}
                          <span className={stockText(u)?.includes('−') ? 'adm-picker-minus' : undefined} data-testid="inv-picker-stock">
                            {stockText(u)}
                          </span>
                        </>
                      )}
                    </span>
                  </span>
                  {last !== undefined && <span className="n66-pop__end n66-dim">last bought {moneyText(Math.round(last * u.pack_size * 100) / 100)}</span>}
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div className="f102-tray n66-tbl" data-testid="f102-tray">
        {shownItems.length > 0 && (
          <div className="n66-r n66-r--hd" aria-hidden="true">
            <span />
            <span>Product</span>
            <span>Qty</span>
            <span>Buying price / pc</span>
            <span>Expiry</span>
            <span className="n66-rt">Cost per pc</span>
            <span className="n66-rt">Row total</span>
            <span />
          </div>
        )}
        {shownItems.length === 0 && <p className="n66-empty">No products yet. Search above, or import from Excel.</p>}
        {shownItems.map((item) => {
          const inUnits = item.packSize > 1 && item.entryUnit === 'unit';
          const per = inUnits ? item.stockUnit : item.packSize > 1 ? 'pack' : 'pc';
          const index = items.indexOf(item);
          const row = preview?.ok ? preview.rows[index] : null;
          const noPrice = item.price.trim() === '';
          const last = lastBuyPerUnit.get(unitKey(item.productId, item.variantId));
          const lastShown = last !== undefined ? Math.round(last * (inUnits ? 1 : item.packSize) * 100) / 100 : null;
          const { month, year } = expiryParts(item.expiry);
          const badExpiry = expiryFromText(item.expiry) === null;
          const years = Array.from({ length: 7 }, (_, i) => String(thisYear + i));
          if (year && !years.includes(year)) years.unshift(year);
          const qtyNumber = Number(item.qty);
          const isNew = item.key === newestKey;
          const addedNow = addedOrder.includes(item.key);
          const priceNumber = Number(item.price.replace(/,/g, '').trim());
          const rowTotal = Number.isFinite(qtyNumber) && Number.isFinite(priceNumber) && !noPrice ? Math.round(qtyNumber * priceNumber * 100) / 100 : null;
          const checkPrice = !noPrice && lastShown !== null && row !== null && priceLooksWrong(row.buyUnitBdt, last);
          const unitWord = item.packSize > 1 ? item.stockUnit : 'pc';
          return (
            <div
              key={item.key}
              className={`f102-pcard n66-r${item.key === flashKey ? ' is-flash' : ''}`}
              data-testid="inv-item"
              data-new={isNew ? 'true' : undefined}
              data-f102-key={item.key}
            >
              <Thumb url={thumbs.get(unitKey(item.productId, item.variantId)) ?? null} name={item.display} />
              <div className="f102-pcard__name n66-r__nm">
                {addedNow && <span className="f102-new">NEW</span>}
                <div className="n66-nm" title={item.display}>
                  {item.display}
                </div>
                <div className="n66-sb n66-r__sub">
                  <span>{noPrice ? 'No price yet' : lastShown !== null ? `Last bought ${moneyText(lastShown)}` : 'First time bought'}</span>
                  {item.packSize > 1 && (
                    <select
                      className="n66-unit"
                      value={item.entryUnit}
                      onChange={(e) => patchItem(item.key, { entryUnit: e.target.value as EntryUnit })}
                      aria-label={`Enter ${item.label} in`}
                      data-testid="inv-entry-unit"
                    >
                      <option value="pack">in packs of {item.packSize} {item.stockUnit}</option>
                      <option value="unit">in loose {item.stockUnit}</option>
                    </select>
                  )}
                  {per !== 'pc' && <span>price per {per}</span>}
                </div>
              </div>
              <div className="n66-r__qty">
                <div className="n66-st">
                  <button
                    type="button"
                    aria-label={`One less ${item.label}`}
                    onClick={() => patchItem(item.key, { qty: String(Number.isFinite(qtyNumber) && qtyNumber > 1 ? Math.floor(qtyNumber) - 1 : 1) })}
                  >
                    −
                  </button>
                  <input inputMode="numeric" value={item.qty} onChange={(e) => patchItem(item.key, { qty: e.target.value })} aria-label={`Qty of ${item.label}`} placeholder="Qty" />
                  <button
                    type="button"
                    aria-label={`One more ${item.label}`}
                    onClick={() => patchItem(item.key, { qty: String(Number.isFinite(qtyNumber) && qtyNumber >= 0 ? Math.floor(qtyNumber) + 1 : 1) })}
                  >
                    +
                  </button>
                </div>
              </div>
              <div className="n66-r__price">
                <div className={`n66-money${money.length > 1 ? ' n66-money--code' : ''}`}>
                  <span aria-hidden="true">{money}</span>
                  <input
                    className={`n66-f${noPrice ? ' n66-f--bad' : ''}`}
                    inputMode="decimal"
                    value={item.price}
                    onChange={(e) => patchItem(item.key, { price: e.target.value })}
                    aria-label={`Buying price per ${per} of ${item.label} (${money})`}
                    placeholder="price?"
                  />
                </div>
              </div>
              <div className="n66-r__exp n66-ex">
                <select
                  className={`n66-f n66-f--sel${badExpiry ? ' n66-f--bad' : ''}`}
                  value={month}
                  onChange={(e) => patchItem(item.key, { expiry: expiryJoin(e.target.value, year) })}
                  aria-label={`Expiry month of ${item.label}`}
                  aria-invalid={badExpiry}
                >
                  <option value="">Mon</option>
                  {MONTHS.map((m, i) => (
                    <option key={m} value={String(i + 1).padStart(2, '0')}>
                      {m}
                    </option>
                  ))}
                </select>
                <select
                  className={`n66-f n66-f--sel${badExpiry ? ' n66-f--bad' : ''}`}
                  value={year}
                  onChange={(e) => patchItem(item.key, { expiry: expiryJoin(month, e.target.value) })}
                  aria-label={`Expiry year of ${item.label}`}
                  aria-invalid={badExpiry}
                >
                  <option value="">Year</option>
                  {years.map((y) => (
                    <option key={y} value={y}>
                      {y}
                    </option>
                  ))}
                </select>
              </div>
              <div className="n66-r__cost n66-rt" data-testid="inv-item-calc">
                {row && !noPrice ? (
                  <>
                    {moneyText(Math.round(row.landedUnitBdt * 100) / 100)}
                    {row.otherUnitBdt > 0 && (
                      <small className="n66-r__split">
                        {moneyText(Math.round(row.buyUnitBdt * 100) / 100).replace('৳', '')} + {moneyText(Math.round(row.otherUnitBdt * 100) / 100).replace('৳', '')} other
                      </small>
                    )}
                    <small className="n66-r__per">cost per {unitWord}</small>
                  </>
                ) : (
                  <span className="n66-dim">-</span>
                )}
              </div>
              <div className="n66-r__tot n66-rt">{rowTotal === null ? <span className="n66-dim">-</span> : money === '৳' ? moneyText(rowTotal) : `${money} ${rowTotal}`}</div>
              <button
                type="button"
                className="n66-x"
                aria-label={`Remove ${item.label}`}
                onClick={() => {
                  setItems((l) => l.filter((x) => x.key !== item.key));
                  setAddedOrder((order) => order.filter((k) => k !== item.key));
                }}
              >
                <AdminIcon name="close" className="adm-icon--sm" />
              </button>
              {checkPrice && lastShown !== null && (
                <p className="n66-pwarn" data-testid="n66-price-check">
                  Last time {moneyText(lastShown)}. Please check this price.
                </p>
              )}
            </div>
          );
        })}
        {shownItems.length > 0 && (
          <div className="n66-foot">
            Products total
            <b data-testid="f95-products-total">{productsPaisa !== null ? moneyText(productsPaisa / 100) : '-'}</b>
          </div>
        )}
      </div>
      {pdfError && (
        <p className="n66-error" role="alert" data-testid="inv-pdf-error">
          {pdfError}
        </p>
      )}
      {pdfNote && (
        <p className="lpm-note" data-testid="inv-pdf-note">
          {pdfNote}
        </p>
      )}
      {importProblems.length > 0 && (
        <div className="inv-issues inv-issues--bad n66-issues" data-testid="inv-import-problems" role="alert">
          <p>
            <b>
              {importProblems.length} row{importProblems.length === 1 ? '' : 's'} not added
            </b>
          </p>
          <ul>
            {importProblems.map((p) => (
              <li key={`${p.row}-${p.name}`}>
                Row {p.row} · {p.name}: {p.reason}
              </li>
            ))}
          </ul>
          <button type="button" className="inv-link" onClick={() => setImportProblems([])}>
            Hide
          </button>
        </div>
      )}
      {preview && !preview.ok && (
        <p className="n66-error" role="alert">
          {preview.error}
        </p>
      )}
      {!isWide && billWarn}
    </div>
  );

  /* ---------------------------------------------------------- Other costs */
  const costsCard = !isOpening && (
    <div className="f95-sec n66-card" data-testid="f95-costs">
      <div className="n66-h">
        <i className="n66-mk n66-amb" aria-hidden="true" />
        <h2>Other costs</h2>
        <span className="n66-h__end">Shared by price</span>
      </div>
      <div className="n66-chips">
        {COST_CHIPS.map((chip) => (
          <button
            key={chip}
            type="button"
            className="n66-chip"
            onClick={() => setCosts((l) => [...l, { key: nextKey(), amount: '', date: lotDate || dhakaToday(), note: chip === 'Other' ? '' : chip }])}
            data-testid={chip === 'Other' ? 'inv-add-other-cost' : undefined}
          >
            + {chip}
          </button>
        ))}
      </div>
      {costs.map((c) => (
        <div key={c.key} className="n66-cost" data-testid="inv-cost-other">
          <input className="n66-f" value={c.note} onChange={(e) => patchCost(c.key, { note: e.target.value })} placeholder="What (customs…)" aria-label="Cost note" />
          <div className="n66-money">
            <span aria-hidden="true">৳</span>
            <input className="n66-f" inputMode="decimal" value={c.amount} onChange={(e) => patchCost(c.key, { amount: e.target.value })} aria-label="Other cost amount" placeholder="amount" />
          </div>
          <input className="n66-f n66-cost__date" type="date" value={c.date} onChange={(e) => patchCost(c.key, { date: e.target.value })} aria-label="Cost date" />
          <button type="button" className="n66-x" aria-label="Remove cost" onClick={() => setCosts((l) => l.filter((x) => x.key !== c.key))}>
            <AdminIcon name="close" className="adm-icon--sm" />
          </button>
        </div>
      ))}
      <label className="n66-ck">
        <input type="checkbox" checked={costsPending} onChange={(e) => setCostsPending(e.target.checked)} />
        Costs pending (some bills have not arrived yet)
      </label>
    </div>
  );

  /* -------------------------------------------------------------- Payment */
  const payCard = !isOpening && (
    <div className="f95-sec n66-card" data-testid="inv-lot-paid">
      <div className="n66-h">
        <i className="n66-mk n66-grn" aria-hidden="true" />
        <h2>Payment to {supplierLabel}</h2>
        <span className="n66-h__end">
          <button type="button" className="n66-lk" onClick={() => setIsNotesOpen((v) => !v)} aria-expanded={isNotesOpen} data-testid="f95-notes-toggle">
            Notes · {isNotesOpen ? 'hide' : notes.trim() !== '' || source !== 'import' ? 'show' : 'add'}
          </button>
        </span>
      </div>
      {payMode === 'multi' ? (
        <>
          <p className="n66-sb n66-gap-under">This lot was paid in more than one payment. Change them here.</p>
          <LotPaymentRows drafts={payDrafts} accounts={payAccounts} onChange={setPayDrafts} landed={landed} />
        </>
      ) : (
        <>
          <div className="n66-opt" role="group" aria-label="How you paid">
            <button
              type="button"
              aria-pressed={payMode === 'full'}
              onClick={() => {
                setPayMode('full');
                setPayFollowsTotal(true);
              }}
              data-testid="f95-pay-full"
            >
              Paid in full
            </button>
            <button type="button" aria-pressed={payMode === 'later'} onClick={() => setPayMode('later')} data-testid="f95-pay-later">
              Pay later
            </button>
            <button
              type="button"
              aria-pressed={payMode === 'part'}
              onClick={() => {
                if (payMode === 'full' && !payFollowsTotal) setPayFollowsTotal(true);
                setPayMode('part');
              }}
              data-testid="f95-pay-part"
            >
              Part paid
            </button>
          </div>
          {(payMode === 'full' || payMode === 'part') && (
            <div className={`n66-pay${payMode === 'part' ? ' n66-pay--part' : ''}`}>
              {payMode === 'part' && (
                <div className="n66-pay__amt">
                  <span className="n66-lab">Amount paid</span>
                  <div className="n66-money">
                    <span aria-hidden="true">৳</span>
                    <input className="n66-f" inputMode="decimal" value={payAmount} onChange={(e) => setPayAmount(e.target.value)} aria-label="Amount paid" placeholder="amount" />
                  </div>
                </div>
              )}
              <div className="n66-pay__from">
                <span className="n66-lab">Paid from</span>
                {accountSeg}
              </div>
              <div className="n66-pay__date">
                <span className="n66-lab">Paid on</span>
                <input className="n66-f" type="date" value={payDate} max={dhakaToday()} onChange={(e) => setPayDate(e.target.value)} aria-label="Date paid" />
              </div>
            </div>
          )}
          {payMode !== 'later' && (
            <button
              type="button"
              className="n66-lk n66-lk--mut n66-split"
              onClick={() => {
                setPayDrafts(currentPayDrafts());
                setPayMode('multi');
              }}
              data-testid="f95-pay-split"
            >
              Paid in more than one payment?
            </button>
          )}
        </>
      )}
      {isNotesOpen && notesArea}
    </div>
  );

  /* ------------------------------------------------------- Receipt number */
  const receiptCard = isOpening ? null : receiptNos ? (
    <div className="f95-sec n66-card" data-testid="n66-receipt">
      <div className="n66-rec">
        <label>
          <span className="n66-lab">Receipt number (optional)</span>
          <input className="n66-f" value={receiptNo} onChange={(e) => setReceiptNo(e.target.value)} maxLength={60} autoComplete="off" data-testid="n66-receipt-no" />
        </label>
        {receiptWarn}
      </div>
      {lotId ? (
        <div className="n66-gap">
          <span className="n66-lab">Receipts</span>
          <LotReceipts lotId={lotId} />
        </div>
      ) : (
        <p className="n66-sb n66-gap-s">Add receipt files after the lot is saved (on the lot page).</p>
      )}
    </div>
  ) : lotId && receiptNos === null ? (
    <div className="f95-sec n66-card">
      <div className="n66-h">
        <i className="n66-mk n66-gry" aria-hidden="true" />
        <h2>Receipts</h2>
      </div>
      <LotReceipts lotId={lotId} />
    </div>
  ) : null;

  /* -------------------------------------------------------------- Summary */
  const saveButton = (
    <button type="button" className="n66-save" onClick={() => void handleSave()} disabled={isSaving} data-testid="inv-save-lot">
      {isSaving ? <span className="spinner" aria-hidden="true" /> : 'Save lot'}
    </button>
  );
  const summaryCard = (
    <aside className="f95-sum n66-card n66-sum" aria-label="Lot summary" data-testid="f95-summary">
      <div data-testid="inv-lot-total">
        <div className="n66-lab n66-lab--caps">Landed total</div>
        <div className="n66-big" data-testid="f95-landed">
          {landed !== null ? moneyText(landed) : '-'}
        </div>
        <div className="n66-sb n66-sum__count">{countLine}</div>
      </div>
      <div className="n66-ln">
        Products
        <b>{productsPaisa !== null ? moneyText(productsPaisa / 100) : '-'}</b>
      </div>
      {!isOpening && (
        <div className="n66-ln">
          Other costs
          <b>{otherPaisa !== null ? moneyText(otherPaisa / 100) : '-'}</b>
        </div>
      )}
      {!isOpening && (
        <div className="n66-ln">
          Paid to {supplierLabel}
          <b data-testid="f95-paid">{moneyText(paidNow)}</b>
        </div>
      )}
      {!isOpening &&
        (owedNow ? (
          <div className="n66-owe">
            Still owed to {supplierLabel}
            <b data-testid="f95-owed">{moneyText(owedNow)}</b>
          </div>
        ) : (
          <div className="n66-ln">
            Still owed to {supplierLabel}
            <b className="n66-dim" data-testid="f95-owed">
              {moneyText(owedNow ?? 0)}
            </b>
          </div>
        ))}
      {isWide && billWarn}
      {isWide && missingText && (
        <p className="n66-bad" data-testid="f95-missing-price">
          {missingText}
        </p>
      )}
      {isWide && saveError && (
        <p className="n66-error" role="alert" data-testid="inv-save-error">
          {saveError}
        </p>
      )}
      {isWide && saveButton}
      <button type="button" className="n66-cancel" onClick={onBack}>
        Cancel
      </button>
    </aside>
  );

  /* ----------------------------------------------- phone: the save bar */
  const saveBar = (
    <div className={`n66-lbar${isTyping ? ' n66-lbar--away' : ''}`} data-testid="n66-lot-bar">
      <div className="n66-lbar__lead">
        <small>{countLine}</small>
        <b>{landed !== null ? moneyText(landed) : '-'}</b>
        {saveError ? (
          <small className="n66-red" role="alert" data-testid="inv-save-error">
            {saveError}
          </small>
        ) : (
          missingText && (
            <small className="n66-red" data-testid="f95-missing-price">
              {missingText}
            </small>
          )
        )}
      </div>
      {saveButton}
    </div>
  );

  return (
    <section className="inv f95 f95-lotform n66 n66-lot" aria-label={title} onFocus={onFocusIn} onBlur={onFocusOut}>
      {header}
      {isWide ? (
        <div className="n66-new">
          <div className="n66-col">
            {productsBlock}
            {(costsCard || payCard) && (
              <div className="n66-two">
                {costsCard}
                {payCard}
              </div>
            )}
            {receiptCard}
          </div>
          <div className="n66-col n66-side">
            {whereCard}
            {summaryCard}
          </div>
        </div>
      ) : (
        <div className="n66-col">
          {whereCard}
          {productsBlock}
          {costsCard}
          {payCard}
          {receiptCard}
          {summaryCard}
          <div className="n66-lbar-space" aria-hidden="true" />
        </div>
      )}
      {!isWide && saveBar}

      {isRenameOpen && currentSupplier?.id && (
        <RenameSupplierDialog
          supplierId={currentSupplier.id}
          currentName={currentSupplier.name}
          onClose={() => setIsRenameOpen(false)}
          onRenamed={(newName, lots) => {
            const oldName = currentSupplier.name;
            setIsRenameOpen(false);
            setSupplier(newName);
            setSuppliers((list) => list.map((s) => (s.id === currentSupplier.id ? { ...s, name: newName } : s)));
            setSupplierNames((list) => list.map((n) => (n.trim().toLowerCase() === oldName.trim().toLowerCase() ? newName : n)));
            setLotsList((list) => list.map((l) => (l.supplier_id === currentSupplier.id ? { ...l, supplier: newName } : l)));
            showToast(`Renamed to ${newName} (${lots} lot${lots === 1 ? '' : 's'})`);
          }}
        />
      )}

      {pdfInvoice && units && (
        <LotPdfMatchSheet
          isOpen={isPdfOpen}
          lines={pdfInvoice.lines}
          units={units}
          remembered={pdfRemembered}
          rememberNote={pdfAliasesMissing ? 'Your matches can’t be remembered for next time yet: needs the latest database update.' : null}
          search={searchUnits}
          onCancel={() => setIsPdfOpen(false)}
          onAdd={addFromPdf}
        />
      )}
    </section>
  );
}
