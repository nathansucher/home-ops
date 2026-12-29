import { OutletAccessory } from './floor';

export type PanelStatus = 'active' | 'planned' | 'archived';
export type PanelRole = 'main_service' | 'subpanel' | 'meter_main';
export type BusType = 'main_breaker' | 'main_lug' | 'split_bus';
export type BreakerStyle = 'toggle' | 'pushmatic';
export type ColumnLayout = 'odd_even' | 'sequential' | 'single';
export type PhaseLayout = 'alternating_rows' | 'split_columns' | 'alternating_single';
export type BusSection = 'main' | 'upper' | 'lower';
export type ProtectionType = 'standard' | 'gfci' | 'afci' | 'dual' | 'gfep';
export type DeviceRole =
  | 'branch'
  | 'surge_protector'
  | 'subpanel_feeder'
  | 'lower_bus_main'
  | 'generator_interlock'
  | 'solar_backfeed'
  | 'battery_inverter'
  | 'spare'
  | 'blank';

export type ConductorMaterial = 'copper' | 'aluminum' | 'copper_clad' | 'unknown';
export type GroundedState = 'yes' | 'no' | 'unknown';
export type CircuitVoltage = '120V' | '240V' | '120/240V';

export type AccessoryType =
  | 'surge_protector'
  | 'energy_monitor'
  | 'interlock_kit'
  | 'transfer_switch'
  | 'transformer'
  | 'grounding'
  | 'other';

export type HealthStatus = 'ok' | 'replace' | 'unknown';

export interface SlotClaim {
  slot_number: number;
  half_slot: 'A' | 'B';
}

export interface ElectricalWarning {
  severity: 'warning' | 'info' | string;
  code: string;
  breaker_id: string | null;
  message: string;
}

export interface FeederLink {
  panel_id: string;
  panel_name: string;
  breaker_id: string;
  breaker_label: string;
}

export interface PanelSummary {
  id: string;
  name: string;
  location: string;
  status: PanelStatus;
  panel_role: PanelRole;
  bus_type: BusType;
  breaker_style: BreakerStyle;
  column_layout: ColumnLayout;
  phase_layout: PhaseLayout;
  plug_on_neutral: boolean;
  total_slots: number;
  split_upper_slots: number | null;
  main_amperage: number | null;
  voltage: string;
  manufacturer: string;
  model_number: string;
  photo_path: string | null;
  notes: string;
  sort_order: number;
  breaker_count: number;
  used_slots: number;
  accessory_count: number;
  fed_by: FeederLink | null;
}

export interface Breaker {
  id: string;
  panel_id: string;
  bus_section: BusSection;
  handle_tie_group: string | null;
  poles: 1 | 2 | 3;
  amperage: number | null;
  circuit_voltage: CircuitVoltage | null;
  wire_gauge: string | null;
  conductor_material: ConductorMaterial;
  is_grounded: GroundedState;
  is_generator_backed: boolean;
  protection_type: ProtectionType;
  device_role: DeviceRole;
  target_panel_id: string | null;
  target_panel_name: string | null;
  label: string;
  category: string;
  color: string;
  is_on: boolean;
  notes: string;
  slots: SlotClaim[];
  phase_legs: ('L1' | 'L2')[];
  linked_fixture_count: number;
  linked_accessory_count: number;
  estimated_load_amps: number;
  continuous_load_amps: number;
  intermittent_load_amps: number;
  temporary_load_amps: number;
  max_temporary_amps: number;
  nec_design_amps: number;
  connected_peak_amps: number;
  outlet_accessory_count: number;
  created_at: string;
  updated_at: string;
}

export interface BreakerFixtureLoad {
  fixture_id: string;
  fixture_name: string;
  fixture_type: string;
  room_name: string | null;
  floor_name: string;
  total_load_amps: number;
  accessories: OutletAccessory[];
}

export interface BreakerLoadsResponse {
  breaker_id: string;
  estimated_load_amps: number;
  continuous_load_amps: number;
  intermittent_load_amps: number;
  temporary_load_amps: number;
  max_temporary_amps: number;
  nec_design_amps: number;
  connected_peak_amps: number;
  outlet_accessory_count: number;
  fixtures: BreakerFixtureLoad[];
}

