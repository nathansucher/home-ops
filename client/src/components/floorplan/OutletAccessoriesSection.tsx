import { useEffect, useId, useMemo, useState } from 'react';
import { Minus, PlugZap, Plus, Search, Trash2 } from 'lucide-react';
import { ApiError } from '../../api/client';
import { getOutletAccessoryCatalog } from '../../api/floors';
import {
  CatalogAccessoryItem,
  DUTY_CYCLE_DESCRIPTIONS,
  DUTY_CYCLE_LABELS,
  DutyCycle,
  FixtureType,
  OUTLET_ACCESSORY_CATEGORY_LABELS,
  formatAmps,
  outletVoltageForType,
} from '../../types/floor';

export interface OutletAccessoryItem {
  localId: string;
  id?: string;
  catalog_key: string | null;
  name: string;
  category: string;
  amps: number;
  voltage: 120 | 240;
  quantity: number;
  duty_cycle: DutyCycle;
  notes: string;
}

export interface NewOutletAccessoryDraft {
  catalog_key: string | null;
  name: string;
  category: string;
  amps: number;
  voltage: 120 | 240;
  quantity: number;
  duty_cycle: DutyCycle;
  notes: string;
}

interface OutletAccessoriesSectionProps {
  fixtureType: FixtureType;
  items: OutletAccessoryItem[];
  disabled?: boolean;
  onAdd: (draft: NewOutletAccessoryDraft) => Promise<void>;
  onUpdate: (
    item: OutletAccessoryItem,
    patch: { amps?: number; quantityDelta?: number; duty_cycle?: DutyCycle }
  ) => Promise<void>;
  onDelete: (item: OutletAccessoryItem) => Promise<void>;
}

