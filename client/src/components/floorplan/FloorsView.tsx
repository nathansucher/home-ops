import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowUpRight,
  Box,
  Flame,
  Grid,
  Hand,
  Layers,
  Lock,
  MapPin,
  Maximize2,
  MousePointer,
  Palette,
  Pencil,
  Pentagon,
  Plus,
  QrCode,
  Repeat,
  Settings2,
  ShieldAlert,
  Square,
  Unlock,
  Wrench,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  createRoom,
  getFloor,
  listFloors,
  updateFixture,
  updateRoom,
} from '../../api/floors';
import { listRoomSpecs } from '../../api/assets';
import { listSystemPins, updateSystemPin } from '../../api/systemPins';
import { ApiError } from '../../api/client';
import { RoomSpec } from '../../types/asset';
import {
  PIN_TYPE_META,
  SYSTEM_LAYER_META,
  SystemLayer,
  SystemPin,
} from '../../types/systemPin';
import { EmergencySheetModal } from '../overview/EmergencySheetModal';
import { QrLabelModal } from '../ui/QrLabelModal';
import { SystemPinEditorModal } from './SystemPinEditorModal';
import {
  FIXTURE_TYPE_META,
  Fixture,
  FloorDetail,
  FloorSummary,
  Point2D,
  Room,
  formatAmps,
  isOutletFixtureType,
} from '../../types/floor';
import { getUpstreamGfciChain, polygonBounds } from '../../utils/floorGeometry';
import { FixtureEditorModal } from './FixtureEditorModal';
import {
  FloorCanvas,
  FloorToolMode,
  MAX_CANVAS_ZOOM,
  MIN_CANVAS_ZOOM,
} from './FloorCanvas';
import { FloorEditorModal } from './FloorEditorModal';
import { RoomEditorModal } from './RoomEditorModal';

interface FloorsViewProps {
  forceReadOnly?: boolean;
  initialFloorId?: string | null;
  initialSelectedFixtureId?: string | null;
  initialSelectedRoomId?: string | null;
  initialSelectedSystemPinId?: string | null;
  jumpNonce?: number | null;
  onJumpConsumed?: (nonce: number) => void;
  onOpenPanel?: (panelId: string, breakerId?: string | null) => void;
  onOpenRoomSpecs?: (roomId: string) => void;
  onOpenAsset?: (assetId: string) => void;
}

