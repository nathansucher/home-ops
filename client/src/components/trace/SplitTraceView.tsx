import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRightLeft,
  Cpu,
  Layers,
  Maximize2,
  Minimize2,
  Printer,
  Route,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { getFloor, listFloors, updateFixture } from '../../api/floors';
import { getPanel, listPanels } from '../../api/panels';
import { ApiError } from '../../api/client';
import { Fixture, FloorDetail, Room, formatAmps, isOutletFixtureType } from '../../types/floor';
import { Breaker, PanelDetail, getCircuitLoadStatus } from '../../types/panel';
import { getUpstreamGfciChain } from '../../utils/floorGeometry';
import { formatSlotSummary } from '../../utils/panelGeometry';
import { FloorCanvas } from '../floorplan/FloorCanvas';
import { PanelBoard } from '../panel/PanelBoard';
import { PrintDirectory } from '../panel/PrintDirectory';

interface SplitTraceViewProps {
  readOnly?: boolean;
  initialPanelId?: string | null;
  initialBreakerId?: string | null;
  initialFloorId?: string | null;
  initialFixtureId?: string | null;
  panelJumpNonce?: number | null;
  floorJumpNonce?: number | null;
  onPanelJumpConsumed?: (nonce: number) => void;
  onFloorJumpConsumed?: (nonce: number) => void;
}

function getTracedBreakerIdsForBreaker(
  breakerId: string,
  allBreakersMap: Map<string, { panel: PanelDetail; breaker: Breaker }>
): Set<string> {
  const set = new Set<string>([breakerId]);
  const entry = allBreakersMap.get(breakerId);
  if (
    entry &&
    entry.panel.bus_type === 'split_bus' &&
    entry.breaker.device_role === 'lower_bus_main'
  ) {
    for (const b of entry.panel.breakers) {
      if (b.bus_section === 'lower') {
        set.add(b.id);
      }
    }
  }
  return set;
}

