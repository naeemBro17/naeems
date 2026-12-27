import { useCallback, useEffect, useState } from 'react';
import { AdminFormPage } from '../AdminFormPage';
import { FINISHING_PHOTOS_LABEL, LOADING_TEXT_LABEL, ProductEditorForm, type ProductFormState } from '../ProductEditorForm';
import { useLeaveGuard } from '../LeaveGuard';
import { productPath } from '../../../lib/slugify';
import { fetchProductEditInfo, formatDhakaTime, type ProductEditInfo } from '../../../lib/staff';
import { useFullProduct } from '../../../hooks/useFullProduct';
import { useAuth } from '../../../contexts/AuthContext';
import { ProductSalesHistory } from '../ProductSalesHistory';

const FORM_ID = 'product-form';

type ProductTab = 'details' | 'sales';

interface ProductEditPageProps {
  /** null = Add product. */
  productId: string | null;
  onBack: () => void;
  /** After the first Save of a new product: open its Edit page. */
  onCreated: (productId: string) => void;
}

/** Batch 32 Part 3: /admin/products/new and /admin/products/:id/edit — the
 *  same product editor the Products tab always used, as a page.
 *  Fix 74.6: an existing product also has a Sales history tab. */
export function ProductEditPage({ productId, onBack, onCreated }: ProductEditPageProps) {
  const { markClean } = useLeaveGuard();
  const { can } = useAuth();
  // The product as it was when the page opened. The editor starts a fresh
  // form whenever its product changes, so a later refresh of the product
  // list must never swap it under the person typing. Fix 73.1: its FULL
  // row (with the long text, which the shared list leaves out), read for
  // this one product; the form shows only once it is here.
  const full = useFullProduct(productId);
  const product = full.product;
  const [editInfo, setEditInfo] = useState<ProductEditInfo | null>(null);
  const [state, setState] = useState<ProductFormState>({ canSave: false, isSaving: false, loadingText: true, finishingPhotos: false });
  const [tab, setTab] = useState<ProductTab>('details');
  const onState = useCallback((next: ProductFormState) => setState(next), []);

  useEffect(() => {
    if (productId === null) return;
    let alive = true;
    void fetchProductEditInfo().then((map) => {
      if (alive) setEditInfo(map.get(productId) ?? null);
    });
    return () => {
      alive = false;
    };
  }, [productId]);

  const isNew = productId === null;
  const missing = !isNew && full.status === 'missing';
  const failed = !isNew && full.status === 'failed';
  const ready = isNew || product !== null;
  const showTabs = !isNew && ready;
  const onSales = showTabs && tab === 'sales';

  return (
    <AdminFormPage
      title={isNew ? 'Add product' : 'Edit product'}
      subtitle={
        product && editInfo ? `Last updated by ${editInfo.lastEditedBy} · ${formatDhakaTime(editInfo.lastEditedAt)}` : undefined
      }
      backLabel="Back to products"
      onBack={onBack}
      testId="product-page"
      className="adm-ppage"
      secondary={product ? { label: 'View on site', href: productPath(product), testId: 'product-view-on-site' } : undefined}
      primary={
        ready && !onSales
          ? { label: state.loadingText ? LOADING_TEXT_LABEL : state.finishingPhotos ? FINISHING_PHOTOS_LABEL : isNew ? 'Add product' : 'Save changes', formId: FORM_ID, disabled: !state.canSave, busy: state.isSaving }
          : undefined
      }
    >
      {!ready && !missing && !failed && (
        <div className="adm-fpage__notice" role="status" aria-label="Loading">
          <span className="spinner spinner--large" aria-hidden="true" />
        </div>
      )}
      {missing && <p className="adm-fpage__notice">This product was not found. It may have been deleted.</p>}
      {failed && (
        <div className="adm-fpage__notice" role="alert" data-testid="product-load-failed">
          <p>Could not load this product. Check the connection and try again.</p>
          <button type="button" className="adm-btn" onClick={full.retry}>
            Try again
          </button>
        </div>
      )}
      {showTabs && (
        <div className="adm-ptabs" role="tablist" aria-label="Product">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'details'}
            className={`adm-ptabs__tab${tab === 'details' ? ' adm-ptabs__tab--on' : ''}`}
            onClick={() => setTab('details')}
            data-testid="product-tab-details"
          >
            Details
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'sales'}
            className={`adm-ptabs__tab${tab === 'sales' ? ' adm-ptabs__tab--on' : ''}`}
            onClick={() => setTab('sales')}
            data-testid="product-tab-sales"
          >
            Sales history
          </button>
        </div>
      )}
      {ready && (
        <div hidden={onSales}>
          <ProductEditorForm
            product={product}
            onSaved={(savedId) => {
              // Fix Part 3: Save keeps the page open; leaving is only via Back.
              if (isNew) onCreated(savedId);
              else markClean();
            }}
            onCancel={onBack}
            footerVariant="page"
            formId={FORM_ID}
            onState={onState}
          />
        </div>
      )}
      {onSales && productId && <ProductSalesHistory productId={productId} canSeeCosts={can('view_profit_costs')} />}
    </AdminFormPage>
  );
}
