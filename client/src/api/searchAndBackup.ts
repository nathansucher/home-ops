import { ApiError, apiFetch } from './client';
import { FixtureType } from '../types/floor';

export interface SearchPanelHit {
  id: string;
  name: string;
  location: string;
  manufacturer: string;
  bus_type: string;
  breaker_style: string;
}

export interface SearchBreakerHit {
  id: string;
  panel_id: string;
  panel_name: string;
  label: string;
  amperage: number | null;
  category: string;
  device_role: string;
  slots_summary: string;
}

export interface SearchAccessoryHit {
  id: string;
  panel_id: string;
  panel_name: string;
  name: string;
  accessory_type: string;
  manufacturer: string;
  model_number: string;
  health_status: string;
}

export interface SearchRoomHit {
  id: string;
  floor_id: string;
  floor_name: string;
  name: string;
}

export interface SearchFixtureHit {
  id: string;
  floor_id: string;
  floor_name: string;
  room_name: string | null;
  breaker_id: string | null;
  panel_id: string | null;
  panel_name: string | null;
  breaker_label: string | null;
  breaker_slots_summary: string | null;
  name: string;
  fixture_type: FixtureType;
}

export interface SearchMaintenanceHit {
  id: string;
  title: string;
  category: string;
  status: string;
  next_due_date: string | null;
  room_name: string | null;
  panel_name: string | null;
}

export interface SearchProjectHit {
  id: string;
  title: string;
  category: string;
  status: string;
  priority: string;
  room_name: string | null;
}

export interface SearchAssetHit {
  id: string;
  name: string;
  category: string;
  status: string;
  manufacturer: string;
  model_number: string;
  room_name: string | null;
}

export interface SearchRoomSpecHit {
  id: string;
  room_id: string;
  room_name: string;
  spec_type: string;
  label: string;
  brand: string;
  color_name: string;
  color_hex: string | null;
}

export interface SearchDocumentHit {
  id: string;
  title: string;
  doc_type: string;
  original_filename: string;
  asset_name: string | null;
}

export interface SearchVendorHit {
  id: string;
  name: string;
  trade: string;
  phone: string;
}

export interface SearchSystemPinHit {
  id: string;
  floor_id: string;
  floor_name: string;
  room_name: string | null;
  system_layer: string;
  pin_type: string;
  name: string;
  is_emergency_shutoff: boolean;
}

export interface SearchConsumableHit {
  id: string;
  name: string;
  category: string;
  part_spec: string;
  quantity_on_hand: number;
  reorder_threshold: number;
}

export interface SearchResponse {
  panels: SearchPanelHit[];
  breakers: SearchBreakerHit[];
  accessories: SearchAccessoryHit[];
  rooms: SearchRoomHit[];
  fixtures: SearchFixtureHit[];
  maintenance_tasks: SearchMaintenanceHit[];
  projects: SearchProjectHit[];
  assets: SearchAssetHit[];
  room_specs: SearchRoomSpecHit[];
  documents: SearchDocumentHit[];
  vendors: SearchVendorHit[];
  system_pins: SearchSystemPinHit[];
  consumables: SearchConsumableHit[];
}

export interface BackupImportResponse {
  ok: boolean;
  counts: {
    panels: number;
    breakers: number;
    accessories: number;
    floors: number;
    rooms: number;
    fixtures: number;
    outlet_accessories?: number;
    upgrades: number;
    maintenance_tasks?: number;
    maintenance_logs?: number;
    projects?: number;
    assets?: number;
    room_specs?: number;
    vendors?: number;
    documents?: number;
    system_pins?: number;
    consumables?: number;
    uploads_restored: number;
  };
}

export function searchAll(q: string): Promise<SearchResponse> {
  return apiFetch<SearchResponse>(`/api/search?q=${encodeURIComponent(q)}`);
}

export async function downloadBackup(format: 'zip' | 'json'): Promise<void> {
  const response = await fetch(`/api/backup/export?format=${format}`, {
    method: 'GET',
    headers: { 'X-Requested-With': 'fetch' },
    credentials: 'same-origin',
  });

  if (!response.ok) {
    throw new ApiError(response.status, `Backup download failed (${response.status})`);
  }

  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download =
    format === 'zip'
      ? 'home-ops-backup.zip'
      : 'home-ops-backup.json';
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

export function importBackup(file: File): Promise<BackupImportResponse> {
  const form = new FormData();
  form.append('file', file);
  return apiFetch<BackupImportResponse>('/api/backup/import', {
    method: 'POST',
    body: form,
  });
}