export interface CircuitLoadStatus {
  pct: number | null;
  level: 'none' | 'ok' | 'high' | 'overload';
}

export function getCircuitLoadStatus(
  loadAmps: number,
  breakerAmps: number | null,
  necDesignAmps?: number
): CircuitLoadStatus {
  const load = Math.round(loadAmps * 100) / 100;
  const design =
    necDesignAmps !== undefined ? Math.round(necDesignAmps * 100) / 100 : load;
  if (load <= 0 && design <= 0) {
    return { pct: breakerAmps && breakerAmps > 0 ? 0 : null, level: 'none' };
  }
  if (!breakerAmps || breakerAmps <= 0) {
    return { pct: null, level: 'ok' };
  }
  let pct = Math.round((load / breakerAmps) * 100);
  const limit80 = Math.round(breakerAmps * 0.8 * 100) / 100;
  if (load > breakerAmps) {
    if (pct <= 100) pct = 101;
    return { pct, level: 'overload' };
  }
  if (design > breakerAmps) {
    if (load > limit80 && pct <= 80) pct = 81;
    return { pct, level: 'high' };
  }
  return { pct, level: 'ok' };
}

export interface PanelAccessory {
  id: string;
  panel_id: string;
  breaker_id: string | null;
  breaker_label: string | null;
  source_accessory_id: string | null;
  accessory_type: AccessoryType;
  name: string;
  manufacturer: string;
  model_number: string;
  install_date: string | null;
  health_status: HealthStatus;
  last_inspected_date: string | null;
  notes: string;
  created_at: string;
  updated_at: string;
}

export interface PanelDetail {
  id: string;
  name: string;
  location: string;
  status: PanelStatus;
  panel_role: PanelRole;
  bus_type: BusType;
  breaker_style: BreakerStyle;
  column_layout: ColumnLayout;
  phase_layout: PhaseLayout;
  plug_on_neutral: boolean;
  total_slots: number;
  split_upper_slots: number | null;
  main_amperage: number | null;
  voltage: string;
  manufacturer: string;
  model_number: string;
  photo_path: string | null;
  notes: string;
  sort_order: number;
  fed_by: FeederLink | null;
  breakers: Breaker[];
  accessories: PanelAccessory[];
  warnings: ElectricalWarning[];
  created_at: string;
  updated_at: string;
}

export interface UpsertPanelInput {
  name: string;
  location: string;
  panel_role: PanelRole;
  bus_type: BusType;
  breaker_style: BreakerStyle;
  column_layout: ColumnLayout;
  phase_layout: PhaseLayout;
  plug_on_neutral: boolean;
  total_slots: number;
  split_upper_slots: number | null;
  main_amperage: number | null;
  voltage: string;
  manufacturer: string;
  model_number: string;
  notes: string;
  sort_order: number;
}

export interface UpsertBreakerInput {
  bus_section: BusSection;
  handle_tie_group: string | null;
  poles: 1 | 2 | 3;
  amperage: number | null;
  circuit_voltage: CircuitVoltage | null;
  wire_gauge: string | null;
  conductor_material: ConductorMaterial;
  is_grounded: GroundedState;
  is_generator_backed: boolean;
  protection_type: ProtectionType;
  device_role: DeviceRole;
  target_panel_id: string | null;
  label: string;
  category: string;
  color: string;
  is_on: boolean;
  notes: string;
  slots: SlotClaim[];
}

export interface UpsertAccessoryInput {
  breaker_id: string | null;
  accessory_type: AccessoryType;
  name: string;
  manufacturer: string;
  model_number: string;
  install_date: string | null;
  health_status: HealthStatus;
  last_inspected_date: string | null;
  notes: string;
}

export const RESIDENTIAL_AMP_PRESETS = [
  15, 20, 25, 30, 35, 40, 45, 50, 60, 70, 80, 90, 100, 125, 150, 200,
] as const;

export const WIRE_GAUGE_PRESETS = [
  '14 AWG',
  '12 AWG',
  '10 AWG',
  '8 AWG',
  '6 AWG',
  '4 AWG',
  '2 AWG',
  '1/0 AWG',
  '2/0 AWG',
  '4/0 AWG',
] as const;

