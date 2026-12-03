import { useAdminEdit } from '../../../contexts/AdminEditContext';
import { BottomSheet } from '../../shared/BottomSheet';
import { ProductEditorForm } from '../ProductEditorForm';
import { useFullProduct } from '../../../hooks/useFullProduct';

/**
 * Full product editor opened from a card's "..." menu while Edit Mode is on.
 * Mounted once (in ViewerPage) and driven by AdminEditContext, so 100+ cards
 * don't each carry a form. Only the surrounding sheet chrome lives here —
 * the fields, validation and save all live in the shared ProductEditorForm,
 * the same component the /admin Products page uses (pages/ProductEditPage.tsx).
 */
export function ProductEditSheet() {
  const { editingProduct, closeProductEdit } = useAdminEdit();
  const isOpen = editingProduct !== null;
  // Fix 73.1: the card's row has no long text; the form edits the product's
  // full row, read when the sheet opens (spinner until then).
  const full = useFullProduct(editingProduct?.id ?? null);

  return (
    <BottomSheet isOpen={isOpen} onClose={closeProductEdit} title="Edit Product">
      {editingProduct && full.status === 'ready' && (
        <ProductEditorForm
          product={full.product}
          onSaved={closeProductEdit}
          onCancel={closeProductEdit}
          footerVariant="sheet"
        />
      )}
      {editingProduct && (full.status === 'loading' || full.status === 'idle') && (
        <div className="empty-state" role="status" aria-label="Loading" data-testid="product-sheet-loading">
          <span className="spinner spinner--large" aria-hidden="true" />
        </div>
      )}
      {editingProduct && full.status === 'missing' && (
        <div className="empty-state">
          <p className="empty-state__message">This product was not found. It may have been deleted.</p>
        </div>
      )}
      {editingProduct && full.status === 'failed' && (
        <div className="empty-state" role="alert">
          <p>Could not load this product. Check the connection and try again.</p>
          <button type="button" className="button button--secondary" onClick={full.retry}>
            Try again
          </button>
        </div>
      )}
    </BottomSheet>
  );
}
