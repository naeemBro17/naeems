import { useEffect, useState } from 'react';
import { useAuth } from '../../contexts/AuthContext';
import { useProducts } from '../../contexts/ProductContext';
import { fetchOwed, type Owed } from '../../lib/inventory/netStock';

const NONE: ReadonlyMap<string, Owed> = new Map();

/**
 * Fix 160: the open "sold without stock" units per product / option, read
 * once when the screen opens. Only for staff with "View profit & costs"
 * while Inventory mode is On; empty otherwise (and on any failure), so the
 * screens show exactly what they showed before.
 */
export function useOwedStock(): { owed: ReadonlyMap<string, Owed>; inventoryOn: boolean } {
  const { can } = useAuth();
  const { settings } = useProducts();
  const allowed = can('view_profit_costs');
  const inventoryOn = settings.inventory_mode === 'true';
  const [owed, setOwed] = useState<ReadonlyMap<string, Owed>>(NONE);
  useEffect(() => {
    if (!allowed || !inventoryOn) {
      setOwed(NONE);
      return undefined;
    }
    let active = true;
    void fetchOwed().then((map) => {
      if (active) setOwed(map);
    });
    return () => {
      active = false;
    };
  }, [allowed, inventoryOn]);
  return { owed: allowed && inventoryOn ? owed : NONE, inventoryOn };
}

/** "−3 pcs" in near-black bold, "3 sold without stock" small and grey under it. */
export function OwedStock({ minus, note }: { minus: string; note: string }) {
  return (
    <span className="adm-owed" data-testid="owed-stock">
      <b className="adm-owed__net">{minus}</b>
      <span className="adm-owed__note">{note}</span>
    </span>
  );
}