export function OutletAccessoriesSection({
  fixtureType,
  items,
  disabled = false,
  onAdd,
  onUpdate,
  onDelete,
}: OutletAccessoriesSectionProps) {
  const baseId = useId();
  const expectedVoltage = outletVoltageForType(fixtureType) ?? 120;

  const [catalog, setCatalog] = useState<CatalogAccessoryItem[]>([]);
  const [catalogLoading, setCatalogLoading] = useState(true);
  const [catalogError, setCatalogError] = useState<string | null>(null);

  const [mode, setMode] = useState<'catalog' | 'custom'>('catalog');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [selectedKey, setSelectedKey] = useState<string>('');
  const [catalogAmps, setCatalogAmps] = useState<string>('');
  const [catalogQty, setCatalogQty] = useState<string>('1');
  const [catalogDutyCycle, setCatalogDutyCycle] = useState<DutyCycle>('continuous');

  const [customName, setCustomName] = useState('');
  const [customCategory, setCustomCategory] = useState('other');
  const [customAmps, setCustomAmps] = useState('');
  const [customQty, setCustomQty] = useState('1');
  const [customDutyCycle, setCustomDutyCycle] = useState<DutyCycle>('intermittent');

  const [busyKeys, setBusyKeys] = useState<Set<string>>(() => new Set());
  const [actionError, setActionError] = useState<string | null>(null);

  function addBusy(key: string) {
    setBusyKeys((prev) => {
      const next = new Set(prev);
      next.add(key);
      return next;
    });
  }

  function removeBusy(key: string) {
    setBusyKeys((prev) => {
      if (!prev.has(key)) return prev;
      const next = new Set(prev);
      next.delete(key);
      return next;
    });
  }

  const isAdding = busyKeys.has('add-catalog') || busyKeys.has('add-custom');

  useEffect(() => {
    let active = true;
    getOutletAccessoryCatalog()
      .then((list) => {
        if (active) {
          setCatalog(list);
          setCatalogError(null);
        }
      })
      .catch(() => {
        if (active) setCatalogError('Failed to load accessory catalog.');
      })
      .finally(() => {
        if (active) setCatalogLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const voltageCatalog = useMemo(
    () => catalog.filter((item) => item.voltage === expectedVoltage),
    [catalog, expectedVoltage]
  );

  const availableCategories = useMemo(() => {
    const set = new Set<string>();
    for (const item of voltageCatalog) {
      set.add(item.category);
    }
    return Array.from(set);
  }, [voltageCatalog]);

  const filteredCatalog = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return voltageCatalog.filter((item) => {
      if (selectedCategory !== 'all' && item.category !== selectedCategory) {
        return false;
      }
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.notes.toLowerCase().includes(q) ||
        (OUTLET_ACCESSORY_CATEGORY_LABELS[item.category] ?? item.category)
          .toLowerCase()
          .includes(q)
      );
    });
  }, [voltageCatalog, selectedCategory, searchQuery]);

  // Keep selectedKey valid when voltage or filter changes
  useEffect(() => {
    if (filteredCatalog.length === 0) {
      setSelectedKey('');
      setCatalogAmps('');
      return;
    }
    const existing = filteredCatalog.find((i) => i.key === selectedKey);
    if (!existing) {
      const first = filteredCatalog[0];
      setSelectedKey(first.key);
      setCatalogAmps(String(first.default_amps));
      setCatalogDutyCycle(first.default_duty_cycle);
    }
  }, [filteredCatalog, selectedKey]);

  // Reset category filter if it has no items for the current voltage
  useEffect(() => {
    if (
      selectedCategory !== 'all' &&
      !availableCategories.includes(selectedCategory)
    ) {
      setSelectedCategory('all');
    }
  }, [availableCategories, selectedCategory]);

  const selectedCatalogItem = useMemo(
    () => filteredCatalog.find((i) => i.key === selectedKey) ?? null,
    [filteredCatalog, selectedKey]
  );

  const totalAmps = useMemo(
    () =>
      Math.round(
        items.reduce((sum, item) => sum + item.amps * item.quantity, 0) * 100
      ) / 100,
    [items]
  );
  const totalUnits = useMemo(
    () => items.reduce((sum, item) => sum + item.quantity, 0),
    [items]
  );

  function handleSelectCatalogKey(nextKey: string) {
    setSelectedKey(nextKey);
    const found = filteredCatalog.find((i) => i.key === nextKey);
    if (found) {
      setCatalogAmps(String(found.default_amps));
      setCatalogDutyCycle(found.default_duty_cycle);
    }
  }

  async function handleAddCatalog() {
    if (!selectedCatalogItem) return;
    setActionError(null);

    const parsedAmps = Number.parseFloat(catalogAmps);
    const parsedQty = Number.parseInt(catalogQty, 10);
    if (!Number.isFinite(parsedAmps) || parsedAmps < 0.01 || parsedAmps > 200) {
      setActionError('Amperage must be between 0.01A and 200A.');
      return;
    }
    if (!Number.isFinite(parsedQty) || parsedQty < 1 || parsedQty > 99) {
      setActionError('Quantity must be between 1 and 99.');
      return;
    }

    addBusy('add-catalog');
    try {
      await onAdd({
        catalog_key: selectedCatalogItem.key,
        name: selectedCatalogItem.name,
        category: selectedCatalogItem.category,
        amps: Math.round(parsedAmps * 100) / 100,
        voltage: expectedVoltage,
        quantity: parsedQty,
        duty_cycle: catalogDutyCycle,
        notes: '',
      });
      setCatalogQty('1');
    } catch (err) {
      setActionError(
        err instanceof ApiError ? err.message : 'Failed to add accessory.'
      );
    } finally {
      removeBusy('add-catalog');
    }
  }

  async function handleAddCustom() {
    setActionError(null);
    const trimmedName = customName.trim();
    if (!trimmedName) {
      setActionError('Enter a name for the custom item.');
      return;
    }
    const parsedAmps = Number.parseFloat(customAmps);
    const parsedQty = Number.parseInt(customQty, 10);
    if (!Number.isFinite(parsedAmps) || parsedAmps < 0.01 || parsedAmps > 200) {
      setActionError('Amperage must be between 0.01A and 200A.');
      return;
    }
    if (!Number.isFinite(parsedQty) || parsedQty < 1 || parsedQty > 99) {
      setActionError('Quantity must be between 1 and 99.');
      return;
    }

    addBusy('add-custom');
    try {
      await onAdd({
        catalog_key: null,
        name: trimmedName,
        category: customCategory,
        amps: Math.round(parsedAmps * 100) / 100,
        voltage: expectedVoltage,
        quantity: parsedQty,
        duty_cycle: customDutyCycle,
        notes: '',
      });
      setCustomName('');
      setCustomAmps('');
      setCustomQty('1');
    } catch (err) {
      setActionError(
        err instanceof ApiError ? err.message : 'Failed to add custom item.'
      );
    } finally {
      removeBusy('add-custom');
    }
  }

  async function handleChangeQty(item: OutletAccessoryItem, delta: number) {
    const nextQty = item.quantity + delta;
    if (nextQty < 1 || nextQty > 99) return;
    setActionError(null);
    addBusy(item.localId);
    try {
      await onUpdate(item, { quantityDelta: delta });
    } catch (err) {
      setActionError(
        err instanceof ApiError ? err.message : 'Failed to update quantity.'
      );
    } finally {
      removeBusy(item.localId);
    }
  }

  async function handleCommitAmps(
    item: OutletAccessoryItem,
    rawVal: string
  ): Promise<boolean> {
    const parsed = Number.parseFloat(rawVal);
    if (!Number.isFinite(parsed) || parsed < 0.01 || parsed > 200) {
      setActionError('Amperage must be between 0.01A and 200A.');
      return false;
    }
    const rounded = Math.round(parsed * 100) / 100;
    if (rounded === item.amps) return true;
    setActionError(null);
    addBusy(item.localId);
    try {
      await onUpdate(item, { amps: rounded });
      return true;
    } catch (err) {
      setActionError(
        err instanceof ApiError ? err.message : 'Failed to update amperage.'
      );
      return false;
    } finally {
      removeBusy(item.localId);
    }
  }

  async function handleChangeDutyCycle(
    item: OutletAccessoryItem,
    duty_cycle: DutyCycle
  ) {
    if (duty_cycle === item.duty_cycle) return;
    setActionError(null);
    addBusy(item.localId);
    try {
      await onUpdate(item, { duty_cycle });
    } catch (err) {
      setActionError(
        err instanceof ApiError ? err.message : 'Failed to update duty cycle.'
      );
    } finally {
      removeBusy(item.localId);
    }
  }

  async function handleRemove(item: OutletAccessoryItem) {
    setActionError(null);
    addBusy(item.localId);
    try {
      await onDelete(item);
    } catch (err) {
      setActionError(
        err instanceof ApiError ? err.message : 'Failed to remove accessory.'
      );
    } finally {
      removeBusy(item.localId);
    }
  }

  return (
    <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 space-y-3 dark:border-slate-800 dark:bg-slate-950/60">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400">
          <PlugZap className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" />
          Plugged-In Accessories ({expectedVoltage}V)
        </div>
        <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-semibold text-amber-700 dark:text-amber-300 tabular-nums">
          {totalUnits} {totalUnits === 1 ? 'item' : 'items'} · {formatAmps(totalAmps)}A
        </span>
      </div>

      {/* Attached Items List */}
      {items.length > 0 ? (
        <div className="space-y-1.5 max-h-44 overflow-y-auto pr-0.5">
          {items.map((item) => {
            const isBusy = disabled || busyKeys.has(item.localId);
            return (
              <AccessoryRowControl
                key={item.localId}
                item={item}
                busy={isBusy}
                onChangeQty={(delta) => void handleChangeQty(item, delta)}
                onCommitAmps={(val) => handleCommitAmps(item, val)}
                onChangeDutyCycle={(dc) => void handleChangeDutyCycle(item, dc)}
                onRemove={() => void handleRemove(item)}
              />
            );
          })}
        </div>
      ) : (
        <p className="text-[11px] text-slate-500 dark:text-slate-400">
          No accessories attached yet. Add devices from the household catalog or enter a custom load below.
        </p>
      )}

      {/* Add Mode Switcher */}
      <div className="border-t border-slate-200 pt-2.5 dark:border-slate-800 space-y-2">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setMode('catalog')}
            className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition ${
              mode === 'catalog'
                ? 'bg-amber-500 text-slate-950 font-semibold'
                : 'bg-white text-slate-600 border border-slate-300 dark:bg-slate-900 dark:text-slate-300 dark:border-slate-700'
            }`}
          >
            From Catalog
          </button>
          <button
            type="button"
            onClick={() => setMode('custom')}
            className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition ${
              mode === 'custom'
                ? 'bg-amber-500 text-slate-950 font-semibold'
                : 'bg-white text-slate-600 border border-slate-300 dark:bg-slate-900 dark:text-slate-300 dark:border-slate-700'
            }`}
          >
            Custom Item
          </button>
        </div>

        {mode === 'catalog' ? (
          catalogLoading ? (
            <div className="text-[11px] text-slate-600 dark:text-slate-400">Loading catalog...</div>
          ) : catalogError ? (
            <div className="text-[11px] text-red-700 dark:text-red-400">{catalogError}</div>
          ) : (
            <div className="space-y-2">
              <div className="grid gap-2 sm:grid-cols-2">
                <div className="relative">
                  <Search className="pointer-events-none absolute left-2 top-2 h-3.5 w-3.5 text-slate-500 dark:text-slate-400" />
                  <input
                    type="text"
                    aria-label="Filter catalog accessories"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                      }
                    }}
                    placeholder="Filter devices (heater, fridge...)"
                    className="w-full rounded-lg border border-slate-300 bg-white pl-7 pr-2 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900"
                  />
                </div>
                <select
                  aria-label="Filter catalog by category"
                  value={selectedCategory}
                  onChange={(e) => setSelectedCategory(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900"
                >
                  <option value="all">All Categories ({voltageCatalog.length})</option>
                  {availableCategories.map((cat) => (
                    <option key={cat} value={cat}>
                      {OUTLET_ACCESSORY_CATEGORY_LABELS[cat] ?? cat}
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_76px_64px_auto] items-end">
                <div>
                  <label htmlFor={`${baseId}-catalog-item`} className="mb-0.5 block text-[10px] font-medium text-slate-600 dark:text-slate-400">
                    Accessory
                  </label>
                  <select
                    id={`${baseId}-catalog-item`}
                    value={selectedKey}
                    onChange={(e) => handleSelectCatalogKey(e.target.value)}
                    disabled={filteredCatalog.length === 0}
                    className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900"
                  >
                    {filteredCatalog.length === 0 ? (
                      <option value="">No matching items</option>
                    ) : (
                      filteredCatalog.map((item) => (
                        <option key={item.key} value={item.key}>
                          {item.name} ({formatAmps(item.default_amps)}A)
                        </option>
                      ))
                    )}
                  </select>
                </div>

                <div>
                  <label htmlFor={`${baseId}-catalog-amps`} className="mb-0.5 block text-[10px] font-medium text-slate-600 dark:text-slate-400">
                    Amps
                  </label>
                  <input
                    id={`${baseId}-catalog-amps`}
                    type="number"
                    step="0.01"
                    min="0.01"
                    max="200"
                    value={catalogAmps}
                    onChange={(e) => setCatalogAmps(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        if (!disabled && !isAdding && selectedCatalogItem) {
                          void handleAddCatalog();
                        }
                      }
                    }}
                    className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs tabular-nums dark:border-slate-700 dark:bg-slate-900"
                  />
                </div>

                <div>
                  <label htmlFor={`${baseId}-catalog-qty`} className="mb-0.5 block text-[10px] font-medium text-slate-600 dark:text-slate-400">
                    Qty
                  </label>
                  <input
                    id={`${baseId}-catalog-qty`}
                    type="number"
                    min="1"
                    max="99"
                    value={catalogQty}
                    onChange={(e) => setCatalogQty(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        if (!disabled && !isAdding && selectedCatalogItem) {
                          void handleAddCatalog();
                        }
                      }
                    }}
                    className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs tabular-nums dark:border-slate-700 dark:bg-slate-900"
                  />
                </div>

                <button
                  type="button"
                  disabled={disabled || isAdding || !selectedCatalogItem}
                  onClick={() => void handleAddCatalog()}
                  className="inline-flex items-center justify-center gap-1 rounded-lg bg-slate-800 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-700 disabled:opacity-50 dark:bg-slate-200 dark:text-slate-950 dark:hover:bg-white"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Add
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <label
                  htmlFor={`${baseId}-catalog-duty`}
                  className="text-[10px] font-medium text-slate-600 dark:text-slate-400"
                >
                  Duty Cycle
                </label>
                <select
                  id={`${baseId}-catalog-duty`}
                  value={catalogDutyCycle}
                  disabled={disabled || isAdding || !selectedCatalogItem}
                  onChange={(e) => setCatalogDutyCycle(e.target.value as DutyCycle)}
                  className="rounded-lg border border-slate-300 bg-white px-2 py-1 text-[11px] dark:border-slate-700 dark:bg-slate-900 disabled:opacity-50"
                >
                  {(Object.keys(DUTY_CYCLE_LABELS) as DutyCycle[]).map((dc) => (
                    <option key={dc} value={dc}>
                      {DUTY_CYCLE_LABELS[dc]}
                    </option>
                  ))}
                </select>
                <span className="text-[10px] text-slate-500 dark:text-slate-400">
                  {DUTY_CYCLE_DESCRIPTIONS[catalogDutyCycle]}
                </span>
              </div>

              {selectedCatalogItem?.notes && (
                <div className="text-[10px] text-slate-500 dark:text-slate-400">
                  Typical: {selectedCatalogItem.notes}
                </div>
              )}
            </div>
          )
        ) : (
          <div className="space-y-2">
            <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_120px_76px_64px_auto] items-end">
            <div>
              <label htmlFor={`${baseId}-custom-name`} className="mb-0.5 block text-[10px] font-medium text-slate-600 dark:text-slate-400">
                Item Name
              </label>
              <input
                id={`${baseId}-custom-name`}
                type="text"
                value={customName}
                onChange={(e) => setCustomName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    if (!disabled && !isAdding) void handleAddCustom();
                  }
                }}
                placeholder="3D Printer, Server..."
                className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900"
              />
            </div>

            <div>
              <label htmlFor={`${baseId}-custom-category`} className="mb-0.5 block text-[10px] font-medium text-slate-600 dark:text-slate-400">
                Category
              </label>
              <select
                id={`${baseId}-custom-category`}
                value={customCategory}
                onChange={(e) => setCustomCategory(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900"
              >
                {Object.entries(OUTLET_ACCESSORY_CATEGORY_LABELS).map(([k, lbl]) => (
                  <option key={k} value={k}>
                    {lbl}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor={`${baseId}-custom-amps`} className="mb-0.5 block text-[10px] font-medium text-slate-600 dark:text-slate-400">
                Amps
              </label>
              <input
                id={`${baseId}-custom-amps`}
                type="number"
                step="0.01"
                min="0.01"
                max="200"
                value={customAmps}
                onChange={(e) => setCustomAmps(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    if (!disabled && !isAdding) void handleAddCustom();
                  }
                }}
                placeholder="3.5"
                className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs tabular-nums dark:border-slate-700 dark:bg-slate-900"
              />
            </div>

            <div>
              <label htmlFor={`${baseId}-custom-qty`} className="mb-0.5 block text-[10px] font-medium text-slate-600 dark:text-slate-400">
                Qty
              </label>
              <input
                id={`${baseId}-custom-qty`}
                type="number"
                min="1"
                max="99"
                value={customQty}
                onChange={(e) => setCustomQty(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    if (!disabled && !isAdding) void handleAddCustom();
                  }
                }}
                className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs tabular-nums dark:border-slate-700 dark:bg-slate-900"
              />
            </div>

            <button
              type="button"
              disabled={disabled || isAdding}
              onClick={() => void handleAddCustom()}
              className="inline-flex items-center justify-center gap-1 rounded-lg bg-slate-800 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-700 disabled:opacity-50 dark:bg-slate-200 dark:text-slate-950 dark:hover:bg-white"
            >
              <Plus className="h-3.5 w-3.5" />
              Add
            </button>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <label
                htmlFor={`${baseId}-custom-duty`}
                className="text-[10px] font-medium text-slate-600 dark:text-slate-400"
              >
                Duty Cycle
              </label>
              <select
                id={`${baseId}-custom-duty`}
                value={customDutyCycle}
                disabled={disabled || isAdding}
                onChange={(e) => setCustomDutyCycle(e.target.value as DutyCycle)}
                className="rounded-lg border border-slate-300 bg-white px-2 py-1 text-[11px] dark:border-slate-700 dark:bg-slate-900 disabled:opacity-50"
              >
                {(Object.keys(DUTY_CYCLE_LABELS) as DutyCycle[]).map((dc) => (
                  <option key={dc} value={dc}>
                    {DUTY_CYCLE_LABELS[dc]}
                  </option>
                ))}
              </select>
              <span className="text-[10px] text-slate-500 dark:text-slate-400">
                {DUTY_CYCLE_DESCRIPTIONS[customDutyCycle]}
              </span>
            </div>
          </div>
        )}

        {actionError && (
          <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-2.5 py-1.5 text-[11px] text-red-700 dark:text-red-400">
            {actionError}
          </div>
        )}
      </div>
    </div>
  );
}