export function FloorsView({
  forceReadOnly = false,
  initialFloorId = null,
  initialSelectedFixtureId = null,
  initialSelectedRoomId = null,
  initialSelectedSystemPinId = null,
  jumpNonce = null,
  onJumpConsumed,
  onOpenPanel,
  onOpenRoomSpecs,
  onOpenAsset,
}: FloorsViewProps) {
  const [floors, setFloors] = useState<FloorSummary[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(initialFloorId);
  const [detail, setDetail] = useState<FloorDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [toolMode, setToolMode] = useState<FloorToolMode>('select');
  const [stickyTool, setStickyTool] = useState(false);
  const [readOnly, setReadOnly] = useState(false);
  const effectiveReadOnly = forceReadOnly || readOnly;
  const [showGrid, setShowGrid] = useState(true);
  const [movePinsWithRoom, setMovePinsWithRoom] = useState(true);
  const [colorByCircuit, setColorByCircuit] = useState(true);
  const [unassignedOnly, setUnassignedOnly] = useState(false);
  const [generatorOnly, setGeneratorOnly] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [fitNonce, setFitNonce] = useState(0);

  const [selectedRoomId, setSelectedRoomId] = useState<string | null>(
    initialSelectedRoomId
  );
  const [selectedFixtureId, setSelectedFixtureId] = useState<string | null>(
    initialSelectedFixtureId
  );
  const [selectedRoomSpecs, setSelectedRoomSpecs] = useState<RoomSpec[]>([]);
  const [systemPins, setSystemPins] = useState<SystemPin[]>([]);
  const [selectedSystemPinId, setSelectedSystemPinId] = useState<string | null>(
    initialSelectedSystemPinId
  );
  const [showElectricalLayer, setShowElectricalLayer] = useState(true);
  const [visibleLayers, setVisibleLayers] = useState<Record<SystemLayer, boolean>>({
    plumbing: true,
    hvac: true,
    network: true,
    safety: true,
  });
  const [shutoffsOnly, setShutoffsOnly] = useState(false);
  const [systemPinModal, setSystemPinModal] = useState<{
    pin: SystemPin | null;
    pos: { x: number; y: number };
  } | null>(null);
  const [showEmergencySheet, setShowEmergencySheet] = useState(false);
  const [qrTarget, setQrTarget] = useState<{
    title: string;
    subtitle?: string;
    hashPath: string;
  } | null>(null);

  useEffect(() => {
    if (!selectedRoomId) {
      setSelectedRoomSpecs([]);
      return;
    }
    let cancelled = false;
    listRoomSpecs({ room_id: selectedRoomId })
      .then((specs) => {
        if (!cancelled) setSelectedRoomSpecs(specs);
      })
      .catch(() => {
        if (!cancelled) setSelectedRoomSpecs([]);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedRoomId]);

  const [showFloorModal, setShowFloorModal] = useState<'create' | 'edit' | null>(null);
  const [editingRoom, setEditingRoom] = useState<Room | null>(null);
  const [fixtureModal, setFixtureModal] = useState<{
    fixture: Fixture | null;
    pos: { x: number; y: number };
  } | null>(null);

  const refreshSeqRef = useRef(0);
  const didLoadRef = useRef(false);
  const appliedJumpNonceRef = useRef<number | null>(null);
  const pendingRevealPinIdRef = useRef<string | null>(initialSelectedSystemPinId);

  useEffect(() => {
    const targetPinId = pendingRevealPinIdRef.current;
    if (!targetPinId) return;
    const pin = systemPins.find((p) => p.id === targetPinId);
    if (!pin) return;
    pendingRevealPinIdRef.current = null;
    setVisibleLayers((prev) =>
      prev[pin.system_layer] ? prev : { ...prev, [pin.system_layer]: true }
    );
    if (!pin.is_emergency_shutoff) {
      setShutoffsOnly(false);
    }
  }, [systemPins]);

  const refreshAll = useCallback(async (preferId?: string | null) => {
    const seq = ++refreshSeqRef.current;
    try {
      setError(null);
      const list = await listFloors();
      if (seq !== refreshSeqRef.current) return;
      setFloors(list);

      const targetId =
        preferId && list.some((f) => f.id === preferId)
          ? preferId
          : list[0]?.id ?? null;
      setSelectedId(targetId);

      if (targetId) {
        const [d, sp] = await Promise.all([
          getFloor(targetId),
          listSystemPins({ floor_id: targetId }).catch(() => [] as SystemPin[]),
        ]);
        if (seq !== refreshSeqRef.current) return;
        setDetail(d);
        setSystemPins(sp);
      } else {
        setDetail(null);
        setSystemPins([]);
      }
    } catch (err) {
      if (seq === refreshSeqRef.current) {
        setError(err instanceof ApiError ? err.message : 'Failed to load floors.');
      }
    } finally {
      if (seq === refreshSeqRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    if (jumpNonce != null) {
      if (appliedJumpNonceRef.current === jumpNonce) return;
      appliedJumpNonceRef.current = jumpNonce;
      didLoadRef.current = true;
      refreshAll(initialFloorId);
      setSelectedRoomId(initialSelectedRoomId);
      setSelectedFixtureId(initialSelectedFixtureId);
      setSelectedSystemPinId(initialSelectedSystemPinId);
      if (initialSelectedFixtureId) setShowElectricalLayer(true);
      pendingRevealPinIdRef.current = initialSelectedSystemPinId;
      onJumpConsumed?.(jumpNonce);
      return;
    }

    if (!didLoadRef.current) {
      didLoadRef.current = true;
      refreshAll(initialFloorId);
      setSelectedRoomId(initialSelectedRoomId);
      setSelectedFixtureId(initialSelectedFixtureId);
      setSelectedSystemPinId(initialSelectedSystemPinId);
      if (initialSelectedFixtureId) setShowElectricalLayer(true);
      pendingRevealPinIdRef.current = initialSelectedSystemPinId;
    }
  }, [
    refreshAll,
    initialFloorId,
    initialSelectedFixtureId,
    initialSelectedRoomId,
    initialSelectedSystemPinId,
    jumpNonce,
    onJumpConsumed,
  ]);

  async function selectFloor(id: string) {
    const seq = ++refreshSeqRef.current;
    setSelectedId(id);
    setSelectedRoomId(null);
    setSelectedFixtureId(null);
    setSelectedSystemPinId(null);
    try {
      const [d, sp] = await Promise.all([
        getFloor(id),
        listSystemPins({ floor_id: id }).catch(() => [] as SystemPin[]),
      ]);
      if (seq !== refreshSeqRef.current) return;
      setDetail(d);
      setSystemPins(sp);
    } catch (err) {
      if (seq === refreshSeqRef.current) {
        setError(err instanceof ApiError ? err.message : 'Failed to load floor.');
      }
    }
  }

  async function handleCreateRectRoom(rect: {
    x: number;
    y: number;
    width: number;
    height: number;
  }) {
    if (!detail) return;
    const count = detail.rooms.length + 1;
    try {
      const created = await createRoom(detail.id, {
        name: `Room ${count}`,
        ...rect,
        points: null,
        color: '#334155',
        notes: '',
      });
      if (!stickyTool) {
        setToolMode('select');
      }
      await refreshAll(detail.id);
      setSelectedFixtureId(null);
      setSelectedSystemPinId(null);
      setSelectedRoomId(created.id);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to create room.');
    }
  }

  async function handleCreatePolygonRoom(points: Point2D[]) {
    if (!detail) return;
    const count = detail.rooms.length + 1;
    const bounds = polygonBounds(points);
    try {
      const created = await createRoom(detail.id, {
        name: `Room ${count}`,
        ...bounds,
        points,
        color: '#334155',
        notes: '',
      });
      if (!stickyTool) {
        setToolMode('select');
      }
      await refreshAll(detail.id);
      setSelectedFixtureId(null);
      setSelectedSystemPinId(null);
      setSelectedRoomId(created.id);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to create polygon room.');
    }
  }

  async function handleMoveResizeRoom(
    room: Room,
    next: { x: number; y: number; width: number; height: number; points: Point2D[] | null },
    isWholeRoomMove: boolean
  ) {
    if (!detail) return;
    try {
      await updateRoom(room.id, {
        name: room.name,
        ...next,
        color: room.color,
        notes: room.notes,
        translate_fixtures: movePinsWithRoom && isWholeRoomMove,
      });
      await refreshAll(detail.id);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to update room.');
    }
  }

  async function handleMoveFixture(fixture: Fixture, x: number, y: number) {
    if (!detail) return;
    try {
      await updateFixture(fixture.id, {
        room_id: fixture.room_id,
        breaker_id: fixture.breaker_id,
        protected_by_fixture_id: fixture.protected_by_fixture_id,
        linked_panel_id: fixture.linked_panel_id,
        name: fixture.name,
        fixture_type: fixture.fixture_type,
        x,
        y,
        notes: fixture.notes,
        auto_resolve_room: true,
      });
      await refreshAll(detail.id);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to move fixture.');
    }
  }

  async function handleMoveSystemPin(pin: SystemPin, x: number, y: number) {
    if (!detail) return;
    try {
      await updateSystemPin(pin.id, {
        room_id: pin.room_id,
        asset_id: pin.asset_id,
        system_layer: pin.system_layer,
        pin_type: pin.pin_type,
        name: pin.name,
        x,
        y,
        is_emergency_shutoff: pin.is_emergency_shutoff,
        notes: pin.notes,
        auto_resolve_room: true,
      });
      await refreshAll(detail.id);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to move system pin.');
    }
  }

  const visibleSystemPins = systemPins.filter(
    (p) => visibleLayers[p.system_layer] && (!shutoffsOnly || p.is_emergency_shutoff)
  );
  const selectedSystemPin =
    systemPins.find((p) => p.id === selectedSystemPinId) ?? null;

  const selectedFixture =
    detail?.fixtures.find((f) => f.id === selectedFixtureId) ?? null;
  const selectedRoom =
    detail?.rooms.find((r) => r.id === selectedRoomId) ?? null;
  const gfciChain =
    selectedFixture && detail
      ? getUpstreamGfciChain(selectedFixture, detail.fixtures)
      : [];
  const totalUnassigned =
    detail?.fixtures.filter(
      (f) => f.breaker_id === null && f.fixture_type !== 'panel_location'
    ).length ?? 0;

  if (loading) {
    return (
      <div className="py-12 text-center text-sm text-slate-600 dark:text-slate-400">
        Loading floor plans...
      </div>
    );
  }

  return (
    <div className="min-w-0 space-y-4">
      {/* Floor Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          {floors.map((f) => {
            const active = f.id === selectedId;
            return (
              <button
                key={f.id}
                type="button"
                onClick={() => selectFloor(f.id)}
                className={`inline-flex items-center gap-2 rounded-xl border px-3 py-2 text-xs font-medium transition ${
                  active
                    ? 'border-amber-500 bg-amber-500/15 text-amber-700 dark:text-amber-300'
                    : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300'
                }`}
              >
                <Layers className="h-3.5 w-3.5" />
                <span>{f.name}</span>
                {f.unassigned_fixture_count > 0 && (
                  <span
                    className="rounded-full bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-amber-700 dark:text-amber-300"
                    title="Unassigned fixtures"
                  >
                    {f.unassigned_fixture_count}
                  </span>
                )}
              </button>
            );
          })}

          {!forceReadOnly && (
            <button
              type="button"
              onClick={() => setShowFloorModal('create')}
              className="inline-flex items-center gap-1.5 rounded-xl bg-amber-500 px-3 py-2 text-xs font-semibold text-slate-950 hover:bg-amber-400"
            >
              <Plus className="h-3.5 w-3.5" />
              Add Floor
            </button>
          )}
        </div>

        {detail && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setShowEmergencySheet(true)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs font-medium text-red-700 hover:bg-red-500/20 dark:text-red-300"
            >
              <ShieldAlert className="h-3.5 w-3.5" />
              Emergency Sheet
            </button>
            {!forceReadOnly && (
              <button
                type="button"
                onClick={() => setShowFloorModal('edit')}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-medium hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:hover:bg-slate-800"
              >
                <Settings2 className="h-3.5 w-3.5" />
                Floor Settings / Image
              </button>
            )}
          </div>
        )}
      </div>

      {error && (
        <div className="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-xs text-red-700 dark:text-red-400">
          {error}
        </div>
      )}

      {!detail ? (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-12 text-center dark:border-slate-800 dark:bg-slate-900">
          <Layers className="mx-auto mb-3 h-10 w-10 text-amber-500/80" />
          <h2 className="text-base font-semibold mb-1">No Floors Created Yet</h2>
          <p className="mx-auto mb-5 max-w-md text-xs text-slate-600 dark:text-slate-400">
            Add your Basement, 1st Floor, or Garage to draw rooms, optionally upload a blueprint image, and map every outlet, light, and panel location.
          </p>
          {!forceReadOnly && (
            <button
              type="button"
              onClick={() => setShowFloorModal('create')}
              className="inline-flex items-center gap-1.5 rounded-xl bg-amber-500 px-4 py-2.5 text-xs font-semibold text-slate-950 hover:bg-amber-400"
            >
              <Plus className="h-4 w-4" />
              Create First Floor
            </button>
          )}
        </div>
      ) : (
        <>
          {/* Canvas Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-slate-200 bg-white p-2.5 dark:border-slate-800 dark:bg-slate-900">
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  { mode: 'select', label: 'Select', icon: MousePointer },
                  { mode: 'pan', label: 'Pan', icon: Hand },
                  { mode: 'draw_room', label: 'Draw Room', icon: Square },
                  { mode: 'draw_polygon', label: 'L/Poly Room', icon: Pentagon },
                  { mode: 'place_pin', label: 'Place Pin', icon: MapPin },
                  { mode: 'place_system_pin', label: 'System Pin', icon: Wrench },
                ] as const
              ).map((tool) => {
                const Icon = tool.icon;
                const active = toolMode === tool.mode;
                const allowedInReadOnly =
                  tool.mode === 'select' || tool.mode === 'pan';
                return (
                  <button
                    key={tool.mode}
                    type="button"
                    disabled={effectiveReadOnly && !allowedInReadOnly}
                    onClick={() => setToolMode(tool.mode)}
                    title={
                      tool.mode === 'pan'
                        ? 'Drag canvas to pan (or hold Space + drag in any mode)'
                        : undefined
                    }
                    className={`inline-flex min-h-[34px] items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition disabled:opacity-40 ${
                      active
                        ? 'bg-amber-500 text-slate-950 font-semibold'
                        : 'bg-slate-100 text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700'
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" />
                    {tool.label}
                  </button>
                );
              })}

              {!forceReadOnly && (
                <button
                  type="button"
                  aria-pressed={stickyTool}
                  onClick={() => setStickyTool((v) => !v)}
                  title="Keep Draw Room, L/Poly Room, or Place Pin active after each placement"
                  className={`inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
                    stickyTool
                      ? 'border-amber-500 bg-amber-500/15 text-amber-700 dark:text-amber-300'
                      : 'border-slate-300 text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800'
                  }`}
                >
                  <Repeat className="h-3.5 w-3.5" />
                  Keep Tool
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {!forceReadOnly && (
                <button
                  type="button"
                  onClick={() => {
                    const next = !readOnly;
                    setReadOnly(next);
                    if (next && toolMode !== 'pan') {
                      setToolMode('select');
                    }
                  }}
                  className={`inline-flex min-h-[34px] items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-medium ${
                    readOnly
                      ? 'border-amber-500 bg-amber-500/15 text-amber-700 dark:text-amber-300'
                      : 'border-slate-300 dark:border-slate-700'
                  }`}
                  title="Lock layout to prevent accidental drags (ideal on mobile)"
                >
                  {readOnly ? <Lock className="h-3.5 w-3.5" /> : <Unlock className="h-3.5 w-3.5" />}
                  {readOnly ? 'Locked' : 'Unlocked'}
                </button>
              )}

              {!forceReadOnly && (
                <button
                  type="button"
                  onClick={() => setMovePinsWithRoom((v) => !v)}
                  className={`min-h-[34px] rounded-lg border px-2.5 py-1.5 text-xs font-medium ${
                    movePinsWithRoom
                      ? 'border-sky-500/50 bg-sky-500/10 text-sky-700 dark:text-sky-300'
                      : 'border-slate-300 text-slate-600 dark:border-slate-700 dark:text-slate-400'
                  }`}
                  title="Move contained fixture pins when dragging a room"
                >
                  Sync Pins
                </button>
              )}

              <button
                type="button"
                onClick={() => setShowGrid((v) => !v)}
                aria-label="Toggle 20px snap grid"
                className={`inline-flex min-h-[34px] items-center justify-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs ${
                  showGrid
                    ? 'border-slate-400 bg-slate-100 dark:border-slate-600 dark:bg-slate-800'
                    : 'border-slate-300 dark:border-slate-700'
                }`}
                title="Toggle 20px snap grid"
              >
                <Grid className="h-3.5 w-3.5" />
              </button>

              <button
                type="button"
                onClick={() => setColorByCircuit((v) => !v)}
                className={`inline-flex min-h-[34px] items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-medium ${
                  colorByCircuit
                    ? 'border-indigo-500/50 bg-indigo-500/10 text-indigo-700 dark:text-indigo-300'
                    : 'border-slate-300 dark:border-slate-700'
                }`}
                title="Color fixture pins by their assigned breaker circuit color (instead of fixture type)"
              >
                <Palette className="h-3.5 w-3.5" />
                By Circuit
              </button>

              <button
                type="button"
                onClick={() => setUnassignedOnly((v) => !v)}
                className={`inline-flex min-h-[34px] items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-medium ${
                  unassignedOnly
                    ? 'border-amber-500 bg-amber-500/15 text-amber-700 dark:text-amber-300'
                    : 'border-slate-300 dark:border-slate-700'
                }`}
              >
                Unassigned
                <span className="rounded-full bg-amber-500/20 px-1.5 text-[10px] font-bold">
                  {totalUnassigned}
                </span>
              </button>

              <button
                type="button"
                onClick={() => setGeneratorOnly((v) => !v)}
                className={`inline-flex min-h-[34px] items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-medium ${
                  generatorOnly
                    ? 'border-emerald-500 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                    : 'border-slate-300 dark:border-slate-700'
                }`}
                title="Highlight only fixtures on generator-backed circuits (dims others)"
              >
                <Flame className="h-3.5 w-3.5" />
                Gen
              </button>

              <div
                className="flex min-h-[34px] flex-wrap items-center gap-1 rounded-lg border border-slate-300 px-1 dark:border-slate-700"
                title="Ctrl/Cmd + Scroll on canvas to zoom, Space + Drag or Pan tool to pan"
              >
                <button
                  type="button"
                  onClick={() =>
                    setZoom((z) =>
                      Math.max(MIN_CANVAS_ZOOM, Number((z - 0.15).toFixed(2)))
                    )
                  }
                  className="flex min-h-[30px] min-w-[28px] items-center justify-center rounded hover:text-amber-500"
                  aria-label="Zoom out"
                >
                  <ZoomOut className="h-3.5 w-3.5" />
                </button>
                <span className="w-10 text-center text-[11px] font-mono">
                  {Math.round(zoom * 100)}%
                </span>
                <button
                  type="button"
                  onClick={() =>
                    setZoom((z) =>
                      Math.min(MAX_CANVAS_ZOOM, Number((z + 0.15).toFixed(2)))
                    )
                  }
                  className="flex min-h-[30px] min-w-[28px] items-center justify-center rounded hover:text-amber-500"
                  aria-label="Zoom in"
                >
                  <ZoomIn className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setZoom(1)}
                  className="ml-0.5 min-h-[30px] rounded px-1.5 py-0.5 text-[10px] font-medium text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
                  title="Reset zoom to 100%"
                >
                  100%
                </button>
                <button
                  type="button"
                  onClick={() => setFitNonce((n) => n + 1)}
                  className="inline-flex min-h-[30px] items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
                  title="Fit entire floor plan inside viewport (Ctrl/Cmd + Scroll to zoom)"
                >
                  <Maximize2 className="h-3 w-3" />
                  Fit
                </button>
              </div>
            </div>
          </div>

          {/* Layer Filter Bar */}
          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
            <span className="mr-1 font-semibold uppercase tracking-wide text-slate-500">
              Layers:
            </span>
            <button
              type="button"
              onClick={() => setShowElectricalLayer((v) => !v)}
              className={`rounded-full px-2.5 py-1 font-medium transition ${
                showElectricalLayer
                  ? 'bg-amber-500/20 text-amber-700 ring-1 ring-amber-500/40 dark:text-amber-300'
                  : 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400'
              }`}
            >
              Electrical ({detail.fixtures.length})
            </button>
            {(['plumbing', 'hvac', 'network', 'safety'] as SystemLayer[]).map((layer) => {
              const active = visibleLayers[layer];
              const count = systemPins.filter((p) => p.system_layer === layer).length;
              const meta = SYSTEM_LAYER_META[layer];
              return (
                <button
                  key={layer}
                  type="button"
                  onClick={() =>
                    setVisibleLayers((prev) => ({ ...prev, [layer]: !prev[layer] }))
                  }
                  className={`rounded-full px-2.5 py-1 font-medium transition ${
                    active
                      ? `${meta.bgClass} ${meta.textClass} ring-1 ring-current/30`
                      : 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400'
                  }`}
                >
                  {meta.label} ({count})
                </button>
              );
            })}
            <button
              type="button"
              onClick={() => setShutoffsOnly((v) => !v)}
              className={`ml-auto rounded-full px-2.5 py-1 font-medium transition ${
                shutoffsOnly
                  ? 'bg-red-600 text-white'
                  : 'border border-red-500/30 text-red-600 hover:bg-red-500/10 dark:text-red-400'
              }`}
            >
              Shutoffs Only
            </button>
          </div>

          <FloorCanvas
            floor={detail}
            toolMode={toolMode}
            readOnly={effectiveReadOnly}
            showGrid={showGrid}
            colorByCircuit={colorByCircuit}
            unassignedOnly={unassignedOnly}
            generatorOnly={generatorOnly}
            zoom={zoom}
            fitNonce={fitNonce}
            onZoomChange={setZoom}
            selectedRoomId={selectedRoomId}
            selectedFixtureId={selectedFixtureId}
            systemPins={visibleSystemPins}
            showElectricalLayer={showElectricalLayer}
            selectedSystemPinId={selectedSystemPinId}
            onSelectRoom={(r) => {
              setSelectedRoomId(r?.id ?? null);
              if (r) {
                setSelectedFixtureId(null);
                setSelectedSystemPinId(null);
              }
            }}
            onEditRoom={(r) => {
              if (!forceReadOnly) setEditingRoom(r);
            }}
            onSelectFixture={(f) => {
              setSelectedFixtureId(f?.id ?? null);
              if (f) {
                setSelectedRoomId(null);
                setSelectedSystemPinId(null);
              }
            }}
            onEditFixture={(f) => {
              if (!forceReadOnly) {
                setFixtureModal({ fixture: f, pos: { x: f.x, y: f.y } });
              }
            }}
            onSelectSystemPin={(p) => {
              setSelectedSystemPinId(p?.id ?? null);
              if (p) {
                setSelectedFixtureId(null);
                setSelectedRoomId(null);
              }
            }}
            onEditSystemPin={(p) => {
              if (!forceReadOnly) {
                setSystemPinModal({ pin: p, pos: { x: p.x, y: p.y } });
              }
            }}
            onPlaceSystemPin={(x, y) => {
              if (forceReadOnly) return;
              if (!stickyTool) setToolMode('select');
              setSystemPinModal({ pin: null, pos: { x, y } });
            }}
            onMoveSystemPin={handleMoveSystemPin}
            onCreateRectRoom={handleCreateRectRoom}
            onCreatePolygonRoom={handleCreatePolygonRoom}
            onMoveResizeRoom={handleMoveResizeRoom}
            onPlacePin={(x, y) => {
              if (forceReadOnly) return;
              if (!stickyTool) {
                setToolMode('select');
              }
              setFixtureModal({ fixture: null, pos: { x, y } });
            }}
            onMoveFixture={handleMoveFixture}
          />

          {/* Selection Inspector Bar */}
          {selectedFixture && !selectedSystemPin && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-semibold">{selectedFixture.name}</span>
                  <span className="rounded-md bg-slate-200 px-2 py-0.5 text-[11px] font-medium dark:bg-slate-800">
                    {FIXTURE_TYPE_META[selectedFixture.fixture_type].label}
                  </span>
                  {selectedFixture.room_name && (
                    <span className="text-xs text-slate-600 dark:text-slate-400">
                      Room: {selectedFixture.room_name}
                    </span>
                  )}
                </div>

                <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
                  {selectedFixture.breaker_id ? (
                    <span>
                      Fed by <strong>{selectedFixture.panel_name}</strong> · Breaker #
                      {selectedFixture.breaker_slots_summary} (
                      {selectedFixture.breaker_label || 'Unnamed'})
                    </span>
                  ) : selectedFixture.fixture_type !== 'panel_location' ? (
                    <span className="font-medium text-amber-700 dark:text-amber-400">
                      {forceReadOnly
                        ? 'Unassigned'
                        : 'Unassigned — click Edit Pin or double-click pin to link to a breaker'}
                    </span>
                  ) : null}

                  {gfciChain.length > 0 && (
                    <span className="font-medium text-cyan-700 dark:text-cyan-400">
                      → Protected by{' '}
                      {gfciChain.map((g) => g.name).join(' → ')}
                    </span>
                  )}
                </div>

                {isOutletFixtureType(selectedFixture.fixture_type) && (
                  <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px]">
                    <span className="rounded-md bg-amber-500/15 px-2 py-0.5 font-semibold text-amber-700 dark:text-amber-300 tabular-nums">
                      Load: {formatAmps(selectedFixture.total_load_amps)}A
                    </span>
                    {selectedFixture.accessories.map((acc) => (
                      <span
                        key={acc.id}
                        className="rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
                      >
                        {acc.name} ×{acc.quantity} ({formatAmps(acc.amps * acc.quantity)}A)
                      </span>
                    ))}
                  </div>
                )}
              </div>

              <div className="flex items-center gap-2">
                {selectedFixture.linked_panel_id && onOpenPanel && (
                  <button
                    type="button"
                    onClick={() => onOpenPanel(selectedFixture.linked_panel_id!)}
                    className="inline-flex items-center gap-1 rounded-lg bg-indigo-500/15 px-3 py-1.5 text-xs font-semibold text-indigo-700 hover:bg-indigo-500/25 dark:text-indigo-300"
                  >
                    Open {selectedFixture.linked_panel_name || 'Panel'}
                    <ArrowUpRight className="h-3.5 w-3.5" />
                  </button>
                )}
                {selectedFixture.panel_id && onOpenPanel && (
                  <button
                    type="button"
                    onClick={() =>
                      onOpenPanel(selectedFixture.panel_id!, selectedFixture.breaker_id)
                    }
                    className="inline-flex items-center gap-1 rounded-lg bg-amber-500/15 px-3 py-1.5 text-xs font-semibold text-amber-700 hover:bg-amber-500/25 dark:text-amber-300"
                  >
                    Inspect Breaker
                    <ArrowUpRight className="h-3.5 w-3.5" />
                  </button>
                )}
                {!forceReadOnly && (
                  <button
                    type="button"
                    onClick={() =>
                      setFixtureModal({
                        fixture: selectedFixture,
                        pos: { x: selectedFixture.x, y: selectedFixture.y },
                      })
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-xs font-semibold text-amber-700 hover:bg-amber-500/20 dark:text-amber-300"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                    Edit Pin
                  </button>
                )}
              </div>
            </div>
          )}

          {selectedRoom && !selectedFixture && !selectedSystemPin && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
              <div>
                <div className="text-sm font-semibold">{selectedRoom.name}</div>
                <div className="text-xs text-slate-500 dark:text-slate-400">
                  {selectedRoom.points
                    ? `Polygon (${selectedRoom.points.length} vertices)`
                    : `${Math.round(selectedRoom.width)} × ${Math.round(selectedRoom.height)} px`}{' '}
                  ·{' '}
                  {
                    detail.fixtures.filter((f) => f.room_id === selectedRoom.id)
                      .length
                  }{' '}
                  fixtures
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {selectedRoomSpecs.slice(0, 3).map((spec) => (
                  <span
                    key={spec.id}
                    className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] dark:border-slate-700 dark:bg-slate-950"
                  >
                    {spec.color_hex && (
                      <span
                        className="h-3 w-3 rounded-sm border border-black/15"
                        style={{ backgroundColor: spec.color_hex }}
                      />
                    )}
                    <span className="font-medium">{spec.label}</span>
                  </span>
                ))}
                {onOpenRoomSpecs && (
                  <button
                    type="button"
                    onClick={() => onOpenRoomSpecs(selectedRoom.id)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-medium hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
                  >
                    <Palette className="h-3.5 w-3.5 text-violet-500" />
                    Specs{selectedRoomSpecs.length > 0 ? ` (${selectedRoomSpecs.length})` : ''}
                  </button>
                )}
                {!forceReadOnly && (
                  <button
                    type="button"
                    onClick={() => setEditingRoom(selectedRoom)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-xs font-semibold text-amber-700 hover:bg-amber-500/20 dark:text-amber-300"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                    Edit Room
                  </button>
                )}
              </div>
            </div>
          )}

          {selectedSystemPin && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
              <div className="flex items-start gap-3">
                {selectedSystemPin.photo_path && (
                  <img
                    src={`/api/uploads/${encodeURIComponent(selectedSystemPin.photo_path)}`}
                    alt={selectedSystemPin.name}
                    className="h-12 w-12 rounded-lg object-cover border border-slate-200 dark:border-slate-700"
                  />
                )}
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-semibold">{selectedSystemPin.name}</span>
                    <span
                      className={`rounded-md px-2 py-0.5 text-[11px] font-medium ${SYSTEM_LAYER_META[selectedSystemPin.system_layer].bgClass} ${SYSTEM_LAYER_META[selectedSystemPin.system_layer].textClass}`}
                    >
                      {SYSTEM_LAYER_META[selectedSystemPin.system_layer].label} ·{' '}
                      {PIN_TYPE_META[selectedSystemPin.pin_type].label}
                    </span>
                    {selectedSystemPin.is_emergency_shutoff && (
                      <span className="rounded-md bg-red-600 px-2 py-0.5 text-[10px] font-semibold text-white">
                        EMERGENCY SHUTOFF
                      </span>
                    )}
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-3 text-xs text-slate-600 dark:text-slate-400">
                    {selectedSystemPin.room_name && <span>Room: {selectedSystemPin.room_name}</span>}
                    {selectedSystemPin.notes && <span>{selectedSystemPin.notes}</span>}
                  </div>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {selectedSystemPin.asset_id && onOpenAsset && (
                  <button
                    type="button"
                    onClick={() => onOpenAsset(selectedSystemPin.asset_id!)}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-medium hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
                  >
                    <Box className="h-3.5 w-3.5 text-amber-500" />
                    {selectedSystemPin.asset_name ?? 'Asset'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() =>
                    setQrTarget({
                      title: selectedSystemPin.name,
                      subtitle: `${selectedSystemPin.floor_name}${selectedSystemPin.room_name ? ` · ${selectedSystemPin.room_name}` : ''}`,
                      hashPath: `#pin=${selectedSystemPin.id}`,
                    })
                  }
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-medium hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
                >
                  <QrCode className="h-3.5 w-3.5" />
                  QR Label
                </button>
                {!forceReadOnly && (
                  <button
                    type="button"
                    onClick={() =>
                      setSystemPinModal({
                        pin: selectedSystemPin,
                        pos: { x: selectedSystemPin.x, y: selectedSystemPin.y },
                      })
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-xs font-semibold text-amber-700 hover:bg-amber-500/20 dark:text-amber-300"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                    Edit Pin
                  </button>
                )}
              </div>
            </div>
          )}

          {!selectedFixture && !selectedRoom && !selectedSystemPin && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200/80 bg-white/85 px-3.5 py-2 text-xs text-slate-600 dark:border-slate-800 dark:bg-slate-900/60 dark:text-slate-400">
              <span>
                {toolMode === 'pan'
                  ? 'Pan tool active: drag canvas to move around. Ctrl/Cmd + Scroll to zoom.'
                  : toolMode === 'draw_room'
                    ? 'Draw Room: click and drag on the canvas to create a rectangular room.'
                    : toolMode === 'draw_polygon'
                      ? 'L/Poly Room: click points to outline a room, then click start, double-click, or press Finish (Esc to cancel).'
                      : toolMode === 'place_pin'
                        ? 'Place Pin: click anywhere on the canvas to add a fixture.'
                        : toolMode === 'place_system_pin'
                          ? 'System Pin: click anywhere on the canvas to add a plumbing, HVAC/gas, network, or safety marker.'
                          : effectiveReadOnly
                            ? 'Tip: Click any room or fixture pin to inspect. Hold Space + Drag to pan, Ctrl/Cmd + Scroll to zoom.'
                            : 'Tip: Click any room or fixture pin to inspect and edit, or double-click to open its editor. Hold Space + Drag to pan, Ctrl/Cmd + Scroll to zoom.'}
              </span>
              {!forceReadOnly && stickyTool && (
                <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-300">
                  Keep Tool active
                </span>
              )}
            </div>
          )}
        </>
      )}

      {showFloorModal && (
        <FloorEditorModal
          floor={showFloorModal === 'edit' ? detail : null}
          onSaved={(saved) => {
            const switchingFloor = showFloorModal === 'create' || saved.id !== selectedId;
            setShowFloorModal(null);
            if (switchingFloor) {
              setSelectedRoomId(null);
              setSelectedFixtureId(null);
              setSelectedSystemPinId(null);
            }
            refreshAll(saved.id);
          }}
          onBackgroundChanged={(updated) => {
            setDetail(updated);
            setFloors((prev) =>
              prev.map((f) =>
                f.id === updated.id
                  ? {
                      ...f,
                      background_image: updated.background_image,
                      background_opacity: updated.background_opacity,
                      updated_at: updated.updated_at,
                    }
                  : f
              )
            );
          }}
          onDeleted={() => {
            setShowFloorModal(null);
            setSelectedRoomId(null);
            setSelectedFixtureId(null);
            setSelectedSystemPinId(null);
            refreshAll(null);
          }}
          onClose={() => setShowFloorModal(null)}
        />
      )}

      {editingRoom && detail && (
        <RoomEditorModal
          room={editingRoom}
          onSaved={() => {
            setEditingRoom(null);
            refreshAll(detail.id);
          }}
          onDeleted={() => {
            setEditingRoom(null);
            setSelectedRoomId(null);
            refreshAll(detail.id);
          }}
          onClose={() => setEditingRoom(null)}
        />
      )}

      {fixtureModal && detail && (
        <FixtureEditorModal
          floor={detail}
          fixture={
            fixtureModal.fixture
              ? (detail.fixtures.find((f) => f.id === fixtureModal.fixture!.id) ??
                fixtureModal.fixture)
              : null
          }
          initialPos={fixtureModal.pos}
          onSaved={(savedId) => {
            setFixtureModal(null);
            setSelectedRoomId(null);
            setSelectedSystemPinId(null);
            setSelectedFixtureId(savedId);
            refreshAll(detail.id);
          }}
          onAccessoriesChanged={() => {
            void refreshAll(detail.id);
          }}
          onDeleted={() => {
            setFixtureModal(null);
            setSelectedFixtureId(null);
            refreshAll(detail.id);
          }}
          onClose={() => setFixtureModal(null)}
        />
      )}

      {systemPinModal && detail && (
        <SystemPinEditorModal
          floorId={detail.id}
          rooms={detail.rooms}
          pin={systemPinModal.pin}
          defaultPos={systemPinModal.pos}
          onSaved={(saved) => {
            setSystemPinModal(null);
            setSelectedFixtureId(null);
            setSelectedRoomId(null);
            setSelectedSystemPinId(saved.id);
            void refreshAll(detail.id);
          }}
          onPhotoChanged={(updated) => {
            setSystemPins((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
            setSystemPinModal((prev) => (prev ? { ...prev, pin: updated } : null));
          }}
          onDeleted={() => {
            setSystemPinModal(null);
            setSelectedSystemPinId(null);
            void refreshAll(detail.id);
          }}
          onClose={() => setSystemPinModal(null)}
        />
      )}

      {showEmergencySheet && (
        <EmergencySheetModal onClose={() => setShowEmergencySheet(false)} />
      )}

      {qrTarget && (
        <QrLabelModal
          title={qrTarget.title}
          subtitle={qrTarget.subtitle}
          hashPath={qrTarget.hashPath}
          onClose={() => setQrTarget(null)}
        />
      )}
    </div>
  );
}
