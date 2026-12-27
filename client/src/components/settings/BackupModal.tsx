import { useId, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  Download,
  FileJson,
  Upload,
  X,
} from 'lucide-react';
import {
  BackupImportResponse,
  downloadBackup,
  importBackup,
} from '../../api/searchAndBackup';
import { ApiError } from '../../api/client';
import { Modal } from '../ui/Modal';

interface BackupModalProps {
  onRestored: () => void;
  onClose: () => void;
}

export function BackupModal({ onRestored, onClose }: BackupModalProps) {
  const titleId = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<BackupImportResponse | null>(null);
  const [pendingRestoreFile, setPendingRestoreFile] = useState<File | null>(null);

  async function handleExport(format: 'zip' | 'json') {
    setError(null);
    setBusy(true);
    try {
      await downloadBackup(format);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Export failed.');
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirmRestore() {
    if (!pendingRestoreFile) return;
    setError(null);
    setResult(null);
    setBusy(true);
    try {
      const res = await importBackup(pendingRestoreFile);
      setResult(res);
      onRestored();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Backup restore failed.');
    } finally {
      setPendingRestoreFile(null);
      setBusy(false);
    }
  }

  return (
    <Modal titleId={titleId} onClose={onClose} preventClose={busy} maxWidthClass="max-w-lg">
      <div className="mb-4 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Archive className="h-5 w-5 text-amber-500" />
          <h2 id={titleId} className="text-base font-semibold">
            Backup &amp; Restore
          </h2>
        </div>
        <button
          type="button"
          disabled={busy}
          onClick={onClose}
          aria-label="Close"
          className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 disabled:opacity-50 dark:hover:bg-slate-800"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

        <div className="space-y-4">
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 dark:border-slate-800 dark:bg-slate-950/60">
            <div className="text-xs font-semibold mb-1">Export Household Data</div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mb-3">
              Download a full <code>.zip</code> archive containing all household records, maintenance tasks, projects, panels, breakers, floor plans, upgrades, documents, and uploaded images, or export <code>.json</code> only. User accounts, share links, and notification channels remain instance-local and are not included.
            </p>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => handleExport('zip')}
                className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-3.5 py-2 text-xs font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-60"
              >
                <Download className="h-3.5 w-3.5" />
                Download Full Backup (.zip)
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => handleExport('json')}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:hover:bg-slate-800"
              >
                <FileJson className="h-3.5 w-3.5" />
                Data Only (.json)
              </button>
            </div>
          </div>

          <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-4">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-amber-600 dark:text-amber-400 mb-1">
              <AlertTriangle className="h-3.5 w-3.5" />
              Restore from Backup
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mb-3">
              Restoring validates schema version, slot rules, and file magic bytes atomically inside one SQLite transaction. Existing household data will be replaced; login credentials, household user accounts, share links, and notification channels are preserved on this instance.
            </p>
            {!pendingRestoreFile ? (
              <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:hover:bg-slate-800">
                <Upload className="h-3.5 w-3.5" />
                {busy ? 'Restoring...' : 'Select .zip or .json Backup'}
                <input
                  type="file"
                  accept=".zip,.json,application/zip,application/json"
                  disabled={busy}
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0] ?? null;
                    e.target.value = '';
                    if (!file) return;
                    setError(null);
                    setResult(null);
                    setPendingRestoreFile(file);
                  }}
                />
              </label>
            ) : (
              <div className="rounded-xl border border-red-500/40 bg-red-500/10 p-3 text-xs text-red-600 dark:text-red-300">
                <div className="mb-1 flex items-center gap-1.5 font-semibold">
                  <AlertTriangle className="h-4 w-4 shrink-0" />
                  Confirm Full Database Restore
                </div>
                <p className="mb-2.5">
                  Restoring from <strong>{pendingRestoreFile.name}</strong> will permanently replace all existing maintenance tasks, projects, panels, breakers, floor plans, fixtures, upgrade plans, and uploaded images.
                </p>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={handleConfirmRestore}
                    className="rounded-lg bg-red-600 px-3 py-1.5 font-semibold text-white hover:bg-red-500 disabled:opacity-50"
                  >
                    {busy ? 'Restoring...' : 'Confirm Restore'}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setPendingRestoreFile(null)}
                    className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}
          </div>

          {error && (
            <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-500">
              {error}
            </div>
          )}

          {result && (
            <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2.5 text-xs text-emerald-600 dark:text-emerald-300">
              Restored {result.counts.panels} panels, {result.counts.breakers} breakers,{' '}
              {result.counts.floors} floors, {result.counts.rooms} rooms,{' '}
              {result.counts.fixtures} fixtures
              {result.counts.outlet_accessories
                ? `, ${result.counts.outlet_accessories} outlet accessories`
                : ''}
              {result.counts.maintenance_tasks
                ? `, ${result.counts.maintenance_tasks} maintenance tasks`
                : ''}
              {result.counts.projects
                ? `, ${result.counts.projects} projects`
                : ''}
              {result.counts.assets ? `, ${result.counts.assets} assets` : ''}
              {result.counts.documents ? `, ${result.counts.documents} documents` : ''}
              {result.counts.vendors ? `, ${result.counts.vendors} vendors` : ''}
              {result.counts.system_pins
                ? `, ${result.counts.system_pins} system pins`
                : ''}
              {result.counts.consumables
                ? `, ${result.counts.consumables} consumables`
                : ''}
              , and {result.counts.uploads_restored} images/files.
            </div>
          )}
        </div>
    </Modal>
  );
}
