import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ExternalLink,
  Minus,
  Package,
  Pencil,
  Plus,
} from 'lucide-react';
import { adjustConsumable, listConsumables } from '../../api/consumables';
import { ApiError } from '../../api/client';
import {
  CONSUMABLE_CATEGORY_LABELS,
  Consumable,
  ConsumableCategory,
} from '../../types/consumable';
import { formatCurrencyCents } from '../../utils/format';
import { ConsumableEditorModal } from './ConsumableEditorModal';

interface ConsumablesViewProps {
  readOnly?: boolean;
  initialConsumableId?: string | null;
  jumpNonce?: number | null;
  onJumpConsumed?: (nonce: number) => void;
  onOpenAsset?: (assetId: string) => void;
  onOpenMaintenance?: (taskId: string) => void;
}

const CATEGORIES = Object.keys(CONSUMABLE_CATEGORY_LABELS) as ConsumableCategory[];

function safeHttpUrl(url: string): string | null {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.href : null;
  } catch {
    return null;
  }
}

export function ConsumablesView({
  readOnly = false,
  initialConsumableId = null,
  jumpNonce = null,
  onJumpConsumed,
  onOpenAsset,
  onOpenMaintenance,
}: ConsumablesViewProps) {
  const [items, setItems] = useState<Consumable[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [categoryFilter, setCategoryFilter] = useState('');
  const [lowStockOnly, setLowStockOnly] = useState(false);
  const [highlightedId, setHighlightedId] = useState<string | null>(null);
  const [editorItem, setEditorItem] = useState<Consumable | null | 'create'>(null);
  const [adjustingIds, setAdjustingIds] = useState<Set<string>>(() => new Set());
  const itemRefs = useRef(new Map<string, HTMLDivElement>());
  const pendingScrollIdRef = useRef<string | null>(null);
  const requestSeqRef = useRef(0);
  const loadedUnfilteredRef = useRef(false);

  const load = useCallback(async () => {
    const seq = ++requestSeqRef.current;
    const isUnfiltered = categoryFilter === '' && !lowStockOnly;
    loadedUnfilteredRef.current = false;
    setLoading(true);
    setError(null);
    try {
      const list = await listConsumables({
        category: categoryFilter || undefined,
        low_stock: lowStockOnly || undefined,
      });
      if (seq !== requestSeqRef.current) return;
      loadedUnfilteredRef.current = isUnfiltered;
      setItems(list);
    } catch (err) {
      if (seq !== requestSeqRef.current) return;
      setError(err instanceof ApiError ? err.message : 'Failed to load consumables.');
    } finally {
      if (seq === requestSeqRef.current) {
        setLoading(false);
      }
    }
  }, [categoryFilter, lowStockOnly]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (initialConsumableId && jumpNonce != null) {
      const filtersAlreadyClear = categoryFilter === '' && !lowStockOnly;
      setCategoryFilter('');
      setLowStockOnly(false);
      setHighlightedId(initialConsumableId);
      const existingEl = itemRefs.current.get(initialConsumableId);
      if (filtersAlreadyClear && !loading && existingEl) {
        existingEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
        pendingScrollIdRef.current = null;
      } else {
        pendingScrollIdRef.current = initialConsumableId;
      }
      onJumpConsumed?.(jumpNonce);
    }
  }, [initialConsumableId, jumpNonce, onJumpConsumed, categoryFilter, lowStockOnly, loading]);

  useEffect(() => {
    if (loading || !pendingScrollIdRef.current) return;
    const el = itemRefs.current.get(pendingScrollIdRef.current);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      pendingScrollIdRef.current = null;
    } else if (loadedUnfilteredRef.current) {
      pendingScrollIdRef.current = null;
    }
  }, [loading, items, categoryFilter, lowStockOnly]);

  async function handleAdjust(item: Consumable, delta: number) {
    if (adjustingIds.has(item.id)) return;
    setError(null);
    setAdjustingIds((prev) => new Set(prev).add(item.id));
    try {
      const updated = await adjustConsumable(item.id, delta);
      setItems((prev) =>
        lowStockOnly && !updated.is_low_stock
          ? prev.filter((it) => it.id !== updated.id)
          : prev.map((it) => (it.id === updated.id ? updated : it))
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to adjust stock.');
    } finally {
      setAdjustingIds((prev) => {
        const next = new Set(prev);
        next.delete(item.id);
        return next;
      });
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">Consumables &amp; Parts</h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Track filter sizes, bulbs, batteries, and spare stock levels across the house.
          </p>
        </div>
        {!readOnly && (
          <button
            type="button"
            onClick={() => setEditorItem('create')}
            className="inline-flex items-center gap-1.5 rounded-xl bg-amber-500 px-3.5 py-2 text-xs font-semibold text-slate-950 hover:bg-amber-400"
          >
            <Plus className="h-3.5 w-3.5" />
            Add Item
          </button>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2 text-xs">
        <select
          value={categoryFilter}
          onChange={(e) => setCategoryFilter(e.target.value)}
          className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-900"
        >
          <option value="">All Categories</option>
          {CATEGORIES.map((c) => (
            <option key={c} value={c}>
              {CONSUMABLE_CATEGORY_LABELS[c]}
            </option>
          ))}
        </select>

        <button
          type="button"
          onClick={() => setLowStockOnly((v) => !v)}
          className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 font-medium transition ${
            lowStockOnly
              ? 'border-red-500 bg-red-500/15 text-red-700 dark:text-red-300'
              : 'border-slate-300 bg-white text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300'
          }`}
        >
          <AlertTriangle className="h-3.5 w-3.5" />
          Low Stock Only
        </button>
      </div>

      {error && (
        <div className="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-xs text-red-500">
          {error}
        </div>
      )}

      {loading ? (
        <p className="py-10 text-center text-xs text-slate-500">Loading consumables...</p>
      ) : items.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center dark:border-slate-800 dark:bg-slate-900">
          <Package className="mx-auto mb-2 h-8 w-8 text-slate-400" />
          <p className="text-xs text-slate-500">No consumables or spare parts recorded yet.</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
          {items.map((item) => {
            const safeUrl = item.purchase_url ? safeHttpUrl(item.purchase_url) : null;
            return (
              <div
                key={item.id}
                ref={(el) => {
                  if (el) itemRefs.current.set(item.id, el);
                  else itemRefs.current.delete(item.id);
                }}
                className={`rounded-2xl border bg-white p-4 text-xs dark:bg-slate-900 ${
                  highlightedId === item.id
                    ? 'border-amber-500 ring-2 ring-amber-500/40'
                    : item.is_low_stock
                      ? 'border-red-500/40'
                      : 'border-slate-200 dark:border-slate-800'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-semibold text-sm">{item.name}</span>
                      {item.is_low_stock && (
                        <span className="rounded bg-red-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-red-600 dark:text-red-400">
                          Low Stock
                        </span>
                      )}
                    </div>
                    <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                      {CONSUMABLE_CATEGORY_LABELS[item.category]}
                      {item.brand ? ` · ${item.brand}` : ''}
                    </div>
                  </div>
                  {!readOnly && (
                    <button
                      type="button"
                      onClick={() => setEditorItem(item)}
                      aria-label={`Edit ${item.name}`}
                      className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>

                {item.part_spec && (
                  <div className="mt-2 rounded-lg bg-slate-50 px-2.5 py-1.5 font-mono text-[11px] text-slate-700 dark:bg-slate-950/60 dark:text-slate-300">
                    {item.part_spec}
                  </div>
                )}

                <div className="mt-3 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    {!readOnly && (
                      <button
                        type="button"
                        disabled={item.quantity_on_hand <= 0 || adjustingIds.has(item.id)}
                        onClick={() => void handleAdjust(item, -1)}
                        aria-label={`Decrease quantity for ${item.name}`}
                        className="rounded-lg border border-slate-300 p-1 hover:bg-slate-100 disabled:opacity-40 dark:border-slate-700 dark:hover:bg-slate-800"
                      >
                        <Minus className="h-3.5 w-3.5" />
                      </button>
                    )}
                    <span className="font-mono text-base font-bold">{item.quantity_on_hand}</span>
                    {!readOnly && (
                      <button
                        type="button"
                        disabled={adjustingIds.has(item.id)}
                        onClick={() => void handleAdjust(item, 1)}
                        aria-label={`Increase quantity for ${item.name}`}
                        className="rounded-lg border border-slate-300 p-1 hover:bg-slate-100 disabled:opacity-40 dark:border-slate-700 dark:hover:bg-slate-800"
                      >
                        <Plus className="h-3.5 w-3.5" />
                      </button>
                    )}
                    <span className="text-[11px] text-slate-500">
                      (min {item.reorder_threshold})
                    </span>
                  </div>
                  {item.unit_cost_cents != null && (
                    <span className="font-mono text-[11px] text-slate-600 dark:text-slate-400">
                      {formatCurrencyCents(item.unit_cost_cents)}/ea
                    </span>
                  )}
                </div>

                <div className="mt-3 flex flex-wrap items-center gap-2 text-[11px]">
                  {item.room_name && (
                    <span className="rounded bg-slate-100 px-1.5 py-0.5 text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                      {item.room_name}
                    </span>
                  )}
                  {item.asset_id && onOpenAsset && (
                    <button
                      type="button"
                      onClick={() => onOpenAsset(item.asset_id!)}
                      className="rounded bg-amber-500/15 px-1.5 py-0.5 text-amber-700 hover:underline dark:text-amber-300"
                    >
                      {item.asset_name ?? 'Asset'}
                    </button>
                  )}
                  {item.maintenance_task_id && onOpenMaintenance && (
                    <button
                      type="button"
                      onClick={() => onOpenMaintenance(item.maintenance_task_id!)}
                      className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-emerald-700 hover:underline dark:text-emerald-300"
                    >
                      {item.maintenance_task_title ?? 'Task'}
                    </button>
                  )}
                  {safeUrl && (
                    <a
                      href={safeUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="ml-auto inline-flex items-center gap-1 text-sky-600 hover:underline dark:text-sky-400"
                    >
                      Buy
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {editorItem && (
        <ConsumableEditorModal
          item={editorItem === 'create' ? null : editorItem}
          onSaved={() => {
            setEditorItem(null);
            void load();
          }}
          onDeleted={(id) => {
            setHighlightedId((prev) => (prev === id ? null : prev));
            if (pendingScrollIdRef.current === id) {
              pendingScrollIdRef.current = null;
            }
            setEditorItem(null);
            void load();
          }}
          onClose={() => setEditorItem(null)}
        />
      )}
    </div>
  );
}
