import { KeyboardEvent as ReactKeyboardEvent, useEffect, useMemo, useRef, useState } from 'react';
import { Box, CalendarCheck2, Cpu, FileText, Hammer, Layers, MapPin, Package, Palette, Search, Users, Wrench, X } from 'lucide-react';
import { useDialogBehavior } from '../ui/Modal';
import {
  SearchAccessoryHit,
  SearchAssetHit,
  SearchBreakerHit,
  SearchConsumableHit,
  SearchDocumentHit,
  SearchFixtureHit,
  SearchMaintenanceHit,
  SearchPanelHit,
  SearchProjectHit,
  SearchResponse,
  SearchRoomHit,
  SearchRoomSpecHit,
  SearchSystemPinHit,
  SearchVendorHit,
  searchAll,
} from '../../api/searchAndBackup';

interface SearchPaletteProps {
  onSelectPanel: (
    panelId: string,
    breakerId?: string | null,
    accessoryId?: string | null
  ) => void;
  onSelectFloor: (
    floorId: string,
    fixtureId?: string | null,
    roomId?: string | null
  ) => void;
  onSelectSystemPin: (floorId: string, pinId: string) => void;
  onSelectMaintenance: (taskId: string) => void;
  onSelectProject: (projectId: string) => void;
  onSelectAsset: (assetId: string) => void;
  onSelectRoomSpec: (roomId: string) => void;
  onSelectDocuments: (documentId: string) => void;
  onSelectVendors: (vendorId: string) => void;
  onSelectConsumables: (consumableId: string) => void;
  onClose: () => void;
}

type FlatSearchItem =
  | { kind: 'maintenance'; hit: SearchMaintenanceHit }
  | { kind: 'project'; hit: SearchProjectHit }
  | { kind: 'asset'; hit: SearchAssetHit }
  | { kind: 'room_spec'; hit: SearchRoomSpecHit }
  | { kind: 'document'; hit: SearchDocumentHit }
  | { kind: 'vendor'; hit: SearchVendorHit }
  | { kind: 'system_pin'; hit: SearchSystemPinHit }
  | { kind: 'consumable'; hit: SearchConsumableHit }
  | { kind: 'breaker'; hit: SearchBreakerHit }
  | { kind: 'fixture'; hit: SearchFixtureHit }
  | { kind: 'room'; hit: SearchRoomHit }
  | { kind: 'panel'; hit: SearchPanelHit }
  | { kind: 'accessory'; hit: SearchAccessoryHit };

