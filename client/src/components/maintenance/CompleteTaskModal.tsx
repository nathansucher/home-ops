import { FormEvent, useId, useState } from 'react';
import { CheckCircle2, Upload, X } from 'lucide-react';
import {
  completeMaintenanceTask,
  uploadMaintenanceLogPhoto,
} from '../../api/maintenance';
import { ApiError } from '../../api/client';
import { MaintenanceTask } from '../../types/maintenance';
import { parseCurrencyToCents, todayIsoDate } from '../../utils/format';
import { Modal } from '../ui/Modal';

interface CompleteTaskModalProps {
  task: MaintenanceTask;
  onCompleted: (updatedTask: MaintenanceTask) => void;
  onClose: () => void;
}

export function CompleteTaskModal({
  task,
  onCompleted,
  onClose,
}: CompleteTaskModalProps) {
  const baseId = useId();
  const titleId = `${baseId}-title`;
  const [completedDate, setCompletedDate] = useState(todayIsoDate());
  const [performedBy, setPerformedBy] = useState('DIY');
  const [actualCost, setActualCost] = useState(
    task.estimated_cost_cents != null ? (task.estimated_cost_cents / 100).toFixed(2) : ''
  );
  const [durationMinutes, setDurationMinutes] = useState(
    task.estimated_minutes != null ? String(task.estimated_minutes) : ''
  );
  const [notes, setNotes] = useState('');
  const [photoFile, setPhotoFile] = useState<File | null>(null);
  const [completedResult, setCompletedResult] = useState<{
    logId: string;
    task: MaintenanceTask;
  } | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function handleDismiss() {
    if (completedResult) {
      onCompleted(completedResult.task);
    } else {
      onClose();
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);

    try {
      if (completedResult) {
        if (photoFile) {
          await uploadMaintenanceLogPhoto(completedResult.logId, photoFile);
        }
        onCompleted(completedResult.task);
        return;
      }

      const mins = durationMinutes.trim() ? Number(durationMinutes) : null;
      if (mins !== null && (!Number.isInteger(mins) || mins < 0)) {
        setError('Duration must be a non-negative whole number of minutes.');
        return;
      }

      const costCents = parseCurrencyToCents(actualCost);
      if (actualCost.trim() !== '' && costCents === null) {
        setError('Actual cost must be a valid non-negative dollar amount.');
        return;
      }

      const res = await completeMaintenanceTask(task.id, {
        completed_at: completedDate || null,
        performed_by: performedBy.trim(),
        actual_cost_cents: costCents,
        duration_minutes: mins,
        notes: notes.trim(),
      });
      setCompletedResult({ logId: res.log.id, task: res.task });

      if (photoFile) {
        await uploadMaintenanceLogPhoto(res.log.id, photoFile);
      }
      onCompleted(res.task);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Failed to log completion.'
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal titleId={titleId} onClose={handleDismiss} preventClose={saving} maxWidthClass="max-w-lg">
      <div className="mb-4 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <CheckCircle2 className="h-5 w-5 text-emerald-500" />
          <h2 id={titleId} className="text-base font-semibold">
            {completedResult ? 'Completion Logged — Retry Photo' : 'Log Completion'}
          </h2>
        </div>
        <button
          type="button"
          onClick={handleDismiss}
          disabled={saving}
          aria-label="Close"
          className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <p className="mb-4 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-medium dark:border-slate-800 dark:bg-slate-950/60">
        {task.title}
      </p>

      <form onSubmit={handleSubmit} className="space-y-3 text-xs">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor={`${baseId}-completed-date`} className="mb-1 block font-medium text-slate-700 dark:text-slate-300">
              Completed Date
            </label>
            <input
              id={`${baseId}-completed-date`}
              type="date"
              value={completedDate}
              onChange={(e) => setCompletedDate(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
            />
          </div>
          <div>
            <label htmlFor={`${baseId}-performed-by`} className="mb-1 block font-medium text-slate-700 dark:text-slate-300">
              Performed By
            </label>
            <input
              id={`${baseId}-performed-by`}
              type="text"
              value={performedBy}
              onChange={(e) => setPerformedBy(e.target.value)}
              placeholder="DIY or contractor name"
              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor={`${baseId}-actual-cost`} className="mb-1 block font-medium text-slate-700 dark:text-slate-300">
              Actual Cost (USD)
            </label>
            <input
              id={`${baseId}-actual-cost`}
              type="text"
              inputMode="decimal"
              value={actualCost}
              onChange={(e) => setActualCost(e.target.value)}
              placeholder="0.00"
              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
            />
          </div>
          <div>
            <label htmlFor={`${baseId}-duration`} className="mb-1 block font-medium text-slate-700 dark:text-slate-300">
              Duration (minutes)
            </label>
            <input
              id={`${baseId}-duration`}
              type="number"
              min={0}
              value={durationMinutes}
              onChange={(e) => setDurationMinutes(e.target.value)}
              placeholder="e.g. 20"
              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
            />
          </div>
        </div>

        <div>
          <label htmlFor={`${baseId}-notes`} className="mb-1 block font-medium text-slate-700 dark:text-slate-300">
            Notes
          </label>
          <textarea
            id={`${baseId}-notes`}
            rows={2}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Filter brand, observations, anything to remember next time..."
            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
          />
        </div>

        <div>
          <div className="mb-1 font-medium text-slate-700 dark:text-slate-300">
            Photo Proof (optional)
          </div>
          <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 font-medium hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-950 dark:hover:bg-slate-800">
            <Upload className="h-3.5 w-3.5" />
            {photoFile ? photoFile.name : 'Choose PNG / JPEG / WebP'}
            <input
              id={`${baseId}-photo`}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              className="hidden"
              onChange={(e) => {
                setPhotoFile(e.target.files?.[0] ?? null);
                e.target.value = '';
              }}
            />
          </label>
        </div>

        {error && (
          <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-red-500">
            {error}
          </div>
        )}

        <div className="flex justify-end gap-2 pt-2">
          <button
            type="button"
            disabled={saving}
            onClick={handleDismiss}
            className="rounded-lg border border-slate-300 px-3.5 py-2 font-medium hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
          >
            {completedResult ? 'Done (Skip Photo)' : 'Cancel'}
          </button>
          <button
            type="submit"
            disabled={saving}
            className="rounded-lg bg-emerald-600 px-4 py-2 font-semibold text-white hover:bg-emerald-500 disabled:opacity-60"
          >
            {saving
              ? completedResult
                ? 'Uploading...'
                : 'Logging...'
              : completedResult
                ? 'Retry Photo Upload'
                : 'Mark Complete'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