export function SplitTraceView({
  readOnly = false,
  initialPanelId = null,
  initialBreakerId = null,
  initialFloorId = null,
  initialFixtureId = null,
  panelJumpNonce = null,
  floorJumpNonce = null,
  onPanelJumpConsumed,
  onFloorJumpConsumed,
}: SplitTraceViewProps) {
  const [panels, setPanels] = useState<PanelDetail[]>([]);
  const [floors, setFloors] = useState<FloorDetail[]>([]);
  const [activePanelId, setActivePanelId] = useState<string | null>(initialPanelId);
  const [activeFloorId, setActiveFloorId] = useState<string | null>(initialFloorId);

  const [selectedBreakerId, setSelectedBreakerId] = useState<string | null>(
    initialBreakerId
  );
  const [hoveredBreakerId, setHoveredBreakerId] = useState<string | null>(null);
  const [selectedFixtureId, setSelectedFixtureId] = useState<string | null>(
    initialFixtureId
  );
  const [selectedRoomId, setSelectedRoomId] = useState<string | null>(null);

  const [mobilePane, setMobilePane] = useState<'panel' | 'floor'>('panel');
  const [floorExpanded, setFloorExpanded] = useState(false);
  const [floorZoom, setFloorZoom] = useState(1);
  const [floorFitNonce, setFloorFitNonce] = useState(0);
  const [assignMode, setAssignMode] = useState(false);
  const [savingFixtureId, setSavingFixtureId] = useState<string | null>(null);
  const [assignError, setAssignError] = useState<string | null>(null);
  const [showPrint, setShowPrint] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadSeqRef = useRef(0);
  const appliedPanelJumpNonceRef = useRef<number | null>(null);
  const appliedFloorJumpNonceRef = useRef<number | null>(null);

  const loadAll = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    try {
      setError(null);
      const [panelSummaries, floorSummaries] = await Promise.all([
        listPanels('active'),
        listFloors(),
      ]);
      if (seq !== loadSeqRef.current) return;

      const [panelDetails, floorDetails] = await Promise.all([
        Promise.all(panelSummaries.map((p) => getPanel(p.id))),
        Promise.all(floorSummaries.map((f) => getFloor(f.id))),
      ]);
      if (seq !== loadSeqRef.current) return;

      setPanels(panelDetails);
      setFloors(floorDetails);

      setActivePanelId((prev) =>
        prev && panelDetails.some((p) => p.id === prev)
          ? prev
          : panelDetails[0]?.id ?? null
      );
      setActiveFloorId((prev) =>
        prev && floorDetails.some((f) => f.id === prev)
          ? prev
          : floorDetails[0]?.id ?? null
      );
    } catch (err) {
      if (seq === loadSeqRef.current) {
        setError(err instanceof ApiError ? err.message : 'Failed to load trace data.');
      }
    } finally {
      if (seq === loadSeqRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  useEffect(() => {
    if (panelJumpNonce != null && appliedPanelJumpNonceRef.current !== panelJumpNonce) {
      appliedPanelJumpNonceRef.current = panelJumpNonce;
      if (initialPanelId) setActivePanelId(initialPanelId);
      setSelectedBreakerId(initialBreakerId ?? null);
      setHoveredBreakerId(null);
      setSelectedRoomId(null);
      onPanelJumpConsumed?.(panelJumpNonce);
    }
  }, [panelJumpNonce, initialPanelId, initialBreakerId, onPanelJumpConsumed]);

  useEffect(() => {
    if (floorJumpNonce != null && appliedFloorJumpNonceRef.current !== floorJumpNonce) {
      appliedFloorJumpNonceRef.current = floorJumpNonce;
      if (initialFloorId) setActiveFloorId(initialFloorId);
      setSelectedFixtureId(initialFixtureId ?? null);
      setHoveredBreakerId(null);
      setSelectedRoomId(null);
      onFloorJumpConsumed?.(floorJumpNonce);
    }
  }, [floorJumpNonce, initialFloorId, initialFixtureId, onFloorJumpConsumed]);

  const activePanel = useMemo(
    () => panels.find((p) => p.id === activePanelId) ?? null,
    [panels, activePanelId]
  );

  const activeFloor = useMemo(
    () => floors.find((f) => f.id === activeFloorId) ?? null,
    [floors, activeFloorId]
  );

  const allFixtures = useMemo(
    () => floors.flatMap((f) => f.fixtures),
    [floors]
  );

  const allBreakersMap = useMemo(() => {
    const map = new Map<string, { panel: PanelDetail; breaker: Breaker }>();
    for (const p of panels) {
      for (const b of p.breakers) {
        map.set(b.id, { panel: p, breaker: b });
      }
    }
    return map;
  }, [panels]);

  // Compute active traced breaker set (supports Bulldog lower_bus_main cascade + room selection!)
  const tracedBreakerIds = useMemo(() => {
    const primaryBreakerId = hoveredBreakerId ?? selectedBreakerId;
    if (primaryBreakerId) {
      return getTracedBreakerIdsForBreaker(primaryBreakerId, allBreakersMap);
    }

    const set = new Set<string>();
    if (selectedRoomId && activeFloor) {
      for (const fx of activeFloor.fixtures) {
        if (fx.room_id === selectedRoomId && fx.breaker_id) {
          set.add(fx.breaker_id);
        }
      }
    }

    return set;
  }, [
    hoveredBreakerId,
    selectedBreakerId,
    selectedRoomId,
    activeFloor,
    allBreakersMap,
  ]);

  // Compute highlighted room IDs across the active floor from traced breakers
  const highlightedRoomIds = useMemo(() => {
    const set = new Set<string>();
    if (!activeFloor || tracedBreakerIds.size === 0) return set;
    for (const fx of activeFloor.fixtures) {
      if (fx.breaker_id && tracedBreakerIds.has(fx.breaker_id) && fx.room_id) {
        set.add(fx.room_id);
      }
    }
    return set;
  }, [activeFloor, tracedBreakerIds]);

  // Per-floor match counts when tracing a breaker (shows floor badges when circuits span floors)
  const floorHitSummary = useMemo(() => {
    if (tracedBreakerIds.size === 0) return [];
    return floors
      .map((f) => ({
        floor: f,
        count: f.fixtures.filter(
          (fx) => fx.breaker_id && tracedBreakerIds.has(fx.breaker_id)
        ).length,
      }))
      .filter((item) => item.count > 0);
  }, [floors, tracedBreakerIds]);

  function handleSelectBreaker(breaker: Breaker) {
    setHoveredBreakerId(null);
    setSelectedRoomId(null);
    setSelectedFixtureId(null);

    const nextSelectedId = selectedBreakerId === breaker.id ? null : breaker.id;
    setSelectedBreakerId(nextSelectedId);

    if (!nextSelectedId) return;

    // Include cascaded breakers (e.g., split-bus lower_bus_main) when finding matching floors.
    // Auto-switch only on explicit breaker selection so manual floor tab clicks are never overridden.
    const targetBreakerIds = getTracedBreakerIdsForBreaker(
      nextSelectedId,
      allBreakersMap
    );
    const hitsOnActiveFloor =
      activeFloor?.fixtures.some(
        (fx) => fx.breaker_id !== null && targetBreakerIds.has(fx.breaker_id)
      ) ?? false;
    if (!hitsOnActiveFloor) {
      const firstFloorWithHit = floors.find((f) =>
        f.fixtures.some(
          (fx) => fx.breaker_id !== null && targetBreakerIds.has(fx.breaker_id)
        )
      );
      if (firstFloorWithHit) {
        setActiveFloorId(firstFloorWithHit.id);
      }
    }
  }

  async function reassignFixture(fixture: Fixture, nextBreakerId: string | null) {
    if (readOnly) return;
    setSavingFixtureId(fixture.id);
    setAssignError(null);
    try {
      const updated = await updateFixture(fixture.id, {
        room_id: fixture.room_id,
        breaker_id: nextBreakerId,
        protected_by_fixture_id: fixture.protected_by_fixture_id,
        linked_panel_id: fixture.linked_panel_id,
        name: fixture.name,
        fixture_type: fixture.fixture_type,
        x: fixture.x,
        y: fixture.y,
        notes: fixture.notes,
      });
      // Invalidate any earlier in-flight loadAll() before applying optimistic state.
      loadSeqRef.current += 1;
      setFloors((prev) =>
        prev.map((f) =>
          f.id === updated.floor_id
            ? {
                ...f,
                fixtures: f.fixtures.map((fx) => (fx.id === updated.id ? updated : fx)),
              }
            : f
        )
      );
      void loadAll();
    } catch (err) {
      setAssignError(
        err instanceof ApiError ? err.message : 'Failed to reassign fixture circuit.'
      );
    } finally {
      setSavingFixtureId(null);
    }
  }

  function handleSelectFixture(fixture: Fixture | null) {
    setHoveredBreakerId(null);
    setSelectedRoomId(null);
    setSelectedFixtureId(fixture?.id ?? null);
    if (!fixture) {
      if (!assignMode) setSelectedBreakerId(null);
      return;
    }
    if (!readOnly && assignMode && selectedBreakerId) {
      if (fixture.breaker_id !== selectedBreakerId) {
        void reassignFixture(fixture, selectedBreakerId);
      }
      return;
    }
    if (fixture.linked_panel_id) {
      setActivePanelId(fixture.linked_panel_id);
      setSelectedBreakerId(null);
      return;
    }
    if (fixture.breaker_id) {
      setSelectedBreakerId(fixture.breaker_id);
      const owner = allBreakersMap.get(fixture.breaker_id);
      if (owner) {
        setActivePanelId(owner.panel.id);
      }
    } else {
      setSelectedBreakerId(null);
    }
  }

  function handleSelectRoom(room: Room | null) {
    setHoveredBreakerId(null);
    setSelectedFixtureId(null);
    if (assignMode) {
      if (!selectedBreakerId) {
        setSelectedRoomId(room?.id ?? null);
      }
      return;
    }
    setSelectedBreakerId(null);
    setSelectedRoomId(room?.id ?? null);

    if (room && activeFloor) {
      const firstLinked = activeFloor.fixtures.find(
        (fx) => fx.room_id === room.id && fx.breaker_id
      );
      if (firstLinked?.breaker_id) {
        const owner = allBreakersMap.get(firstLinked.breaker_id);
        if (owner) setActivePanelId(owner.panel.id);
      }
    }
  }

  function clearTrace() {
    setSelectedBreakerId(null);
    setHoveredBreakerId(null);
    setSelectedFixtureId(null);
    setSelectedRoomId(null);
  }

  const selectedFixture =
    allFixtures.find((f) => f.id === selectedFixtureId) ?? null;
  const gfciChain = selectedFixture
    ? getUpstreamGfciChain(selectedFixture, allFixtures)
    : [];
  const primaryBreakerId = hoveredBreakerId ?? selectedBreakerId;
  const primaryBreaker = primaryBreakerId
    ? allBreakersMap.get(primaryBreakerId)?.breaker ?? null
    : null;
  const primaryLoadStatus =
    primaryBreaker && primaryBreaker.device_role !== 'blank'
      ? getCircuitLoadStatus(
          primaryBreaker.estimated_load_amps,
          primaryBreaker.amperage,
          primaryBreaker.nec_design_amps
        )
      : { pct: null, level: 'none' as const };

  if (loading) {
    return (
      <div className="py-12 text-center text-sm text-slate-600 dark:text-slate-400">
        Loading split trace workspace...
      </div>
    );
  }

  if (error) {
    return (
      <div className="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-xs text-red-700 dark:text-red-400">
        {error}
      </div>
    );
  }

  if (panels.length === 0 || floors.length === 0) {
    return (
      <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center dark:border-slate-800 dark:bg-slate-900">
        <Route className="mx-auto mb-3 h-10 w-10 text-amber-500/80" />
        <h2 className="text-base font-semibold mb-1">Split-View Trace Needs Panels &amp; Floors</h2>
        <p className="mx-auto max-w-md text-xs text-slate-500 dark:text-slate-400">
          Add at least one electrical panel on the <strong>Panels</strong> tab and one floor on the <strong>Floors</strong> tab to trace circuits bidirectionally.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Trace Status & Controls Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-center gap-2">
          <Route className="h-4 w-4 text-amber-500" />
          <span className="text-xs font-semibold">Bidirectional Trace</span>

          {floorHitSummary.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              {floorHitSummary.map(({ floor, count }) => (
                <button
                  key={floor.id}
                  type="button"
                  onClick={() => {
                    setActiveFloorId(floor.id);
                    setMobilePane('floor');
                  }}
                  className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium transition ${
                    floor.id === activeFloorId
                      ? 'bg-amber-500 text-slate-950 font-semibold'
                      : 'bg-amber-500/15 text-amber-700 hover:bg-amber-500/25 dark:text-amber-300'
                  }`}
                >
                  {floor.name} ({count})
                </button>
              ))}
            </div>
          )}

          {selectedFixture && gfciChain.length > 0 && (
            <span className="text-xs font-medium text-cyan-700 dark:text-cyan-400">
              GFCI: {gfciChain.map((g) => g.name).join(' → ')}
            </span>
          )}

          {primaryBreaker && primaryLoadStatus.level !== 'none' && (
            <span
              className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold tabular-nums ${
                primaryLoadStatus.level === 'overload'
                  ? 'bg-red-500/15 text-red-700 dark:text-red-300'
                  : primaryLoadStatus.level === 'high'
                    ? 'bg-amber-500/20 text-amber-700 dark:text-amber-300'
                    : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
              }`}
              title={`Operating: ${formatAmps(primaryBreaker.estimated_load_amps)}A · Continuous: ${formatAmps(primaryBreaker.continuous_load_amps)}A · All-on peak: ${formatAmps(primaryBreaker.connected_peak_amps)}A`}
            >
              Load: {formatAmps(primaryBreaker.estimated_load_amps)}A
              {primaryBreaker.amperage ? ` / ${primaryBreaker.amperage}A` : ''}
              {primaryLoadStatus.pct !== null ? ` (${primaryLoadStatus.pct}%)` : ''}
            </span>
          )}

          {!readOnly && selectedBreakerId && assignMode && allBreakersMap.has(selectedBreakerId) && (
            <span className="rounded-full bg-amber-500/15 px-2.5 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-300">
              Click fixtures to assign → #{formatSlotSummary(allBreakersMap.get(selectedBreakerId)!.breaker.slots)}{' '}
              ({allBreakersMap.get(selectedBreakerId)!.breaker.label || 'Unnamed'})
            </span>
          )}

          {!readOnly && !selectedBreakerId && assignMode && (
            <span className="rounded-full bg-slate-200 px-2.5 py-0.5 text-[11px] font-medium text-slate-700 dark:bg-slate-800 dark:text-slate-300">
              Select a breaker on the left, then click fixtures to assign
            </span>
          )}

          {(selectedBreakerId || selectedFixtureId || selectedRoomId) && (
            <button
              type="button"
              onClick={clearTrace}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-2 py-1 text-[11px] hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
            >
              <X className="h-3 w-3" /> Clear
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {!readOnly && (
            <button
              type="button"
              onClick={() => setAssignMode((v) => !v)}
              title="When enabled, select a breaker on the left and click fixtures on the floor plan to assign them to that circuit"
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
                assignMode
                  ? 'border-amber-500 bg-amber-500/15 text-amber-700 dark:text-amber-300'
                  : 'border-slate-300 hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800'
              }`}
            >
              <ArrowRightLeft className="h-3.5 w-3.5" />
              <span>Reassign Mode</span>
            </button>
          )}
          {/* Mobile basement toggle */}
          <div className="flex lg:hidden rounded-lg border border-slate-300 p-0.5 dark:border-slate-700">
            <button
              type="button"
              onClick={() => setMobilePane('panel')}
              className={`rounded-md px-2.5 py-1 text-xs font-medium ${
                mobilePane === 'panel'
                  ? 'bg-amber-500 text-slate-950 font-semibold'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              Panel
            </button>
            <button
              type="button"
              onClick={() => setMobilePane('floor')}
              className={`rounded-md px-2.5 py-1 text-xs font-medium ${
                mobilePane === 'floor'
                  ? 'bg-amber-500 text-slate-950 font-semibold'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              Floor Plan
            </button>
          </div>

          {activePanel && (
            <button
              type="button"
              onClick={() => setShowPrint(true)}
              aria-label="Print Directory"
              title="Print Directory"
              className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-medium hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
            >
              <Printer className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Print Directory</span>
            </button>
          )}
        </div>
      </div>

      {/* Desktop Split View / Mobile Switcher */}
      <div
        className={`grid gap-5 items-start ${
          floorExpanded
            ? 'lg:grid-cols-1'
            : 'lg:grid-cols-[minmax(480px,1fr)_minmax(0,1.35fr)]'
        }`}
      >
        {/* Left: Panel */}
        <div
          className={`${mobilePane === 'panel' ? 'block' : 'hidden'} min-w-0 ${
            floorExpanded ? 'lg:hidden' : 'lg:block'
          } space-y-3`}
        >
          <div className="flex flex-wrap items-center gap-1.5">
            {panels.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => setActivePanelId(p.id)}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium ${
                  p.id === activePanelId
                    ? 'border-amber-500 bg-amber-500/15 text-amber-700 dark:text-amber-300'
                    : 'border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900'
                }`}
              >
                <Cpu className="h-3.5 w-3.5" />
                {p.name}
              </button>
            ))}
          </div>

          {activePanel && (
            <PanelBoard
              panel={activePanel}
              warnings={activePanel.warnings}
              selectedBreakerId={selectedBreakerId}
              highlightedBreakerIds={tracedBreakerIds}
              onSelectBreaker={handleSelectBreaker}
              onHoverBreaker={(b) => {
                if (selectedBreakerId || selectedFixtureId || selectedRoomId) return;
                setHoveredBreakerId(b?.id ?? null);
              }}
              onJumpToPanel={(pid) => setActivePanelId(pid)}
            />
          )}
        </div>

        {/* Right: Floor Plan */}
        <div className={`${mobilePane === 'floor' ? 'block' : 'hidden'} min-w-0 lg:block space-y-3`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {floors.map((f) => {
                const hitCount = f.fixtures.filter(
                  (fx) => fx.breaker_id && tracedBreakerIds.has(fx.breaker_id)
                ).length;
                return (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => {
                      setActiveFloorId(f.id);
                      setFloorFitNonce((n) => n + 1);
                    }}
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium ${
                      f.id === activeFloorId
                        ? 'border-amber-500 bg-amber-500/15 text-amber-700 dark:text-amber-300'
                        : 'border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900'
                    }`}
                  >
                    <Layers className="h-3.5 w-3.5" />
                    {f.name}
                    {hitCount > 0 && (
                      <span className="rounded-full bg-amber-500 px-1.5 text-[10px] font-bold text-slate-950">
                        {hitCount}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            {activeFloor && (
              <div className="flex items-center gap-1 rounded-lg border border-slate-200 bg-white p-0.5 dark:border-slate-800 dark:bg-slate-900">
                <button
                  type="button"
                  onClick={() =>
                    setFloorZoom((z) => Math.max(0.4, Math.round((z - 0.15) * 100) / 100))
                  }
                  aria-label="Zoom out floor plan"
                  title="Zoom out"
                  className="inline-flex h-7 w-7 items-center justify-center rounded text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
                >
                  <ZoomOut className="h-3.5 w-3.5" />
                </button>
                <span className="min-w-[40px] text-center text-[11px] font-medium tabular-nums text-slate-600 dark:text-slate-300">
                  {Math.round(floorZoom * 100)}%
                </span>
                <button
                  type="button"
                  onClick={() =>
                    setFloorZoom((z) => Math.min(2.5, Math.round((z + 0.15) * 100) / 100))
                  }
                  aria-label="Zoom in floor plan"
                  title="Zoom in"
                  className="inline-flex h-7 w-7 items-center justify-center rounded text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
                >
                  <ZoomIn className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setFloorFitNonce((n) => n + 1)}
                  title="Fit floor plan to view (Ctrl/Cmd + Scroll to zoom)"
                  className="rounded px-1.5 py-1 text-[11px] font-medium text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
                >
                  Fit
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setFloorExpanded((v) => !v);
                    setFloorFitNonce((n) => n + 1);
                  }}
                  title={floorExpanded ? 'Show split view' : 'Expand floor plan'}
                  aria-label={floorExpanded ? 'Show split view' : 'Expand floor plan'}
                  className="hidden lg:inline-flex h-7 items-center gap-1 rounded px-1.5 text-[11px] font-medium text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
                >
                  {floorExpanded ? (
                    <Minimize2 className="h-3.5 w-3.5" />
                  ) : (
                    <Maximize2 className="h-3.5 w-3.5" />
                  )}
                  <span>{floorExpanded ? 'Split' : 'Expand'}</span>
                </button>
              </div>
            )}
          </div>

          {activeFloor && (
            <FloorCanvas
              floor={activeFloor}
              toolMode="select"
              readOnly={true}
              showGrid={false}
              colorByCircuit={true}
              unassignedOnly={false}
              generatorOnly={false}
              zoom={floorZoom}
              fitNonce={floorFitNonce}
              onZoomChange={setFloorZoom}
              fitToContainer={false}
              containerClassName={
                assignMode
                  ? 'border-2 border-amber-500 ring-2 ring-amber-500/25'
                  : undefined
              }
              banner={
                assignMode ? (
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-500/40 bg-amber-500/15 px-3.5 py-2 text-xs text-amber-900 dark:text-amber-200">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="inline-flex items-center gap-1 rounded-md bg-amber-500 px-2 py-0.5 text-[11px] font-bold uppercase tracking-wide text-slate-950">
                        <ArrowRightLeft className="h-3 w-3" />
                        Reassign Mode
                      </span>
                      {selectedBreakerId && allBreakersMap.has(selectedBreakerId) ? (
                        <span>
                          Click any fixture pin below to assign it to{' '}
                          <strong className="text-amber-950 dark:text-amber-300">
                            #
                            {formatSlotSummary(
                              allBreakersMap.get(selectedBreakerId)!.breaker.slots
                            )}{' '}
                            (
                            {allBreakersMap.get(selectedBreakerId)!.breaker.label ||
                              'Unnamed'}
                            )
                          </strong>
                        </span>
                      ) : (
                        <span>
                          Select a breaker on the left panel, then click a fixture pin below to assign it.
                        </span>
                      )}
                      {savingFixtureId && (
                        <span className="text-[11px] font-semibold text-amber-800 dark:text-amber-300">
                          Saving...
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => setAssignMode(false)}
                      className="inline-flex items-center gap-1 rounded-md border border-amber-600/35 bg-white/80 px-2 py-0.5 text-[11px] font-medium text-amber-900 hover:bg-white dark:border-amber-400/40 dark:bg-slate-950/60 dark:text-amber-200 dark:hover:bg-slate-900"
                    >
                      <X className="h-3 w-3" />
                      Exit
                    </button>
                  </div>
                ) : undefined
              }
              selectedRoomId={selectedRoomId}
              selectedFixtureId={selectedFixtureId}
              highlightedBreakerIds={tracedBreakerIds}
              highlightedRoomIds={highlightedRoomIds}
              onSelectRoom={handleSelectRoom}
              onEditRoom={() => {}}
              onSelectFixture={handleSelectFixture}
              onEditFixture={() => {}}
              onCreateRectRoom={() => {}}
              onCreatePolygonRoom={() => {}}
              onMoveResizeRoom={() => {}}
              onPlacePin={() => {}}
              onMoveFixture={() => {}}
            />
          )}

          {assignError && (
            <div className="rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-700 dark:text-red-300">
              {assignError}
            </div>
          )}

          {selectedFixture && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-3 text-xs dark:border-slate-800 dark:bg-slate-900">
              <div className="min-w-0">
                <strong>{selectedFixture.name}</strong>
                {selectedFixture.breaker_id && allBreakersMap.has(selectedFixture.breaker_id) ? (
                  <span className="ml-2 text-slate-500 dark:text-slate-300">
                    → {allBreakersMap.get(selectedFixture.breaker_id)!.panel.name} · Breaker #
                    {formatSlotSummary(
                      allBreakersMap.get(selectedFixture.breaker_id)!.breaker.slots
                    )}{' '}
                    ({allBreakersMap.get(selectedFixture.breaker_id)!.breaker.label})
                  </span>
                ) : (
                  <span className="ml-2 font-medium text-amber-700 dark:text-amber-400">Unassigned fixture</span>
                )}
                {isOutletFixtureType(selectedFixture.fixture_type) &&
                  selectedFixture.accessories.length > 0 && (
                    <div className="mt-1.5 flex flex-wrap items-center gap-1 text-[11px]">
                      <span className="rounded bg-amber-500/15 px-1.5 py-0.5 font-semibold text-amber-700 dark:text-amber-300 tabular-nums">
                        {formatAmps(selectedFixture.total_load_amps)}A
                      </span>
                      {selectedFixture.accessories.map((acc) => (
                        <span
                          key={acc.id}
                          className="rounded bg-slate-100 px-1.5 py-0.5 text-slate-600 dark:bg-slate-800 dark:text-slate-300"
                        >
                          {acc.name} ×{acc.quantity} ({formatAmps(acc.amps * acc.quantity)}A)
                        </span>
                      ))}
                    </div>
                  )}
              </div>

              {!readOnly && (
                <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
                  <label
                    htmlFor="trace-reassign-breaker"
                    className="text-[11px] font-medium text-slate-500 dark:text-slate-400"
                  >
                    Circuit:
                  </label>
                  <select
                    id="trace-reassign-breaker"
                    disabled={savingFixtureId === selectedFixture.id}
                    value={selectedFixture.breaker_id ?? ''}
                    onChange={(e) => {
                      const nextId = e.target.value || null;
                      void reassignFixture(selectedFixture, nextId);
                      if (nextId) {
                        const owner = allBreakersMap.get(nextId);
                        if (owner) setActivePanelId(owner.panel.id);
                        setSelectedBreakerId(nextId);
                      } else {
                        setSelectedBreakerId(null);
                      }
                    }}
                    className="min-w-0 max-w-full rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
                  >
                    <option value="">— Unassigned —</option>
                    {panels.map((p) => (
                      <optgroup key={p.id} label={p.name}>
                        {p.breakers
                          .filter((b) => b.device_role !== 'blank')
                          .map((b) => (
                            <option key={b.id} value={b.id}>
                              #{formatSlotSummary(b.slots)} · {b.label || 'Unnamed'} (
                              {b.amperage ? `${b.amperage}A` : '—'})
                            </option>
                          ))}
                      </optgroup>
                    ))}
                  </select>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {showPrint && activePanel && (
        <PrintDirectory panel={activePanel} onClose={() => setShowPrint(false)} />
      )}
    </div>
  );
}
