import {
  PointerEvent as ReactPointerEvent,
  ReactNode,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  FIXTURE_TYPE_META,
  Fixture,
  FloorDetail,
  Point2D,
  Room,
  formatAmps,
} from '../../types/floor';
import {
  PIN_TYPE_META,
  SYSTEM_LAYER_META,
  SystemPin,
} from '../../types/systemPin';
import { safeHexColor } from '../../utils/color';
import {
  computeClampedRoomLabelPos,
  computeFixtureLabelPlacements,
  dedupePolygonPoints,
  hasPolygonSelfIntersection,
  isValidPolygon,
  polygonBounds,
  snapToGrid,
} from '../../utils/floorGeometry';

export type FloorToolMode =
  | 'select'
  | 'pan'
  | 'draw_room'
  | 'draw_polygon'
  | 'place_pin'
  | 'place_system_pin';

export const MIN_CANVAS_ZOOM = 0.25;
export const MAX_CANVAS_ZOOM = 3.0;

interface FloorCanvasProps {
  floor: FloorDetail;
  toolMode: FloorToolMode;
  readOnly: boolean;
  showGrid: boolean;
  colorByCircuit: boolean;
  unassignedOnly: boolean;
  generatorOnly: boolean;
  zoom: number;
  fitToContainer?: boolean;
  fitNonce?: number;
  onZoomChange?: (zoom: number) => void;
  banner?: ReactNode;
  containerClassName?: string;
  selectedRoomId: string | null;
  selectedFixtureId: string | null;
  systemPins?: SystemPin[];
  showElectricalLayer?: boolean;
  selectedSystemPinId?: string | null;
  highlightedBreakerId?: string | null;
  highlightedBreakerIds?: Set<string>;
  highlightedRoomIds?: Set<string>;
  onSelectRoom: (room: Room | null) => void;
  onEditRoom: (room: Room) => void;
  onSelectFixture: (fixture: Fixture | null) => void;
  onEditFixture: (fixture: Fixture) => void;
  onSelectSystemPin?: (pin: SystemPin | null) => void;
  onEditSystemPin?: (pin: SystemPin) => void;
  onPlaceSystemPin?: (x: number, y: number) => void;
  onMoveSystemPin?: (pin: SystemPin, x: number, y: number) => void;
  onCreateRectRoom: (rect: { x: number; y: number; width: number; height: number }) => void;
  onCreatePolygonRoom: (points: Point2D[]) => void;
  onMoveResizeRoom: (
    room: Room,
    next: { x: number; y: number; width: number; height: number; points: Point2D[] | null },
    isWholeRoomMove: boolean
  ) => void;
  onPlacePin: (x: number, y: number) => void;
  onMoveFixture: (fixture: Fixture, x: number, y: number) => void;
}

type DragState =
  | {
      kind: 'pan';
      startClientX: number;
      startClientY: number;
      startScrollLeft: number;
      startScrollTop: number;
    }
  | {
      kind: 'move_room';
      room: Room;
      startMouse: Point2D;
      origX: number;
      origY: number;
      origPoints: Point2D[] | null;
      currDx: number;
      currDy: number;
    }
  | {
      kind: 'resize_room';
      room: Room;
      startMouse: Point2D;
      origW: number;
      origH: number;
      currW: number;
      currH: number;
    }
  | {
      kind: 'drag_vertex';
      room: Room;
      vertexIdx: number;
      points: Point2D[];
    }
  | {
      kind: 'move_fixture';
      fixture: Fixture;
      x: number;
      y: number;
    }
  | {
      kind: 'move_system_pin';
      pin: SystemPin;
      x: number;
      y: number;
    }
  | {
      kind: 'draw_rect';
      start: Point2D;
      curr: Point2D;
    }
  | null;

const SHORT_HEX_RE = /^#([0-9a-fA-F]{3})$/;
const FULL_HEX_RE = /^#([0-9a-fA-F]{6})$/;

function parseHexRgb(hex: string): [number, number, number] | null {
  const trimmed = hex.trim();
  const shortMatch = SHORT_HEX_RE.exec(trimmed);
  if (shortMatch) {
    const [r, g, b] = shortMatch[1].split('');
    return [
      Number.parseInt(r + r, 16),
      Number.parseInt(g + g, 16),
      Number.parseInt(b + b, 16),
    ];
  }
  const fullMatch = FULL_HEX_RE.exec(trimmed);
  if (fullMatch) {
    const val = fullMatch[1];
    return [
      Number.parseInt(val.slice(0, 2), 16),
      Number.parseInt(val.slice(2, 4), 16),
      Number.parseInt(val.slice(4, 6), 16),
    ];
  }
  return null;
}

function linearizeChannel(channel8Bit: number): number {
  const srgb = channel8Bit / 255;
  return srgb <= 0.03928
    ? srgb / 12.92
    : Math.pow((srgb + 0.055) / 1.055, 2.4);
}

/**
 * Choose dark (#0f172a) or light (#ffffff) foreground text using WCAG relative luminance.
 */
function getBadgeTextColor(bgHex: string): '#0f172a' | '#ffffff' {
  const rgb = parseHexRgb(bgHex);
  if (!rgb) return '#ffffff';
  const [r, g, b] = rgb;
  const lum =
    0.2126 * linearizeChannel(r) +
    0.7152 * linearizeChannel(g) +
    0.0722 * linearizeChannel(b);
  // Crossover between WCAG contrast vs #0f172a (L ≈ 0.0088) and #ffffff (L = 1.0)
  return lum > 0.198 ? '#0f172a' : '#ffffff';
}

function clientToSvgPoint(
  svg: SVGSVGElement | null,
  clientX: number,
  clientY: number,
  canvasWidth: number,
  canvasHeight: number,
  snap = true
): Point2D {
  if (!svg) return { x: 0, y: 0 };
  const rect = svg.getBoundingClientRect();
  if (rect.width === 0 || rect.height === 0) return { x: 0, y: 0 };
  const rawX = ((clientX - rect.left) / rect.width) * canvasWidth;
  const rawY = ((clientY - rect.top) / rect.height) * canvasHeight;
  const clampedX = Math.max(0, Math.min(canvasWidth, rawX));
  const clampedY = Math.max(0, Math.min(canvasHeight, rawY));
  return snap
    ? { x: snapToGrid(clampedX), y: snapToGrid(clampedY) }
    : { x: Math.round(clampedX), y: Math.round(clampedY) };
}