export function SearchPalette({
  onSelectPanel,
  onSelectFloor,
  onSelectSystemPin,
  onSelectMaintenance,
  onSelectProject,
  onSelectAsset,
  onSelectRoomSpec,
  onSelectDocuments,
  onSelectVendors,
  onSelectConsumables,
  onClose,
}: SearchPaletteProps) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SearchResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const { dialogRef, handleBackdropPointerDown, handleBackdropClick } =
    useDialogBehavior({ onClose });

  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      setResults(null);
      setLoading(false);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      setLoading(true);
      searchAll(trimmed)
        .then((res) => {
          if (!cancelled) setResults(res);
        })
        .catch(() => {
          if (!cancelled) setResults(null);
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }, 150);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query]);

  const flatItems = useMemo<FlatSearchItem[]>(() => {
    if (!results) return [];
    const items: FlatSearchItem[] = [];
    for (const hit of results.maintenance_tasks ?? []) items.push({ kind: 'maintenance', hit });
    for (const hit of results.projects ?? []) items.push({ kind: 'project', hit });
    for (const hit of results.assets ?? []) items.push({ kind: 'asset', hit });
    for (const hit of results.room_specs ?? []) items.push({ kind: 'room_spec', hit });
    for (const hit of results.documents ?? []) items.push({ kind: 'document', hit });
    for (const hit of results.vendors ?? []) items.push({ kind: 'vendor', hit });
    for (const hit of results.system_pins ?? []) items.push({ kind: 'system_pin', hit });
    for (const hit of results.consumables ?? []) items.push({ kind: 'consumable', hit });
    for (const hit of results.breakers) items.push({ kind: 'breaker', hit });
    for (const hit of results.fixtures) items.push({ kind: 'fixture', hit });
    for (const hit of results.rooms) items.push({ kind: 'room', hit });
    for (const hit of results.panels) items.push({ kind: 'panel', hit });
    for (const hit of results.accessories) items.push({ kind: 'accessory', hit });
    return items;
  }, [results]);

  useEffect(() => {
    itemRefs.current = itemRefs.current.slice(0, flatItems.length);
    setActiveIndex(flatItems.length > 0 ? 0 : -1);
  }, [flatItems, query]);

  useEffect(() => {
    if (activeIndex < 0 || activeIndex >= flatItems.length) return;
    itemRefs.current[activeIndex]?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, flatItems.length]);

  function activateItem(item: FlatSearchItem) {
    switch (item.kind) {
      case 'maintenance':
        onSelectMaintenance(item.hit.id);
        break;
      case 'project':
        onSelectProject(item.hit.id);
        break;
      case 'asset':
        onSelectAsset(item.hit.id);
        break;
      case 'room_spec':
        onSelectRoomSpec(item.hit.room_id);
        break;
      case 'document':
        onSelectDocuments(item.hit.id);
        break;
      case 'vendor':
        onSelectVendors(item.hit.id);
        break;
      case 'system_pin':
        onSelectSystemPin(item.hit.floor_id, item.hit.id);
        break;
      case 'consumable':
        onSelectConsumables(item.hit.id);
        break;
      case 'breaker':
        onSelectPanel(item.hit.panel_id, item.hit.id, null);
        break;
      case 'fixture':
        onSelectFloor(item.hit.floor_id, item.hit.id, null);
        break;
      case 'room':
        onSelectFloor(item.hit.floor_id, null, item.hit.id);
        break;
      case 'panel':
        onSelectPanel(item.hit.id, null, null);
        break;
      case 'accessory':
        onSelectPanel(item.hit.panel_id, null, item.hit.id);
        break;
    }
    onClose();
  }

  function handleContainerKeyDown(e: ReactKeyboardEvent<HTMLDivElement>) {
    if (flatItems.length === 0) return;

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((prev) => (prev < 0 ? 0 : (prev + 1) % flatItems.length));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((prev) =>
        prev < 0 ? flatItems.length - 1 : (prev - 1 + flatItems.length) % flatItems.length
      );
    } else if (e.key === 'Enter' && !(e.target instanceof HTMLButtonElement)) {
      if (activeIndex >= 0 && activeIndex < flatItems.length) {
        e.preventDefault();
        activateItem(flatItems[activeIndex]);
      }
    }
  }

  const totalHits = flatItems.length;
  const maintOffset = 0;
  const projectOffset = results ? (results.maintenance_tasks?.length ?? 0) : 0;
  const assetOffset = projectOffset + (results ? (results.projects?.length ?? 0) : 0);
  const specOffset = assetOffset + (results ? (results.assets?.length ?? 0) : 0);
  const docOffset = specOffset + (results ? (results.room_specs?.length ?? 0) : 0);
  const vendorOffset = docOffset + (results ? (results.documents?.length ?? 0) : 0);
  const pinOffset = vendorOffset + (results ? (results.vendors?.length ?? 0) : 0);
  const consumableOffset = pinOffset + (results ? (results.system_pins?.length ?? 0) : 0);
  const breakerOffset = consumableOffset + (results ? (results.consumables?.length ?? 0) : 0);
  const fixtureOffset = breakerOffset + (results ? results.breakers.length : 0);
  const roomOffset = fixtureOffset + (results ? results.fixtures.length : 0);
  const panelOffset = roomOffset + (results ? results.rooms.length : 0);
  const accessoryOffset = panelOffset + (results ? results.panels.length : 0);

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/75 pt-16 px-4 backdrop-blur-xs"
      onPointerDown={handleBackdropPointerDown}
      onClick={handleBackdropClick}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="Search"
        tabIndex={-1}
        className="w-full max-w-2xl overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl outline-none dark:border-slate-700 dark:bg-slate-900"
        onKeyDown={handleContainerKeyDown}
      >
        <div className="flex items-center gap-3 border-b border-slate-200 px-4 py-3 dark:border-slate-800">
          <Search className="h-4 w-4 text-amber-600 dark:text-amber-400" />
          <input
            autoFocus
            type="text"
            role="combobox"
            aria-expanded={totalHits > 0}
            aria-controls="search-palette-results"
            aria-activedescendant={activeIndex >= 0 ? `search-hit-${activeIndex}` : undefined}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search maintenance, projects, panels, breakers, rooms..."
            aria-label="Search maintenance, projects, panels, breakers, fixtures, rooms, and accessories"
            className="flex-1 bg-transparent text-sm outline-none placeholder:text-slate-500 dark:placeholder:text-slate-400"
          />
          <button
            type="button"
            onClick={onClose}
            aria-label="Close search"
            className="rounded-lg p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-700 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-200"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div
          id="search-palette-results"
          role="listbox"
          className="max-h-[65vh] overflow-y-auto p-3 space-y-3"
        >
          {!query.trim() && (
            <p className="py-8 text-center text-xs text-slate-600 dark:text-slate-400">
              Type a keyword like <span className="font-mono">fridge</span>,{' '}
              <span className="font-mono">GFCI</span>,{' '}
              <span className="font-mono">kitchen</span>, or{' '}
              <span className="font-mono">14 AWG</span>.
            </p>
          )}

          {loading && (
            <p className="py-6 text-center text-xs text-slate-600 dark:text-slate-400">Searching...</p>
          )}

          {!loading && results && totalHits === 0 && (
            <p className="py-8 text-center text-xs text-slate-600 dark:text-slate-400">
              No matches found for &ldquo;{query}&rdquo;.
            </p>
          )}

          {results && (results.maintenance_tasks?.length ?? 0) > 0 && (
            <div>
              <div className="px-2 pb-1 text-[11px] font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400">
                Maintenance Tasks
              </div>
              {results.maintenance_tasks.map((t, i) => {
                const idx = maintOffset + i;
                const isActive = idx === activeIndex;
                return (
                  <button
                    key={t.id}
                    id={`search-hit-${idx}`}
                    ref={(el) => {
                      itemRefs.current[idx] = el;
                    }}
                    role="option"
                    aria-selected={isActive}
                    type="button"
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={() => activateItem({ kind: 'maintenance', hit: t })}
                    className={`flex w-full items-center justify-between rounded-xl px-3 py-2 text-left text-xs ${
                      isActive
                        ? 'bg-amber-500/15 ring-1 ring-amber-500/50'
                        : 'hover:bg-slate-100 dark:hover:bg-slate-800'
                    }`}
                  >
                    <div className="flex items-center gap-2.5">
                      <CalendarCheck2 className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                      <span className="font-semibold">{t.title}</span>
                      <span className="text-slate-600 dark:text-slate-400">
                        {t.category}
                        {t.room_name ? ` · ${t.room_name}` : t.panel_name ? ` · ${t.panel_name}` : ''}
                      </span>
                    </div>
                    {t.next_due_date && (
                      <span className="font-mono text-[11px] text-slate-600 dark:text-slate-400">
                        {t.next_due_date}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}

          {results && (results.projects?.length ?? 0) > 0 && (
            <div>
              <div className="px-2 pb-1 text-[11px] font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400">
                Projects
              </div>
              {results.projects.map((pr, i) => {
                const idx = projectOffset + i;
                const isActive = idx === activeIndex;
                return (
                  <button
                    key={pr.id}
                    id={`search-hit-${idx}`}
                    ref={(el) => {
                      itemRefs.current[idx] = el;
                    }}
                    role="option"
                    aria-selected={isActive}
                    type="button"
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={() => activateItem({ kind: 'project', hit: pr })}
                    className={`flex w-full items-center justify-between rounded-xl px-3 py-2 text-left text-xs ${
                      isActive
                        ? 'bg-amber-500/15 ring-1 ring-amber-500/50'
                        : 'hover:bg-slate-100 dark:hover:bg-slate-800'
                    }`}
                  >
                    <div className="flex items-center gap-2.5">
                      <Hammer className="h-3.5 w-3.5 text-sky-600 dark:text-sky-400" />
                      <span className="font-semibold">{pr.title}</span>
                      <span className="text-slate-600 dark:text-slate-400">
                        {pr.status.replace('_', ' ')}
                        {pr.room_name ? ` · ${pr.room_name}` : ''}
                      </span>
                    </div>
                    <span className="text-[11px] capitalize text-slate-600 dark:text-slate-400">
                      {pr.category}
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          {results && (results.assets?.length ?? 0) > 0 && (
            <div>
              <div className="px-2 pb-1 text-[11px] font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400">
                Assets &amp; Appliances
              </div>
              {results.assets.map((a, i) => {
                const idx = assetOffset + i;
                const isActive = idx === activeIndex;
                return (
                  <button
                    key={a.id}
                    id={`search-hit-${idx}`}
                    ref={(el) => {
                      itemRefs.current[idx] = el;
                    }}
                    role="option"
                    aria-selected={isActive}
                    type="button"
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={() => activateItem({ kind: 'asset', hit: a })}
                    className={`flex w-full items-center justify-between rounded-xl px-3 py-2 text-left text-xs ${
                      isActive
                        ? 'bg-amber-500/15 ring-1 ring-amber-500/50'
                        : 'hover:bg-slate-100 dark:hover:bg-slate-800'
                    }`}
                  >
                    <div className="flex items-center gap-2.5">
                      <Box className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" />
                      <span className="font-semibold">{a.name}</span>
                      <span className="text-slate-600 dark:text-slate-400">
                        {[a.manufacturer, a.model_number, a.room_name].filter(Boolean).join(' · ')}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}

          {results && (results.room_specs?.length ?? 0) > 0 && (
            <div>
              <div className="px-2 pb-1 text-[11px] font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400">
                Room Specs
              </div>
              {results.room_specs.map((rs, i) => {
                const idx = specOffset + i;
                const isActive = idx === activeIndex;
                return (
                  <button
                    key={rs.id}
                    id={`search-hit-${idx}`}
                    ref={(el) => {
                      itemRefs.current[idx] = el;
                    }}
                    role="option"
                    aria-selected={isActive}
                    type="button"
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={() => activateItem({ kind: 'room_spec', hit: rs })}
                    className={`flex w-full items-center justify-between rounded-xl px-3 py-2 text-left text-xs ${
                      isActive
                        ? 'bg-amber-500/15 ring-1 ring-amber-500/50'
                        : 'hover:bg-slate-100 dark:hover:bg-slate-800'
                    }`}
                  >
                    <div className="flex items-center gap-2.5">
                      <Palette className="h-3.5 w-3.5 text-violet-500" />
                      <span className="font-semibold">{rs.label}</span>
                      <span className="text-slate-600 dark:text-slate-400">
                        {rs.room_name}
                        {rs.color_name ? ` · ${rs.color_name}` : ''}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}

          {results && (results.documents?.length ?? 0) > 0 && (
            <div>
              <div className="px-2 pb-1 text-[11px] font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400">
                Documents
              </div>
              {results.documents.map((d, i) => {
                const idx = docOffset + i;
                const isActive = idx === activeIndex;
                return (
                  <button
                    key={d.id}
                    id={`search-hit-${idx}`}
                    ref={(el) => {
                      itemRefs.current[idx] = el;
                    }}
                    role="option"
                    aria-selected={isActive}
                    type="button"
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={() => activateItem({ kind: 'document', hit: d })}
                    className={`flex w-full items-center justify-between rounded-xl px-3 py-2 text-left text-xs ${
                      isActive
                        ? 'bg-amber-500/15 ring-1 ring-amber-500/50'
                        : 'hover:bg-slate-100 dark:hover:bg-slate-800'
                    }`}
                  >
                    <div className="flex items-center gap-2.5">
                      <FileText className="h-3.5 w-3.5 text-sky-500" />
                      <span className="font-semibold">{d.title}</span>
                      <span className="text-slate-600 dark:text-slate-400">{d.doc_type}</span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}

          {results && (results.vendors?.length ?? 0) > 0 && (
            <div>
              <div className="px-2 pb-1 text-[11px] font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400">
                Vendors
              </div>
              {results.vendors.map((v, i) => {
                const idx = vendorOffset + i;
                const isActive = idx === activeIndex;
                return (
                  <button
                    key={v.id}
                    id={`search-hit-${idx}`}
                    ref={(el) => {
                      itemRefs.current[idx] = el;
                    }}
                    role="option"
                    aria-selected={isActive}
                    type="button"
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={() => activateItem({ kind: 'vendor', hit: v })}
                    className={`flex w-full items-center justify-between rounded-xl px-3 py-2 text-left text-xs ${
                      isActive
                        ? 'bg-amber-500/15 ring-1 ring-amber-500/50'
                        : 'hover:bg-slate-100 dark:hover:bg-slate-800'
                    }`}
                  >
                    <div className="flex items-center gap-2.5">
                      <Users className="h-3.5 w-3.5 text-emerald-500" />
                      <span className="font-semibold">{v.name}</span>
                      <span className="text-slate-600 dark:text-slate-400">
                        {v.trade.replace('_', ' ')}
                        {v.phone ? ` · ${v.phone}` : ''}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}

          {results && (results.system_pins?.length ?? 0) > 0 && (
            <div>
              <div className="px-2 pb-1 text-[11px] font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400">
                System Pins &amp; Shutoffs
              </div>
              {results.system_pins.map((sp, i) => {
                const idx = pinOffset + i;
                const isActive = idx === activeIndex;
                return (
                  <button
                    key={sp.id}
                    id={`search-hit-${idx}`}
                    ref={(el) => {
                      itemRefs.current[idx] = el;
                    }}
                    role="option"
                    aria-selected={isActive}
                    type="button"
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={() => activateItem({ kind: 'system_pin', hit: sp })}
                    className={`flex w-full items-center justify-between rounded-xl px-3 py-2 text-left text-xs ${
                      isActive
                        ? 'bg-amber-500/15 ring-1 ring-amber-500/50'
                        : 'hover:bg-slate-100 dark:hover:bg-slate-800'
                    }`}
                  >
                    <div className="flex items-center gap-2.5">
                      <MapPin className="h-3.5 w-3.5 text-red-500" />
                      <span className="font-semibold">{sp.name}</span>
                      <span className="text-slate-600 dark:text-slate-400">
                        {sp.system_layer} · {sp.floor_name}
                        {sp.room_name ? ` · ${sp.room_name}` : ''}
                      </span>
                    </div>
                    {sp.is_emergency_shutoff && (
                      <span className="rounded bg-red-600 px-1.5 py-0.5 text-[9px] font-semibold text-white">
                        SHUTOFF
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}

          {results && (results.consumables?.length ?? 0) > 0 && (
            <div>
              <div className="px-2 pb-1 text-[11px] font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400">
                Consumables &amp; Parts
              </div>
              {results.consumables.map((c, i) => {
                const idx = consumableOffset + i;
                const isActive = idx === activeIndex;
                return (
                  <button
                    key={c.id}
                    id={`search-hit-${idx}`}
                    ref={(el) => {
                      itemRefs.current[idx] = el;
                    }}
                    role="option"
                    aria-selected={isActive}
                    type="button"
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={() => activateItem({ kind: 'consumable', hit: c })}
                    className={`flex w-full items-center justify-between rounded-xl px-3 py-2 text-left text-xs ${
                      isActive
                        ? 'bg-amber-500/15 ring-1 ring-amber-500/50'
                        : 'hover:bg-slate-100 dark:hover:bg-slate-800'
                    }`}
                  >
                    <div className="flex items-center gap-2.5">
                      <Package className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" />
                      <span className="font-semibold">{c.name}</span>
                      {c.part_spec && (
                        <span className="font-mono text-slate-600 dark:text-slate-400">
                          {c.part_spec}
                        </span>
                      )}
                    </div>
                    <span className="font-mono text-[11px] text-slate-600 dark:text-slate-400">
                      Qty {c.quantity_on_hand}
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          {results && results.breakers.length > 0 && (
            <div>
              <div className="px-2 pb-1 text-[11px] font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400">
                Breakers
              </div>
              {results.breakers.map((b, i) => {
                const idx = breakerOffset + i;
                const isActive = idx === activeIndex;
                return (
                  <button
                    key={b.id}
                    id={`search-hit-${idx}`}
                    ref={(el) => {
                      itemRefs.current[idx] = el;
                    }}
                    role="option"
                    aria-selected={isActive}
                    type="button"
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={() => activateItem({ kind: 'breaker', hit: b })}
                    className={`flex w-full items-center justify-between rounded-xl px-3 py-2 text-left text-xs ${
                      isActive
                        ? 'bg-amber-500/15 ring-1 ring-amber-500/50'
                        : 'hover:bg-slate-100 dark:hover:bg-slate-800'
                    }`}
                  >
                    <div className="flex items-center gap-2.5">
                      <Cpu className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" />
                      <span className="font-semibold">
                        {b.label || 'Unnamed Circuit'}
                      </span>
                      <span className="text-slate-600 dark:text-slate-400">
                        {b.panel_name} · #{b.slots_summary}
                      </span>
                    </div>
                    <span className="font-mono text-[11px] text-slate-600 dark:text-slate-400">
                      {b.amperage ? `${b.amperage}A` : ''}
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          {results && results.fixtures.length > 0 && (
            <div>
              <div className="px-2 pb-1 text-[11px] font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400">
                Fixtures &amp; Pins
              </div>
              {results.fixtures.map((f, i) => {
                const idx = fixtureOffset + i;
                const isActive = idx === activeIndex;
                return (
                  <button
                    key={f.id}
                    id={`search-hit-${idx}`}
                    ref={(el) => {
                      itemRefs.current[idx] = el;
                    }}
                    role="option"
                    aria-selected={isActive}
                    type="button"
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={() => activateItem({ kind: 'fixture', hit: f })}
                    className={`flex w-full items-center justify-between rounded-xl px-3 py-2 text-left text-xs ${
                      isActive
                        ? 'bg-amber-500/15 ring-1 ring-amber-500/50'
                        : 'hover:bg-slate-100 dark:hover:bg-slate-800'
                    }`}
                  >
                    <div className="flex items-center gap-2.5">
                      <MapPin className="h-3.5 w-3.5 text-sky-600 dark:text-sky-400" />
                      <span className="font-semibold">{f.name}</span>
                      <span className="text-slate-600 dark:text-slate-400">
                        {f.floor_name}
                        {f.room_name ? ` · ${f.room_name}` : ''}
                      </span>
                    </div>
                    {f.breaker_slots_summary && (
                      <span className="text-[11px] text-amber-700 dark:text-amber-400 font-medium">
                        #{f.breaker_slots_summary} {f.breaker_label || ''}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}

          {results && results.rooms.length > 0 && (
            <div>
              <div className="px-2 pb-1 text-[11px] font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400">
                Rooms
              </div>
              {results.rooms.map((r, i) => {
                const idx = roomOffset + i;
                const isActive = idx === activeIndex;
                return (
                  <button
                    key={r.id}
                    id={`search-hit-${idx}`}
                    ref={(el) => {
                      itemRefs.current[idx] = el;
                    }}
                    role="option"
                    aria-selected={isActive}
                    type="button"
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={() => activateItem({ kind: 'room', hit: r })}
                    className={`flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-xs ${
                      isActive
                        ? 'bg-amber-500/15 ring-1 ring-amber-500/50'
                        : 'hover:bg-slate-100 dark:hover:bg-slate-800'
                    }`}
                  >
                    <Layers className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                    <span className="font-semibold">{r.name}</span>
                    <span className="text-slate-600 dark:text-slate-400">{r.floor_name}</span>
                  </button>
                );
              })}
            </div>
          )}

          {results && results.panels.length > 0 && (
            <div>
              <div className="px-2 pb-1 text-[11px] font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400">
                Panels
              </div>
              {results.panels.map((p, i) => {
                const idx = panelOffset + i;
                const isActive = idx === activeIndex;
                return (
                  <button
                    key={p.id}
                    id={`search-hit-${idx}`}
                    ref={(el) => {
                      itemRefs.current[idx] = el;
                    }}
                    role="option"
                    aria-selected={isActive}
                    type="button"
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={() => activateItem({ kind: 'panel', hit: p })}
                    className={`flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-xs ${
                      isActive
                        ? 'bg-amber-500/15 ring-1 ring-amber-500/50'
                        : 'hover:bg-slate-100 dark:hover:bg-slate-800'
                    }`}
                  >
                    <Cpu className="h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400" />
                    <span className="font-semibold">{p.name}</span>
                    <span className="text-slate-600 dark:text-slate-400">{p.location}</span>
                  </button>
                );
              })}
            </div>
          )}

          {results && results.accessories.length > 0 && (
            <div>
              <div className="px-2 pb-1 text-[11px] font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400">
                Panel Accessories
              </div>
              {results.accessories.map((a, i) => {
                const idx = accessoryOffset + i;
                const isActive = idx === activeIndex;
                return (
                  <button
                    key={a.id}
                    id={`search-hit-${idx}`}
                    ref={(el) => {
                      itemRefs.current[idx] = el;
                    }}
                    role="option"
                    aria-selected={isActive}
                    type="button"
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={() => activateItem({ kind: 'accessory', hit: a })}
                    className={`flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-xs ${
                      isActive
                        ? 'bg-amber-500/15 ring-1 ring-amber-500/50'
                        : 'hover:bg-slate-100 dark:hover:bg-slate-800'
                    }`}
                  >
                    <Wrench className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" />
                    <span className="font-semibold">{a.name}</span>
                    <span className="text-slate-600 dark:text-slate-400">{a.panel_name}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
