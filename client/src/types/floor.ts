export interface Point2D {
  x: number;
  y: number;
}

export type FixtureType =
  | 'outlet'
  | 'gfci_outlet'
  | 'dead_front_gfci'
  | 'outlet_240v'
  | 'light'
  | 'switch'
  | 'ceiling_fan'
  | 'appliance'
  | 'hvac'
  | 'smoke_co'
  | 'exterior'
  | 'ev_charger'
  | 'network'
  | 'panel_location'
  | 'junction_box'
  | 'other';

export interface FloorSummary {
  id: string;
  name: string;
  level_order: number;
  canvas_width: number;
  canvas_height: number;
  background_image: string | null;
  background_opacity: number;
  room_count: number;
  fixture_count: number;
  unassigned_fixture_count: number;
  created_at: string;
  updated_at: string;
}

export interface Room {
  id: string;
  floor_id: string;
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  points: Point2D[] | null;
  color: string;
  notes: string;
  created_at: string;
  updated_at: string;
}

export type OutletAccessoryCategory =
  | 'kitchen'
  | 'living'
  | 'office'
  | 'bedroom_bath'
  | 'climate'
  | 'laundry'
  | 'garage'
  | 'major_240v'
  | 'other';

export type DutyCycle = 'continuous' | 'intermittent' | 'temporary';

export const DUTY_CYCLE_LABELS: Record<DutyCycle, string> = {
  continuous: 'Continuous (3h+)',
  intermittent: 'Intermittent',
  temporary: 'Temporary / Burst',
};

export const DUTY_CYCLE_SHORT_LABELS: Record<DutyCycle, string> = {
  continuous: 'Cont',
  intermittent: 'Int',
  temporary: 'Temp',
};

export const DUTY_CYCLE_DESCRIPTIONS: Record<DutyCycle, string> = {
  continuous: 'Runs at max load for 3+ hours (subject to NEC 125% / 80% rule)',
  intermittent: 'Cycles on/off or runs at varying load',
  temporary: 'Brief, occasional burst (counted by single largest item in operating load)',
};

export interface OutletAccessory {
  id: string;
  fixture_id: string;
  catalog_key: string | null;
  name: string;
  category: OutletAccessoryCategory | string;
  amps: number;
  voltage: 120 | 240 | number;
  quantity: number;
  duty_cycle: DutyCycle;
  notes: string;
  created_at: string;
  updated_at: string;
}

export interface CatalogAccessoryItem {
  key: string;
  name: string;
  category: OutletAccessoryCategory | string;
  default_amps: number;
  voltage: 120 | 240;
  default_duty_cycle: DutyCycle;
  notes: string;
}

export interface UpsertOutletAccessoryInput {
  catalog_key?: string | null;
  name?: string | null;
  category?: string | null;
  amps?: number | null;
  voltage?: number | null;
  quantity: number;
  duty_cycle?: DutyCycle | null;
  notes: string;
}

export const OUTLET_ACCESSORY_CATEGORY_LABELS: Record<string, string> = {
  kitchen: 'Kitchen & Appliances',
  living: 'Living & Entertainment',
  office: 'Home Office & Network',
  bedroom_bath: 'Bedroom & Bath',
  climate: 'Climate & Air',
  laundry: 'Laundry & Utility',
  garage: 'Garage & Workshop',
  major_240v: 'Major 240V Equipment',
  other: 'Other / Custom',
};

export function outletVoltageForType(type: FixtureType): 120 | 240 | null {
  if (type === 'outlet' || type === 'gfci_outlet' || type === 'switch') return 120;
  if (type === 'outlet_240v') return 240;
  return null;
}

export function isOutletFixtureType(type: FixtureType): boolean {
  return outletVoltageForType(type) !== null;
}

export function formatAmps(amps: number): string {
  const rounded = Math.round(amps * 100) / 100;
  return Number.isInteger(rounded) ? `${rounded}` : `${Number(rounded.toFixed(2))}`;
}

export interface Fixture {
  id: string;
  floor_id: string;
  room_id: string | null;
  room_name: string | null;
  breaker_id: string | null;
  panel_id: string | null;
  panel_name: string | null;
  breaker_label: string | null;
  breaker_slots_summary: string | null;
  breaker_color: string | null;
  breaker_is_generator_backed: boolean;
  protected_by_fixture_id: string | null;
  protected_by_fixture_name: string | null;
  linked_panel_id: string | null;
  linked_panel_name: string | null;
  name: string;
  fixture_type: FixtureType;
  x: number;
  y: number;
  notes: string;
  accessories: OutletAccessory[];
  total_load_amps: number;
  created_at: string;
  updated_at: string;
}

export interface FloorDetail {
  id: string;
  name: string;
  level_order: number;
  canvas_width: number;
  canvas_height: number;
  background_image: string | null;
  background_opacity: number;
  rooms: Room[];
  fixtures: Fixture[];
  created_at: string;
  updated_at: string;
}

export interface UpsertFloorInput {
  name: string;
  level_order: number;
  canvas_width: number;
  canvas_height: number;
  background_opacity: number;
}

export interface UpsertRoomInput {
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  points: Point2D[] | null;
  color: string;
  notes: string;
  translate_fixtures?: boolean;
}

export interface UpsertFixtureInput {
  room_id: string | null;
  breaker_id: string | null;
  protected_by_fixture_id: string | null;
  linked_panel_id: string | null;
  name: string;
  fixture_type: FixtureType;
  x: number;
  y: number;
  notes: string;
  auto_resolve_room?: boolean;
}

export const FIXTURE_TYPE_META: Record<
  FixtureType,
  { label: string; short: string; color: string }
> = {
  outlet: { label: '120V Outlet', short: 'OUT', color: '#3b82f6' },
  gfci_outlet: { label: 'GFCI Outlet', short: 'GFCI', color: '#06b6d4' },
  dead_front_gfci: { label: 'Dead-Front GFCI', short: 'DF-G', color: '#0ea5e9' },
  outlet_240v: { label: '240V Receptacle', short: '240V', color: '#a855f7' },
  light: { label: 'Light Fixture', short: 'LGT', color: '#eab308' },
  switch: { label: 'Wall Switch', short: 'SW', color: '#f59e0b' },
  ceiling_fan: { label: 'Ceiling Fan', short: 'FAN', color: '#84cc16' },
  appliance: { label: 'Appliance', short: 'APP', color: '#f97316' },
  hvac: { label: 'HVAC / Mini-Split', short: 'HVAC', color: '#14b8a6' },
  smoke_co: { label: 'Smoke / CO Alarm', short: 'SMK', color: '#ef4444' },
  exterior: { label: 'Exterior / Porch', short: 'EXT', color: '#22c55e' },
  ev_charger: { label: 'EV Charger', short: 'EV', color: '#10b981' },
  network: { label: 'Network / Rack', short: 'NET', color: '#6366f1' },
  panel_location: { label: 'Breaker Panel Box', short: 'PNL', color: '#f43f5e' },
  junction_box: { label: 'Junction Box', short: 'J-BX', color: '#94a3b8' },
  other: { label: 'Other Load', short: 'OTH', color: '#64748b' },
};

export const ROOM_COLOR_PRESETS = [
  '#334155',
  '#1e3a8a',
  '#115e59',
  '#3f6212',
  '#7c2d12',
  '#581c87',
  '#831843',
  '#374151',
];