function isPrimaryPointerDown(e: ReactPointerEvent): boolean {
  if (!e.isPrimary) return false;
  if (e.pointerType === 'mouse' && e.button !== 0) return false;
  return true;
}

export function FloorCanvas({
  floor,
  toolMode,
  readOnly,
  showGrid,
  colorByCircuit,
  unassignedOnly,
  generatorOnly,
  zoom,
  fitToContainer = false,
  fitNonce = 0,
  onZoomChange,
  banner,
  containerClassName,
  selectedRoomId,
  selectedFixtureId,
  systemPins,
  showElectricalLayer = true,
  selectedSystemPinId,
  highlightedBreakerId,
  highlightedBreakerIds,
  highlightedRoomIds,
  onSelectRoom,
  onEditRoom,
  onSelectFixture,
  onEditFixture,
  onSelectSystemPin,
  onEditSystemPin,
  onPlaceSystemPin,
  onMoveSystemPin,
  onCreateRectRoom,
  onCreatePolygonRoom,
  onMoveResizeRoom,
  onPlacePin,
  onMoveFixture,
}: FloorCanvasProps) {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [drag, setDrag] = useState<DragState>(null);
  const dragRef = useRef<DragState>(null);
  const activePointerIdRef = useRef<number | null>(null);
  const [polyDraft, setPolyDraft] = useState<Point2D[]>([]);
  const [polyError, setPolyError] = useState<string | null>(null);
  const [cursorPt, setCursorPt] = useState<Point2D | null>(null);
  const [spaceHeld, setSpaceHeld] = useState(false);

  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const pendingScrollAnchorRef = useRef<{
    scrollLeft: number;
    scrollTop: number;
  } | null>(null);
  const lastFitNonceRef = useRef(0);
  const isPointerOverCanvasRef = useRef(false);

  const callbacksRef = useRef({
    onCreateRectRoom,
    onMoveResizeRoom,
    onMoveFixture,
    onMoveSystemPin,
  });
  callbacksRef.current = {
    onCreateRectRoom,
    onMoveResizeRoom,
    onMoveFixture,
    onMoveSystemPin,
  };

  function startDrag(next: DragState, pointerId: number) {
    activePointerIdRef.current = pointerId;
    dragRef.current = next;
    setDrag(next);
  }

  const isPanActive = !fitToContainer && (toolMode === 'pan' || spaceHeld);

  useEffect(() => {
    setPolyDraft([]);
    setPolyError(null);
  }, [floor.id, toolMode, readOnly]);

  useEffect(() => {
    activePointerIdRef.current = null;
    dragRef.current = null;
    setDrag(null);
  }, [floor.id, readOnly]);

  // Escape cancels in-progress polygon drawing cleanly
  useEffect(() => {
    if (toolMode !== 'draw_polygon' || polyDraft.length === 0) return;
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault();
        setPolyDraft([]);
        setPolyError(null);
        setCursorPt(null);
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [toolMode, polyDraft.length]);

  // Space+drag temporary pan when not in responsive fitToContainer mode
  useEffect(() => {
    if (fitToContainer) {
      setSpaceHeld(false);
      return;
    }

    function isTextInputTarget(target: EventTarget | null): boolean {
      if (!(target instanceof HTMLElement)) return false;
      const tag = target.tagName;
      return (
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        tag === 'SELECT' ||
        target.isContentEditable
      );
    }

    function handleKeyDown(e: KeyboardEvent) {
      if (e.code !== 'Space') return;
      if (isTextInputTarget(e.target)) return;
      if (
        (e.target instanceof HTMLButtonElement || e.target instanceof HTMLAnchorElement) &&
        !isPointerOverCanvasRef.current
      ) {
        return;
      }
      e.preventDefault();
      if (!e.repeat) setSpaceHeld(true);
    }

    function handleKeyUp(e: KeyboardEvent) {
      if (e.code !== 'Space') return;
      if (
        isPointerOverCanvasRef.current &&
        (e.target instanceof HTMLButtonElement || e.target instanceof HTMLAnchorElement)
      ) {
        e.preventDefault();
      }
      setSpaceHeld(false);
    }

    function handleBlur() {
      setSpaceHeld(false);
    }

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    window.addEventListener('blur', handleBlur);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('blur', handleBlur);
    };
  }, [fitToContainer]);

  // Ctrl/Cmd + wheel smooth zoom anchored under the cursor without hijacking regular scroll
  useEffect(() => {
    const vp = viewportRef.current;
    if (!vp || fitToContainer || !onZoomChange) return;

    function handleWheel(e: WheelEvent) {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();

      const prevZoom = zoomRef.current;
      const rawFactor = Math.exp(-e.deltaY * 0.0025);
      const clampedFactor = Math.min(1.25, Math.max(0.8, rawFactor));
      const nextZoom = Math.min(
        MAX_CANVAS_ZOOM,
        Math.max(MIN_CANVAS_ZOOM, Number((prevZoom * clampedFactor).toFixed(3)))
      );
      if (nextZoom === prevZoom) return;

      const rect = vp!.getBoundingClientRect();
      const offsetX = e.clientX - rect.left;
      const offsetY = e.clientY - rect.top;
      const ratio = nextZoom / prevZoom;
      const pad = 12; // matches p-3 wrapper padding
      pendingScrollAnchorRef.current = {
        scrollLeft: (vp!.scrollLeft + offsetX - pad) * ratio + pad - offsetX,
        scrollTop: (vp!.scrollTop + offsetY - pad) * ratio + pad - offsetY,
      };
      onZoomChange!(nextZoom);
    }

    vp.addEventListener('wheel', handleWheel, { passive: false });
    return () => vp.removeEventListener('wheel', handleWheel);
  }, [fitToContainer, onZoomChange]);

  useLayoutEffect(() => {
    const anchor = pendingScrollAnchorRef.current;
    const vp = viewportRef.current;
    if (anchor && vp) {
      pendingScrollAnchorRef.current = null;
      vp.scrollLeft = Math.max(0, anchor.scrollLeft);
      vp.scrollTop = Math.max(0, anchor.scrollTop);
    }
  }, [zoom]);

  // Fit-to-viewport calculation triggered explicitly by parent fitNonce
  useEffect(() => {
    if (
      fitToContainer ||
      !onZoomChange ||
      !fitNonce ||
      fitNonce === lastFitNonceRef.current
    ) {
      return;
    }
    lastFitNonceRef.current = fitNonce;
    const vp = viewportRef.current;
    if (!vp) return;

    const availW = Math.max(160, vp.clientWidth - 28);
    // Use the 75vh max-height budget rather than vp.clientHeight, which shrinks when zoomed out.
    const maxViewportH = Math.round(window.innerHeight * 0.75);
    const availH = Math.max(160, Math.max(vp.clientHeight, maxViewportH) - 28);
    const fitZoom = Math.min(
      availW / floor.canvas_width,
      availH / floor.canvas_height
    );
    const clamped = Math.min(
      MAX_CANVAS_ZOOM,
      Math.max(MIN_CANVAS_ZOOM, Number(fitZoom.toFixed(3)))
    );
    onZoomChange(clamped);
    vp.scrollLeft = 0;
    vp.scrollTop = 0;
  }, [fitNonce, fitToContainer, floor.canvas_width, floor.canvas_height, onZoomChange]);

  const isDragging = drag !== null;

  useLayoutEffect(() => {
    if (!isDragging) return;

    function handleWindowPointerMove(e: PointerEvent) {
      if (activePointerIdRef.current !== null && e.pointerId !== activePointerIdRef.current) {
        return;
      }
      const active = dragRef.current;
      if (!active) return;

      if (active.kind === 'pan') {
        const vp = viewportRef.current;
        if (vp) {
          vp.scrollLeft = active.startScrollLeft - (e.clientX - active.startClientX);
          vp.scrollTop = active.startScrollTop - (e.clientY - active.startClientY);
        }
        return;
      }

      const svg = svgRef.current;
      if (!svg) return;

      const pt = clientToSvgPoint(
        svg,
        e.clientX,
        e.clientY,
        floor.canvas_width,
        floor.canvas_height,
        true
      );

      let next: DragState = null;
      if (active.kind === 'draw_rect') {
        next = { ...active, curr: pt };
      } else if (active.kind === 'move_room') {
        const dx = pt.x - active.startMouse.x;
        const dy = pt.y - active.startMouse.y;
        next = { ...active, currDx: dx, currDy: dy };
      } else if (active.kind === 'resize_room') {
        const dw = pt.x - active.startMouse.x;
        const dh = pt.y - active.startMouse.y;
        next = {
          ...active,
          currW: Math.max(40, snapToGrid(active.origW + dw)),
          currH: Math.max(40, snapToGrid(active.origH + dh)),
        };
      } else if (active.kind === 'drag_vertex') {
        const nextPts = active.points.map((p, idx) =>
          idx === active.vertexIdx ? pt : p
        );
        next = { ...active, points: nextPts };
      } else if (active.kind === 'move_fixture') {
        const freePt = clientToSvgPoint(
          svg,
          e.clientX,
          e.clientY,
          floor.canvas_width,
          floor.canvas_height,
          false
        );
        next = { ...active, x: freePt.x, y: freePt.y };
      } else if (active.kind === 'move_system_pin') {
        const freePt = clientToSvgPoint(
          svg,
          e.clientX,
          e.clientY,
          floor.canvas_width,
          floor.canvas_height,
          false
        );
        next = { ...active, x: freePt.x, y: freePt.y };
      }

      if (next) {
        dragRef.current = next;
        setDrag(next);
      }
    }

    function handleWindowPointerUp(e: PointerEvent) {
      if (activePointerIdRef.current !== null && e.pointerId !== activePointerIdRef.current) {
        return;
      }
      activePointerIdRef.current = null;
      const active = dragRef.current;
      if (!active) return;
      dragRef.current = null;
      setDrag(null);

      const cbs = callbacksRef.current;
      if (active.kind === 'draw_rect') {
        const x = Math.min(active.start.x, active.curr.x);
        const y = Math.min(active.start.y, active.curr.y);
        const width = Math.abs(active.curr.x - active.start.x);
        const height = Math.abs(active.curr.y - active.start.y);
        if (width >= 40 && height >= 40) {
          cbs.onCreateRectRoom({ x, y, width, height });
        }
      } else if (active.kind === 'move_room') {
        if (active.currDx !== 0 || active.currDy !== 0) {
          const nextPoints = active.origPoints
            ? active.origPoints.map((p) => ({
                x: p.x + active.currDx,
                y: p.y + active.currDy,
              }))
            : null;
          cbs.onMoveResizeRoom(
            active.room,
            {
              x: active.origX + active.currDx,
              y: active.origY + active.currDy,
              width: active.room.width,
              height: active.room.height,
              points: nextPoints,
            },
            true
          );
        }
      } else if (active.kind === 'resize_room') {
        if (active.currW !== active.room.width || active.currH !== active.room.height) {
          cbs.onMoveResizeRoom(
            active.room,
            {
              x: active.room.x,
              y: active.room.y,
              width: active.currW,
              height: active.currH,
              points: null,
            },
            false
          );
        }
      } else if (active.kind === 'drag_vertex') {
        const origPoints = active.room.points ?? [];
        const cleanPoints = dedupePolygonPoints(active.points);
        const pointsChanged =
          cleanPoints.length !== origPoints.length ||
          cleanPoints.some(
            (p, idx) => p.x !== origPoints[idx].x || p.y !== origPoints[idx].y
          );
        if (pointsChanged && isValidPolygon(cleanPoints)) {
          const bounds = polygonBounds(cleanPoints);
          cbs.onMoveResizeRoom(
            active.room,
            {
              ...bounds,
              points: cleanPoints,
            },
            false
          );
        }
      } else if (active.kind === 'move_fixture') {
        if (active.x !== active.fixture.x || active.y !== active.fixture.y) {
          cbs.onMoveFixture(active.fixture, active.x, active.y);
        }
      } else if (active.kind === 'move_system_pin') {
        if (
          cbs.onMoveSystemPin &&
          (active.x !== active.pin.x || active.y !== active.pin.y)
        ) {
          cbs.onMoveSystemPin(active.pin, active.x, active.y);
        }
      }
    }

    function handleWindowPointerCancel(e: PointerEvent) {
      if (activePointerIdRef.current !== null && e.pointerId !== activePointerIdRef.current) {
        return;
      }
      activePointerIdRef.current = null;
      dragRef.current = null;
      setDrag(null);
    }

    function handleWindowBlur() {
      activePointerIdRef.current = null;
      dragRef.current = null;
      setDrag(null);
    }

    window.addEventListener('pointermove', handleWindowPointerMove);
    window.addEventListener('pointerup', handleWindowPointerUp);
    window.addEventListener('pointercancel', handleWindowPointerCancel);
    window.addEventListener('blur', handleWindowBlur);
    return () => {
      window.removeEventListener('pointermove', handleWindowPointerMove);
      window.removeEventListener('pointerup', handleWindowPointerUp);
      window.removeEventListener('pointercancel', handleWindowPointerCancel);
      window.removeEventListener('blur', handleWindowBlur);
    };
  }, [isDragging, floor.canvas_width, floor.canvas_height]);

  function getSvgPoint(e: ReactPointerEvent<SVGSVGElement | SVGElement>, snap = true): Point2D {
    return clientToSvgPoint(
      svgRef.current,
      e.clientX,
      e.clientY,
      floor.canvas_width,
      floor.canvas_height,
      snap
    );
  }

  function finishPolygon(draft: Point2D[]) {
    const clean = dedupePolygonPoints(draft);
    if (!isValidPolygon(clean)) {
      setPolyError(
        hasPolygonSelfIntersection(clean)
          ? 'Polygon edges cannot intersect.'
          : 'Need at least 3 non-collinear points to form a room.'
      );
      return;
    }
    setPolyError(null);
    onCreatePolygonRoom(clean);
    setPolyDraft([]);
    setCursorPt(null);
  }

  function startPanDrag(e: ReactPointerEvent<HTMLElement | SVGElement>) {
    const vp = viewportRef.current;
    e.preventDefault();
    startDrag(
      {
        kind: 'pan',
        startClientX: e.clientX,
        startClientY: e.clientY,
        startScrollLeft: vp?.scrollLeft ?? 0,
        startScrollTop: vp?.scrollTop ?? 0,
      },
      e.pointerId
    );
  }

  function handleCanvasPointerDown(e: ReactPointerEvent<SVGSVGElement>) {
    if (!isPrimaryPointerDown(e)) return;

    if (isPanActive) {
      e.stopPropagation();
      startPanDrag(e);
      return;
    }
    const pt = getSvgPoint(e, true);

    if (readOnly || toolMode === 'select') {
      onSelectRoom(null);
      onSelectFixture(null);
      onSelectSystemPin?.(null);
      return;
    }

    if (toolMode === 'place_pin') {
      onPlacePin(pt.x, pt.y);
      return;
    }

    if (toolMode === 'place_system_pin') {
      onPlaceSystemPin?.(pt.x, pt.y);
      return;
    }

    if (toolMode === 'draw_room') {
      startDrag({ kind: 'draw_rect', start: pt, curr: pt }, e.pointerId);
      return;
    }

    if (toolMode === 'draw_polygon') {
      if (e.pointerType === 'mouse' && e.detail >= 2) return;
      if (polyDraft.length >= 3) {
        const first = polyDraft[0];
        const dist = Math.hypot(pt.x - first.x, pt.y - first.y);
        const closeRadius = e.pointerType === 'touch' ? 24 : 18;
        if (dist <= closeRadius) {
          finishPolygon(polyDraft);
          return;
        }
      }
      setPolyError(null);
      setPolyDraft((prev) => {
        const last = prev[prev.length - 1];
        if (last && last.x === pt.x && last.y === pt.y) {
          return prev;
        }
        return [...prev, pt];
      });
    }
  }

  function handleCanvasPointerMove(e: ReactPointerEvent<SVGSVGElement>) {
    if (dragRef.current || readOnly || toolMode !== 'draw_polygon' || isPanActive) {
      return;
    }
    setCursorPt(getSvgPoint(e, true));
  }

  function handleCanvasDoubleClick() {
    if (readOnly || toolMode !== 'draw_polygon' || polyDraft.length === 0 || isPanActive) {
      return;
    }
    finishPolygon(polyDraft);
  }

  const selectedFixture =
    floor.fixtures.find((f) => f.id === selectedFixtureId) ?? null;
  const upstreamGfci =
    selectedFixture?.protected_by_fixture_id
      ? floor.fixtures.find(
          (f) => f.id === selectedFixture.protected_by_fixture_id
        ) ?? null
      : null;

  const draftClean = useMemo(() => dedupePolygonPoints(polyDraft), [polyDraft]);
  const draftSelfIntersects = useMemo(
    () => draftClean.length >= 3 && hasPolygonSelfIntersection(draftClean),
    [draftClean]
  );
  const canFinishPoly = useMemo(
    () => draftClean.length >= 3 && isValidPolygon(draftClean),
    [draftClean]
  );

  const roomEntries = useMemo(() => {
    return floor.rooms.map((room) => {
      const movingThis = drag?.kind === 'move_room' && drag.room.id === room.id;
      const resizingThis = drag?.kind === 'resize_room' && drag.room.id === room.id;
      const draggingVertexThis =
        drag?.kind === 'drag_vertex' && drag.room.id === room.id;

      const dx = movingThis ? drag.currDx : 0;
      const dy = movingThis ? drag.currDy : 0;
      const drawX = room.x + dx;
      const drawY = room.y + dy;
      const drawW = resizingThis ? drag.currW : room.width;
      const drawH = resizingThis ? drag.currH : room.height;

      const activePoints = draggingVertexThis
        ? drag.points
        : room.points
          ? room.points.map((p) => ({ x: p.x + dx, y: p.y + dy }))
          : null;

      const centerX = activePoints
        ? activePoints.reduce((s, p) => s + p.x, 0) / activePoints.length
        : drawX + drawW / 2;
      const centerY = activePoints
        ? activePoints.reduce((s, p) => s + p.y, 0) / activePoints.length
        : drawY + drawH / 2;

      const labelBox = computeClampedRoomLabelPos(
        room.name,
        centerX,
        centerY,
        floor.canvas_width,
        floor.canvas_height
      );

      return {
        room,
        drawX,
        drawY,
        drawW,
        drawH,
        activePoints,
        labelBox,
      };
    });
  }, [floor.rooms, floor.canvas_width, floor.canvas_height, drag]);

  const draggingFixtureId = drag?.kind === 'move_fixture' ? drag.fixture.id : null;
  const draggingFixtureX = drag?.kind === 'move_fixture' ? drag.x : undefined;
  const draggingFixtureY = drag?.kind === 'move_fixture' ? drag.y : undefined;

  const fixturePlacements = useMemo(
    () =>
      computeFixtureLabelPlacements(
        floor.fixtures,
        roomEntries.map((r) => r.labelBox),
        floor.canvas_width,
        floor.canvas_height,
        draggingFixtureId,
        draggingFixtureX,
        draggingFixtureY
      ),
    [
      floor.fixtures,
      roomEntries,
      floor.canvas_width,
      floor.canvas_height,
      draggingFixtureId,
      draggingFixtureX,
      draggingFixtureY,
    ]
  );

  const svgCursorClass =
    drag?.kind === 'pan'
      ? 'cursor-grabbing'
      : isPanActive
        ? 'cursor-grab'
        : readOnly
          ? 'cursor-default'
          : toolMode === 'place_pin' ||
              toolMode === 'place_system_pin' ||
              toolMode === 'draw_room' ||
              toolMode === 'draw_polygon'
            ? 'cursor-crosshair'
            : 'cursor-default';

  return (
    <div
      ref={viewportRef}
      onPointerEnter={() => {
        isPointerOverCanvasRef.current = true;
      }}
      onPointerLeave={() => {
        isPointerOverCanvasRef.current = false;
      }}
      onPointerDown={(e) => {
        if (!isPanActive || !isPrimaryPointerDown(e)) return;
        if (
          e.target instanceof Element &&
          e.target.closest('button, a, input, select, textarea')
        ) {
          return;
        }
        startPanDrag(e);
      }}
      className={`relative w-full max-w-full min-w-0 rounded-2xl border bg-slate-100 shadow-inner dark:bg-slate-900 ${
        fitToContainer ? 'overflow-hidden' : 'overflow-auto max-h-[75vh]'
      } ${containerClassName ?? 'border-slate-300 dark:border-slate-800'}`}
    >
      {banner}
      {toolMode === 'draw_polygon' && polyDraft.length > 0 && (
        <div className="sticky top-2 left-2 z-20 mx-2 mt-2 inline-flex flex-wrap items-center gap-2 rounded-lg border border-amber-500/40 bg-white/95 px-3 py-1.5 text-xs text-amber-800 shadow-lg dark:bg-slate-950/90 dark:text-amber-300">
          <span>
            Polygon: {polyDraft.length} {polyDraft.length === 1 ? 'point' : 'points'}.
            {polyDraft.length < 3
              ? ` Add ${3 - polyDraft.length} more.`
              : canFinishPoly
                ? ' Click start point, double-click, or press Finish.'
                : ''}
          </span>
          {polyDraft.length >= 3 && !canFinishPoly && !polyError && (
            <span className="font-medium text-red-600 dark:text-red-400">
              {draftSelfIntersects
                ? 'Edges cannot cross each other.'
                : 'Enclose a larger non-collinear area.'}
            </span>
          )}
          {polyError && (
            <span className="font-medium text-red-600 dark:text-red-400">{polyError}</span>
          )}
          <button
            type="button"
            onClick={() => {
              setPolyError(null);
              setPolyDraft((prev) => prev.slice(0, -1));
            }}
            className="rounded-sm bg-slate-200 px-2 py-0.5 text-[11px] text-slate-800 hover:bg-slate-300 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
          >
            Undo Point
          </button>
          <button
            type="button"
            disabled={!canFinishPoly}
            onClick={() => finishPolygon(polyDraft)}
            className="rounded-sm bg-amber-500 px-2 py-0.5 text-[11px] font-semibold text-slate-950 hover:bg-amber-400 disabled:cursor-not-allowed disabled:opacity-40"
          >
            Finish
          </button>
          <button
            type="button"
            onClick={() => {
              setPolyDraft([]);
              setPolyError(null);
              setCursorPt(null);
            }}
            title="Cancel polygon drawing (Esc)"
            className="rounded-sm bg-slate-200 px-2 py-0.5 text-[11px] text-slate-700 hover:bg-slate-300 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700"
          >
            Cancel (Esc)
          </button>
        </div>
      )}

      <div
        className={fitToContainer ? 'p-2.5 w-full' : 'p-3'}
        style={
          fitToContainer
            ? undefined
            : {
                width: 'max-content',
                minWidth: '100%',
              }
        }
      >
        <svg
          ref={svgRef}
          viewBox={`0 0 ${floor.canvas_width} ${floor.canvas_height}`}
          style={
            fitToContainer
              ? { backgroundColor: 'var(--hbp-canvas-bg)' }
              : {
                  width: `${Math.round(floor.canvas_width * zoom)}px`,
                  backgroundColor: 'var(--hbp-canvas-bg)',
                }
          }
          className={`block ${
            fitToContainer ? 'w-full' : 'mx-auto'
          } h-auto rounded-xl border border-slate-300 select-none dark:border-slate-700 ${
            !readOnly || isPanActive ? 'touch-none' : ''
          } ${svgCursorClass}`}
          onPointerDown={handleCanvasPointerDown}
          onPointerMove={handleCanvasPointerMove}
          onDoubleClick={handleCanvasDoubleClick}
        >
          <defs>
            <pattern
              id="hbp-grid"
              width={20}
              height={20}
              patternUnits="userSpaceOnUse"
            >
              <path
                d="M 20 0 L 0 0 0 20"
                fill="none"
                stroke="var(--hbp-canvas-grid)"
                strokeWidth="1"
              />
            </pattern>
            <marker
              id="gfci-arrow"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--hbp-canvas-gfci)" />
            </marker>
          </defs>

          {showGrid && (
            <rect
              x={0}
              y={0}
              width={floor.canvas_width}
              height={floor.canvas_height}
              fill="url(#hbp-grid)"
            />
          )}

          {/* Optional Floor Plan Background Underlay */}
          {floor.background_image && (
            <image
              href={`/api/uploads/${encodeURIComponent(floor.background_image)}`}
              x={0}
              y={0}
              width={floor.canvas_width}
              height={floor.canvas_height}
              preserveAspectRatio="xMidYMid meet"
              opacity={floor.background_opacity}
              style={{ pointerEvents: 'none' }}
            />
          )}

          {/* Rooms */}
          {roomEntries.map(({ room, drawX, drawY, drawW, drawH, activePoints, labelBox }) => {
            const isSelected =
              room.id === selectedRoomId ||
              (highlightedRoomIds?.has(room.id) ?? false);

            return (
              <g key={room.id}>
                {activePoints ? (
                  <polygon
                    points={activePoints.map((p) => `${p.x},${p.y}`).join(' ')}
                    fill={safeHexColor(room.color, '#334155')}
                    style={{ fillOpacity: 'var(--hbp-canvas-room-opacity)' }}
                    stroke={isSelected ? 'var(--hbp-canvas-selection)' : 'var(--hbp-canvas-room-stroke)'}
                    strokeWidth={isSelected ? 3 : 2}
                    className={
                      isPanActive
                        ? 'cursor-grab'
                        : readOnly
                          ? 'cursor-pointer'
                          : 'cursor-move'
                    }
                    onPointerDown={(e) => {
                      if (!isPrimaryPointerDown(e) || toolMode !== 'select' || isPanActive) {
                        return;
                      }
                      e.stopPropagation();
                      onSelectFixture(null);
                      onSelectRoom(room);
                      if (!readOnly) {
                        startDrag({
                          kind: 'move_room',
                          room,
                          startMouse: getSvgPoint(e, true),
                          origX: room.x,
                          origY: room.y,
                          origPoints: room.points,
                          currDx: 0,
                          currDy: 0,
                        }, e.pointerId);
                      }
                    }}
                    onDoubleClick={(e) => {
                      if (readOnly || toolMode !== 'select' || isPanActive) return;
                      e.stopPropagation();
                      onEditRoom(room);
                    }}
                  />
                ) : (
                  <rect
                    x={drawX}
                    y={drawY}
                    width={drawW}
                    height={drawH}
                    rx={4}
                    fill={safeHexColor(room.color, '#334155')}
                    style={{ fillOpacity: 'var(--hbp-canvas-room-opacity)' }}
                    stroke={isSelected ? 'var(--hbp-canvas-selection)' : 'var(--hbp-canvas-room-stroke)'}
                    strokeWidth={isSelected ? 3 : 2}
                    className={
                      isPanActive
                        ? 'cursor-grab'
                        : readOnly
                          ? 'cursor-pointer'
                          : 'cursor-move'
                    }
                    onPointerDown={(e) => {
                      if (!isPrimaryPointerDown(e) || toolMode !== 'select' || isPanActive) {
                        return;
                      }
                      e.stopPropagation();
                      onSelectFixture(null);
                      onSelectRoom(room);
                      if (!readOnly) {
                        startDrag({
                          kind: 'move_room',
                          room,
                          startMouse: getSvgPoint(e, true),
                          origX: room.x,
                          origY: room.y,
                          origPoints: null,
                          currDx: 0,
                          currDy: 0,
                        }, e.pointerId);
                      }
                    }}
                    onDoubleClick={(e) => {
                      if (readOnly || toolMode !== 'select' || isPanActive) return;
                      e.stopPropagation();
                      onEditRoom(room);
                    }}
                  />
                )}

                <text
                  x={labelBox.x}
                  y={labelBox.y}
                  textAnchor="middle"
                  dominantBaseline="middle"
                  fill="var(--hbp-canvas-room-text)"
                  fontSize="14"
                  fontWeight="600"
                  style={{
                    pointerEvents: 'none',
                    paintOrder: 'stroke',
                    stroke: 'var(--hbp-canvas-room-halo)',
                    strokeWidth: 3,
                    strokeLinejoin: 'round',
                  }}
                >
                  {room.name}
                </text>

                {/* Resize handle for selected rectangle room */}
                {isSelected && !readOnly && !activePoints && toolMode === 'select' && !isPanActive && (
                  <g
                    className="cursor-nwse-resize"
                    onPointerDown={(e) => {
                      if (!isPrimaryPointerDown(e)) return;
                      e.stopPropagation();
                      startDrag({
                        kind: 'resize_room',
                        room,
                        startMouse: getSvgPoint(e, true),
                        origW: room.width,
                        origH: room.height,
                        currW: room.width,
                        currH: room.height,
                      }, e.pointerId);
                    }}
                  >
                    <circle
                      cx={drawX + drawW}
                      cy={drawY + drawH}
                      r={14}
                      fill="transparent"
                    />
                    <rect
                      x={drawX + drawW - 7}
                      y={drawY + drawH - 7}
                      width={14}
                      height={14}
                      rx={2}
                      fill="var(--hbp-canvas-selection)"
                      stroke="var(--hbp-canvas-handle-stroke)"
                      strokeWidth={2}
                    />
                  </g>
                )}

                {/* Vertex handles for selected polygon room */}
                {isSelected &&
                  !readOnly &&
                  activePoints &&
                  toolMode === 'select' &&
                  !isPanActive &&
                  activePoints.map((pt, idx) => (
                    <g
                      key={idx}
                      className="cursor-grab"
                      onPointerDown={(e) => {
                        if (!isPrimaryPointerDown(e)) return;
                        e.stopPropagation();
                        startDrag({
                          kind: 'drag_vertex',
                          room,
                          vertexIdx: idx,
                          points: activePoints,
                        }, e.pointerId);
                      }}
                    >
                      <circle cx={pt.x} cy={pt.y} r={14} fill="transparent" />
                      <circle
                        cx={pt.x}
                        cy={pt.y}
                        r={6}
                        fill="var(--hbp-canvas-selection)"
                        stroke="var(--hbp-canvas-handle-stroke)"
                        strokeWidth={2}
                      />
                    </g>
                  ))}
              </g>
            );
          })}

          {/* Draft rectangle room */}
          {drag?.kind === 'draw_rect' && (
            <rect
              x={Math.min(drag.start.x, drag.curr.x)}
              y={Math.min(drag.start.y, drag.curr.y)}
              width={Math.abs(drag.curr.x - drag.start.x)}
              height={Math.abs(drag.curr.y - drag.start.y)}
              fill="#f59e0b"
              fillOpacity={0.2}
              stroke="var(--hbp-canvas-selection)"
              strokeDasharray="6 4"
              strokeWidth={2}
            />
          )}

          {/* Draft polygon room */}
          {toolMode === 'draw_polygon' && polyDraft.length > 0 && (
            <g style={{ pointerEvents: 'none' }}>
              <polyline
                points={[
                  ...polyDraft,
                  ...(cursorPt ? [cursorPt] : []),
                ]
                  .map((p) => `${p.x},${p.y}`)
                  .join(' ')}
                fill="none"
                stroke="var(--hbp-canvas-selection)"
                strokeWidth={2.5}
                strokeDasharray="6 4"
              />
              {polyDraft.map((p, i) => (
                <circle
                  key={i}
                  cx={p.x}
                  cy={p.y}
                  r={i === 0 ? 7 : 4}
                  fill={i === 0 ? 'var(--hbp-canvas-poly-start)' : 'var(--hbp-canvas-selection)'}
                  stroke="var(--hbp-canvas-handle-stroke)"
                  strokeWidth={1.5}
                />
              ))}
            </g>
          )}

          {/* Upstream GFCI Protection dashed chain line */}
          {showElectricalLayer && selectedFixture && upstreamGfci && (
            <line
              x1={selectedFixture.x}
              y1={selectedFixture.y}
              x2={upstreamGfci.x}
              y2={upstreamGfci.y}
              stroke="var(--hbp-canvas-gfci)"
              strokeWidth={2.5}
              strokeDasharray="6 4"
              markerEnd="url(#gfci-arrow)"
              style={{ pointerEvents: 'none' }}
            />
          )}

          {/* Fixture Pins */}
          {showElectricalLayer && floor.fixtures.map((fix) => {
            const draggingFix =
              drag?.kind === 'move_fixture' && drag.fixture.id === fix.id;
            const fx = draggingFix ? drag.x : fix.x;
            const fy = draggingFix ? drag.y : fix.y;

            const meta = FIXTURE_TYPE_META[fix.fixture_type] ?? FIXTURE_TYPE_META.other;
            const pinColor =
              colorByCircuit && fix.breaker_color
                ? safeHexColor(fix.breaker_color, meta.color)
                : meta.color;
            const isSelected = fix.id === selectedFixtureId;
            const isHighlighted =
              (highlightedBreakerId && fix.breaker_id === highlightedBreakerId) ||
              (fix.breaker_id ? (highlightedBreakerIds?.has(fix.breaker_id) ?? false) : false);

            const hiddenByUnassigned = unassignedOnly && fix.breaker_id !== null;
            const hiddenByGen =
              generatorOnly && !fix.breaker_is_generator_backed;
            const dimmed = hiddenByUnassigned || hiddenByGen;
            const badgeFill = safeHexColor(fix.breaker_color, '#1e293b');
            const badgeTextColor = getBadgeTextColor(badgeFill);

            const badgeText = fix.breaker_slots_summary
              ? `#${fix.breaker_slots_summary}`
              : null;
            const badgeWidth = badgeText
              ? Math.max(20, Math.ceil(badgeText.length * 5.2 + 8))
              : 0;
            const labelPlacement = fixturePlacements.get(fix.id) ?? {
              label: fix.name,
              dx: 0,
              dy: 25,
              pillWidth: Math.max(28, fix.name.length * 5.8 + 10),
            };

            return (
              <g
                key={fix.id}
                transform={`translate(${fx}, ${fy})`}
                opacity={dimmed ? 0.2 : 1}
                className={
                  isPanActive
                    ? 'cursor-grab'
                    : readOnly
                      ? 'cursor-pointer'
                      : 'cursor-grab'
                }
                onPointerDown={(e) => {
                  if (!isPrimaryPointerDown(e) || toolMode !== 'select' || isPanActive) {
                    return;
                  }
                  e.stopPropagation();
                  onSelectRoom(null);
                  onSelectFixture(fix);
                  if (!readOnly) {
                    startDrag({
                      kind: 'move_fixture',
                      fixture: fix,
                      x: fix.x,
                      y: fix.y,
                    }, e.pointerId);
                  }
                }}
                onDoubleClick={(e) => {
                  if (readOnly || toolMode !== 'select' || isPanActive) return;
                  e.stopPropagation();
                  onEditFixture(fix);
                }}
              >
                <title>
                  {fix.accessories.length > 0
                    ? `${fix.name} — ${formatAmps(fix.total_load_amps)}A (${fix.accessories
                        .map((a) => `${a.name} ×${a.quantity}`)
                        .join(', ')})`
                    : fix.total_load_amps > 0
                      ? `${fix.name} — ${formatAmps(fix.total_load_amps)}A`
                      : fix.name}
                </title>
                {(isSelected || isHighlighted) && (
                  <circle
                    r={21}
                    fill="none"
                    stroke="var(--hbp-canvas-selection)"
                    strokeWidth={3}
                  />
                )}
                <circle
                  r={14}
                  fill="var(--hbp-canvas-pin-fill)"
                  stroke={pinColor}
                  strokeWidth={3}
                />
                <text
                  y={1}
                  textAnchor="middle"
                  dominantBaseline="middle"
                  fill="var(--hbp-canvas-pin-text)"
                  fontSize="8.5"
                  fontWeight="700"
                >
                  {meta.short}
                </text>

                {/* Dynamically sized breaker slot badge */}
                {badgeText && (
                  <g transform="translate(8, -14)">
                    <rect
                      x={0}
                      y={-7}
                      width={badgeWidth}
                      height={14}
                      rx={4}
                      fill={badgeFill}
                      stroke="var(--hbp-canvas-badge-stroke)"
                      strokeWidth={1}
                    />
                    <text
                      x={badgeWidth / 2}
                      y={0.5}
                      textAnchor="middle"
                      dominantBaseline="middle"
                      fill={badgeTextColor}
                      fontSize="8"
                      fontWeight="700"
                    >
                      {badgeText}
                    </text>
                  </g>
                )}

                {/* Unassigned indicator dot */}
                {!fix.breaker_id && fix.fixture_type !== 'panel_location' && (
                  <circle
                    cx={11}
                    cy={-11}
                    r={4.5}
                    fill="#f59e0b"
                    stroke="var(--hbp-canvas-handle-stroke)"
                    strokeWidth={1.5}
                  />
                )}

                {/* Outlet accessory load badge */}
                {fix.total_load_amps > 0 && (() => {
                  const loadLabel = `${formatAmps(fix.total_load_amps)}A`;
                  const pillWidth = Math.max(26, Math.ceil(loadLabel.length * 5.2 + 8));
                  return (
                    <g transform="translate(-2, -13)">
                      <rect
                        x={-pillWidth}
                        y={-7}
                        width={pillWidth}
                        height={14}
                        rx={4}
                        fill="var(--hbp-canvas-load-fill)"
                        stroke="var(--hbp-canvas-load-stroke)"
                        strokeWidth={1}
                      />
                      <text
                        x={-pillWidth / 2}
                        y={1}
                        textAnchor="middle"
                        dominantBaseline="middle"
                        fill="var(--hbp-canvas-load-text)"
                        fontSize="7.5"
                        fontWeight="700"
                      >
                        {loadLabel}
                      </text>
                    </g>
                  );
                })()}

                {/* De-cluttered fixture label pill */}
                <g
                  transform={`translate(${labelPlacement.dx}, ${labelPlacement.dy})`}
                  style={{ pointerEvents: 'none' }}
                >
                  <rect
                    x={-labelPlacement.pillWidth / 2}
                    y={-7}
                    width={labelPlacement.pillWidth}
                    height={14}
                    rx={3.5}
                    fill="var(--hbp-canvas-label-fill)"
                    fillOpacity={0.85}
                    stroke="var(--hbp-canvas-label-stroke)"
                    strokeWidth={0.6}
                  />
                  <text
                    y={0.5}
                    textAnchor="middle"
                    dominantBaseline="middle"
                    fill="var(--hbp-canvas-label-text)"
                    fontSize="10"
                    fontWeight="500"
                  >
                    {labelPlacement.label}
                  </text>
                </g>
              </g>
            );
          })}

          {/* Multi-layer System Pins (Plumbing, HVAC & Gas, Network, Safety) */}
          {systemPins?.map((pin) => {
            const draggingPin =
              drag?.kind === 'move_system_pin' && drag.pin.id === pin.id;
            const px = draggingPin ? drag.x : pin.x;
            const py = draggingPin ? drag.y : pin.y;
            const layerMeta = SYSTEM_LAYER_META[pin.system_layer];
            const typeMeta = PIN_TYPE_META[pin.pin_type] ?? PIN_TYPE_META.other;
            const isSelected = pin.id === selectedSystemPinId;
            const pillWidth = Math.max(32, pin.name.length * 5.8 + 12);

            return (
              <g
                key={pin.id}
                transform={`translate(${px}, ${py})`}
                className={isPanActive || readOnly ? 'cursor-pointer' : 'cursor-grab'}
                onPointerDown={(e) => {
                  if (!isPrimaryPointerDown(e) || toolMode !== 'select' || isPanActive) {
                    return;
                  }
                  e.stopPropagation();
                  onSelectRoom(null);
                  onSelectFixture(null);
                  onSelectSystemPin?.(pin);
                  if (!readOnly && onMoveSystemPin) {
                    startDrag(
                      { kind: 'move_system_pin', pin, x: pin.x, y: pin.y },
                      e.pointerId
                    );
                  }
                }}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  if (!readOnly && toolMode === 'select') {
                    onEditSystemPin?.(pin);
                  }
                }}
              >
                {(isSelected || pin.is_emergency_shutoff) && (
                  <rect
                    x={-16}
                    y={-16}
                    width={32}
                    height={32}
                    rx={6}
                    fill="none"
                    stroke={pin.is_emergency_shutoff ? '#dc2626' : '#f59e0b'}
                    strokeWidth={isSelected ? 3 : 2}
                    strokeDasharray={pin.is_emergency_shutoff && !isSelected ? '4 2' : undefined}
                    transform="rotate(45)"
                  />
                )}
                <rect
                  x={-11}
                  y={-11}
                  width={22}
                  height={22}
                  rx={4}
                  fill={layerMeta.color}
                  stroke="#ffffff"
                  strokeWidth={1.8}
                  transform="rotate(45)"
                />
                <text
                  y={0.5}
                  textAnchor="middle"
                  dominantBaseline="middle"
                  fill="#ffffff"
                  fontSize="8.5"
                  fontWeight="700"
                  style={{ pointerEvents: 'none' }}
                >
                  {typeMeta.short}
                </text>
                <g transform="translate(0, 26)" style={{ pointerEvents: 'none' }}>
                  <rect
                    x={-pillWidth / 2}
                    y={-7}
                    width={pillWidth}
                    height={14}
                    rx={3.5}
                    fill="var(--hbp-canvas-label-fill)"
                    fillOpacity={0.9}
                    stroke={pin.is_emergency_shutoff ? '#dc2626' : layerMeta.color}
                    strokeWidth={0.8}
                  />
                  <text
                    y={0.5}
                    textAnchor="middle"
                    dominantBaseline="middle"
                    fill="var(--hbp-canvas-label-text)"
                    fontSize="10"
                    fontWeight="600"
                  >
                    {pin.name}
                  </text>
                </g>
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
}