export const BREAKER_CATEGORIES: { value: string; label: string; color: string }[] = [
  { value: 'general', label: 'General / Outlets', color: '#3b82f6' },
  { value: 'lighting', label: 'Lighting', color: '#eab308' },
  { value: 'kitchen', label: 'Kitchen & Dining', color: '#f97316' },
  { value: 'hvac', label: 'HVAC / Heating', color: '#06b6d4' },
  { value: 'appliance', label: 'Major Appliance', color: '#a855f7' },
  { value: 'bathroom', label: 'Bathroom', color: '#14b8a6' },
  { value: 'exterior', label: 'Exterior / Garage', color: '#22c55e' },
  { value: 'ev_solar', label: 'EV / Solar / Gen', color: '#10b981' },
  { value: 'subpanel', label: 'Subpanel / Main', color: '#f59e0b' },
  { value: 'spare', label: 'Spare / Blank', color: '#64748b' },
];

export const DEVICE_ROLE_LABELS: Record<DeviceRole, string> = {
  branch: 'Branch Circuit',
  surge_protector: 'Surge Protector (SPD)',
  subpanel_feeder: 'Subpanel Feeder',
  lower_bus_main: 'Lower-Bus Main (Split-Bus)',
  generator_interlock: 'Generator Interlock',
  solar_backfeed: 'Solar / PV Backfeed',
  battery_inverter: 'Battery / Inverter',
  spare: 'Spare Breaker',
  blank: 'Blank / Filler Plate',
};

export const ACCESSORY_TYPE_LABELS: Record<AccessoryType, string> = {
  surge_protector: 'Whole-House Surge Protector (SPD)',
  energy_monitor: 'Energy Monitor / CT Clamps',
  interlock_kit: 'Generator Interlock Kit',
  transfer_switch: 'Manual Transfer Switch',
  transformer: 'Low-Voltage Transformer',
  grounding: 'Grounding / Bonding',
  other: 'Other Equipment',
};

export interface PanelPreset {
  id: string;
  label: string;
  description: string;
  defaults: Partial<UpsertPanelInput>;
}

export const PANEL_PRESETS: PanelPreset[] = [
  {
    id: 'bulldog_pushmatic_split',
    label: 'Bulldog Pushmatic Split-Bus (20-Space)',
    description: 'Upper Rule-of-Six section + Lower branch section, push-button style, L1/L2 split columns.',
    defaults: {
      name: 'Main Panel (Bulldog Pushmatic)',
      location: 'Basement',
      panel_role: 'main_service',
      bus_type: 'split_bus',
      breaker_style: 'pushmatic',
      column_layout: 'odd_even',
      phase_layout: 'split_columns',
      plug_on_neutral: false,
      total_slots: 20,
      split_upper_slots: 8,
      main_amperage: 100,
      voltage: '120/240V',
      manufacturer: 'Bulldog / I-T-E Pushmatic',
    },
  },
  {
    id: 'modern_200a_main',
    label: 'Modern 200A Main Breaker (40-Space)',
    description: 'Standard toggle load center with alternating L1/L2 rows and plug-on neutral support.',
    defaults: {
      name: 'Main 200A Panel',
      location: 'Basement',
      panel_role: 'main_service',
      bus_type: 'main_breaker',
      breaker_style: 'toggle',
      column_layout: 'odd_even',
      phase_layout: 'alternating_rows',
      plug_on_neutral: true,
      total_slots: 40,
      split_upper_slots: null,
      main_amperage: 200,
      voltage: '120/240V',
    },
  },
  {
    id: 'garage_subpanel',
    label: 'Garage / Workshop Subpanel (12-Space MLO)',
    description: 'Main Lug Only subpanel with isolated neutral & ground bars.',
    defaults: {
      name: 'Garage Subpanel',
      location: 'Garage',
      panel_role: 'subpanel',
      bus_type: 'main_lug',
      breaker_style: 'toggle',
      column_layout: 'odd_even',
      phase_layout: 'alternating_rows',
      plug_on_neutral: false,
      total_slots: 12,
      split_upper_slots: null,
      main_amperage: 100,
      voltage: '120/240V',
    },
  },
];