function AccessoryRowControl({
  item,
  busy,
  onChangeQty,
  onCommitAmps,
  onChangeDutyCycle,
  onRemove,
}: {
  item: OutletAccessoryItem;
  busy: boolean;
  onChangeQty: (delta: number) => void;
  onCommitAmps: (rawVal: string) => Promise<boolean>;
  onChangeDutyCycle: (dutyCycle: DutyCycle) => void;
  onRemove: () => void;
}) {
  const [ampsInput, setAmpsInput] = useState(String(item.amps));

  useEffect(() => {
    setAmpsInput(String(item.amps));
  }, [item.amps]);

  async function commitAndResetOnFailure() {
    const ok = await onCommitAmps(ampsInput);
    if (!ok) {
      setAmpsInput(String(item.amps));
    }
  }

  const rowTotal = Math.round(item.amps * item.quantity * 100) / 100;

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs dark:border-slate-800 dark:bg-slate-900">
      <div className="min-w-[140px] flex-1">
        <div className="truncate font-medium">{item.name}</div>
        <div className="text-[10px] text-slate-500 dark:text-slate-400">
          {OUTLET_ACCESSORY_CATEGORY_LABELS[item.category] ?? item.category}
          {!item.catalog_key && ' · Custom'}
        </div>
      </div>

      <div className="flex items-center gap-1.5">
        <select
          disabled={busy}
          value={item.duty_cycle}
          onChange={(e) => onChangeDutyCycle(e.target.value as DutyCycle)}
          aria-label={`Duty cycle for ${item.name}`}
          title={DUTY_CYCLE_DESCRIPTIONS[item.duty_cycle]}
          className="rounded-md border border-slate-200 bg-slate-50 px-1 py-0.5 text-[10px] dark:border-slate-700 dark:bg-slate-950"
        >
          <option value="continuous">Cont</option>
          <option value="intermittent">Int</option>
          <option value="temporary">Temp</option>
        </select>

        <div className="flex items-center rounded-md border border-slate-200 dark:border-slate-700">
          <button
            type="button"
            disabled={busy || item.quantity <= 1}
            onClick={() => onChangeQty(-1)}
            aria-label="Decrease quantity"
            className="p-1 text-slate-600 hover:text-slate-900 disabled:opacity-30 dark:text-slate-400 dark:hover:text-white"
          >
            <Minus className="h-3 w-3" />
          </button>
          <span className="min-w-[20px] text-center text-[11px] font-semibold tabular-nums">
            {item.quantity}
          </span>
          <button
            type="button"
            disabled={busy || item.quantity >= 99}
            onClick={() => onChangeQty(1)}
            aria-label="Increase quantity"
            className="p-1 text-slate-600 hover:text-slate-900 disabled:opacity-30 dark:text-slate-400 dark:hover:text-white"
          >
            <Plus className="h-3 w-3" />
          </button>
        </div>

        <div className="flex items-center gap-0.5">
          <input
            type="number"
            step="0.01"
            min="0.01"
            max="200"
            disabled={busy}
            value={ampsInput}
            onChange={(e) => setAmpsInput(e.target.value)}
            onBlur={() => void commitAndResetOnFailure()}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void commitAndResetOnFailure();
              }
            }}
            aria-label={`Amps for ${item.name}`}
            className="w-14 rounded-md border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-right text-[11px] tabular-nums dark:border-slate-700 dark:bg-slate-950"
          />
          <span className="text-[10px] text-slate-600 dark:text-slate-400">A</span>
        </div>

        <span className="w-14 text-right text-[11px] font-semibold tabular-nums text-amber-700 dark:text-amber-300">
          {formatAmps(rowTotal)}A
        </span>

        <button
          type="button"
          disabled={busy}
          onClick={onRemove}
          aria-label={`Remove ${item.name}`}
          className="rounded-md p-1 text-slate-500 hover:bg-red-500/10 hover:text-red-600 disabled:opacity-40 dark:text-slate-400 dark:hover:text-red-400"
        >
          <Trash2 className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}
