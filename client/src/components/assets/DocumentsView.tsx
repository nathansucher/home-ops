import { FormEvent, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  Download,
  ExternalLink,
  FileText,
  Pencil,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  deleteDocument,
  documentDownloadUrl,
  listAssets,
  listDocuments,
  listVendors,
  updateDocument,
  uploadDocument,
} from '../../api/assets';
import { listProjects } from '../../api/projects';
import { listPanels } from '../../api/panels';
import { ApiError } from '../../api/client';
import {
  Asset,
  DOC_TYPE_LABELS,
  DocumentType,
  HomeDocument,
  Vendor,
} from '../../types/asset';
import { ProjectSummary } from '../../types/project';
import { PanelSummary } from '../../types/panel';
import { Modal } from '../ui/Modal';

const DOC_TYPES = Object.keys(DOC_TYPE_LABELS) as DocumentType[];

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

interface DocumentsViewProps {
  readOnly?: boolean;
  initialDocumentId?: string | null;
  jumpNonce?: number | null;
  onJumpConsumed?: (nonce: number) => void;
}

export function DocumentsView({
  readOnly = false,
  initialDocumentId = null,
  jumpNonce = null,
  onJumpConsumed,
}: DocumentsViewProps) {
  const [docs, setDocs] = useState<HomeDocument[]>([]);
  const [assets, setAssets] = useState<Asset[]>([]);
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [allPanels, setAllPanels] = useState<PanelSummary[]>([]);
  const panels = useMemo(
    () => allPanels.filter((x) => x.status === 'active'),
    [allPanels]
  );
  const [vendors, setVendors] = useState<Vendor[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [typeFilter, setTypeFilter] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [highlightedId, setHighlightedId] = useState<string | null>(null);
  const itemRefs = useRef(new Map<string, HTMLDivElement>());
  const pendingScrollIdRef = useRef<string | null>(null);

  const [title, setTitle] = useState('');
  const [docType, setDocType] = useState<DocumentType>('manual');
  const [assetId, setAssetId] = useState('');
  const [projectId, setProjectId] = useState('');
  const [panelId, setPanelId] = useState('');
  const [vendorId, setVendorId] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [editing, setEditing] = useState<HomeDocument | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [d, a, p, pn, v] = await Promise.all([
        listDocuments(),
        listAssets(),
        listProjects(),
        listPanels(),
        listVendors(),
      ]);
      setDocs(d);
      setAssets(a);
      setProjects(p);
      setAllPanels(pn);
      setVendors(v);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load documents.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return docs.filter((d) => {
      if (typeFilter && d.doc_type !== typeFilter) return false;
      if (
        q &&
        !d.title.toLowerCase().includes(q) &&
        !d.original_filename.toLowerCase().includes(q) &&
        !(d.asset_name ?? '').toLowerCase().includes(q) &&
        !(d.project_title ?? '').toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [docs, typeFilter, searchQuery]);

  useEffect(() => {
    if (initialDocumentId && jumpNonce != null) {
      const filtersAlreadyClear = typeFilter === '' && searchQuery === '';
      setTypeFilter('');
      setSearchQuery('');
      setHighlightedId(initialDocumentId);
      const existingEl = itemRefs.current.get(initialDocumentId);
      if (filtersAlreadyClear && !loading && existingEl) {
        existingEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
        pendingScrollIdRef.current = null;
      } else {
        pendingScrollIdRef.current = initialDocumentId;
      }
      onJumpConsumed?.(jumpNonce);
    }
  }, [initialDocumentId, jumpNonce, onJumpConsumed, typeFilter, searchQuery, loading]);

  useEffect(() => {
    if (loading || !pendingScrollIdRef.current) return;
    const el = itemRefs.current.get(pendingScrollIdRef.current);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      pendingScrollIdRef.current = null;
    } else if (typeFilter === '' && searchQuery === '') {
      pendingScrollIdRef.current = null;
    }
  }, [loading, filtered, typeFilter, searchQuery]);

  async function handleUpload(e: FormEvent) {
    e.preventDefault();
    if (!file) {
      setError('Select a PDF, PNG, JPEG, or WebP file to upload.');
      return;
    }
    setUploading(true);
    setError(null);
    try {
      const created = await uploadDocument({
        file,
        title: title.trim(),
        doc_type: docType,
        asset_id: assetId || null,
        project_id: projectId || null,
        panel_id: panelId || null,
        vendor_id: vendorId || null,
      });
      setDocs((prev) => [created, ...prev]);
      setTitle('');
      setFile(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Upload failed.');
    } finally {
      setUploading(false);
    }
  }

  async function handleDelete(doc: HomeDocument) {
    if (!window.confirm(`Delete document "${doc.title}"?`)) return;
    try {
      await deleteDocument(doc.id);
      setDocs((prev) => prev.filter((d) => d.id !== doc.id));
      setHighlightedId((prev) => (prev === doc.id ? null : prev));
      if (pendingScrollIdRef.current === doc.id) {
        pendingScrollIdRef.current = null;
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to delete document.');
    }
  }

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">Document Vault</h1>
        <p className="text-xs text-slate-500 dark:text-slate-400">
          Store manuals, receipts, warranties, permits, and inspection PDFs/images (included in backups).
        </p>
      </div>

      {!readOnly && (
        <form
          onSubmit={handleUpload}
          className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4 text-xs dark:border-slate-800 dark:bg-slate-900"
        >
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-4">
          <input
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Title (defaults to filename)"
            className="sm:col-span-2 rounded-lg border border-slate-300 bg-white px-3 py-2 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
          />
          <select
            value={docType}
            onChange={(e) => setDocType(e.target.value as DocumentType)}
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
          >
            {DOC_TYPES.map((t) => (
              <option key={t} value={t}>
                {DOC_TYPE_LABELS[t]}
              </option>
            ))}
          </select>
          <label className="flex cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 font-medium hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-950 dark:hover:bg-slate-800">
            <Upload className="h-3.5 w-3.5" />
            <span className="truncate">{file ? file.name : 'Choose PDF / Image'}</span>
            <input
              type="file"
              accept="application/pdf,image/png,image/jpeg,image/webp"
              className="hidden"
              onChange={(e) => {
                const picked = e.target.files?.[0] ?? null;
                e.target.value = '';
                setFile(picked);
              }}
            />
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={assetId}
            onChange={(e) => setAssetId(e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
          >
            <option value="">Link Asset (optional)</option>
            {assets.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
          <select
            value={projectId}
            onChange={(e) => setProjectId(e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
          >
            <option value="">Link Project (optional)</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.title}
              </option>
            ))}
          </select>
          <select
            value={panelId}
            onChange={(e) => setPanelId(e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
          >
            <option value="">Link Panel (optional)</option>
            {panels.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <select
            value={vendorId}
            onChange={(e) => setVendorId(e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
          >
            <option value="">Link Vendor (optional)</option>
            {vendors.map((v) => (
              <option key={v.id} value={v.id}>
                {v.name}
              </option>
            ))}
          </select>
          <button
            type="submit"
            disabled={uploading || !file}
            className="ml-auto inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-3.5 py-1.5 font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-50"
          >
            <Upload className="h-3.5 w-3.5" />
            {uploading ? 'Uploading...' : 'Upload Document'}
          </button>
        </div>
      </form>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <select
          value={typeFilter}
          onChange={(e) => setTypeFilter(e.target.value)}
          className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-900"
        >
          <option value="">All Types</option>
          {DOC_TYPES.map((t) => (
            <option key={t} value={t}>
              {DOC_TYPE_LABELS[t]}
            </option>
          ))}
        </select>
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-400" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search documents..."
            className="w-56 rounded-lg border border-slate-300 bg-white py-1.5 pl-8 pr-2.5 text-xs outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-900"
          />
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-500">
          {error}
        </div>
      )}

      {loading ? (
        <p className="py-8 text-center text-xs text-slate-500">Loading documents...</p>
      ) : filtered.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center text-xs text-slate-500 dark:border-slate-700 dark:bg-slate-900/60">
          No documents uploaded yet.
        </div>
      ) : (
        <div className="space-y-2">
          {filtered.map((d) => (
            <div
              key={d.id}
              ref={(el) => {
                if (el) itemRefs.current.set(d.id, el);
                else itemRefs.current.delete(d.id);
              }}
              className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-white p-3.5 text-xs dark:bg-slate-900 ${
                highlightedId === d.id
                  ? 'border-amber-500 ring-2 ring-amber-500/40'
                  : 'border-slate-200 dark:border-slate-800'
              }`}
            >
              <div className="flex min-w-0 flex-1 items-center gap-3">
                <FileText className="h-5 w-5 shrink-0 text-amber-500" />
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="truncate text-sm font-semibold">{d.title}</span>
                    <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-medium text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                      {DOC_TYPE_LABELS[d.doc_type]}
                    </span>
                  </div>
                  <div className="mt-0.5 flex flex-wrap gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                    <span>{formatBytes(d.file_size_bytes)}</span>
                    {d.asset_name && <span>Asset: {d.asset_name}</span>}
                    {d.project_title && <span>Project: {d.project_title}</span>}
                    {d.panel_name && <span>Panel: {d.panel_name}</span>}
                    {d.vendor_name && <span>Vendor: {d.vendor_name}</span>}
                  </div>
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                <a
                  href={documentDownloadUrl(d.id, true)}
                  target="_blank"
                  rel="noreferrer"
                  className="rounded-lg border border-slate-300 p-1.5 text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                  title="Preview"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                </a>
                <a
                  href={documentDownloadUrl(d.id, false)}
                  className="rounded-lg border border-slate-300 p-1.5 text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                  title="Download"
                >
                  <Download className="h-3.5 w-3.5" />
                </a>
                {!readOnly && (
                  <>
                    <button
                      type="button"
                      onClick={() => setEditing(d)}
                      className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                      title="Edit metadata"
                      aria-label="Edit metadata"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDelete(d)}
                      className="rounded-lg p-1.5 text-slate-400 hover:bg-red-500/10 hover:text-red-500"
                      title="Delete"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {editing && !readOnly && (
        <DocumentEditModal
          doc={editing}
          assets={assets}
          projects={projects}
          panels={allPanels}
          vendors={vendors}
          onSaved={(updated) => {
            setDocs((prev) => prev.map((d) => (d.id === updated.id ? updated : d)));
            setEditing(null);
          }}
          onClose={() => setEditing(null)}
        />
      )}
    </div>
  );
}

interface DocumentEditModalProps {
  doc: HomeDocument;
  assets: Asset[];
  projects: ProjectSummary[];
  panels: PanelSummary[];
  vendors: Vendor[];
  onSaved: (updated: HomeDocument) => void;
  onClose: () => void;
}

function DocumentEditModal({
  doc,
  assets,
  projects,
  panels,
  vendors,
  onSaved,
  onClose,
}: DocumentEditModalProps) {
  const titleId = useId();
  const [title, setTitle] = useState(doc.title);
  const [docType, setDocType] = useState<DocumentType>(doc.doc_type);
  const [assetId, setAssetId] = useState(doc.asset_id ?? '');
  const [projectId, setProjectId] = useState(doc.project_id ?? '');
  const [panelId, setPanelId] = useState(doc.panel_id ?? '');
  const [vendorId, setVendorId] = useState(doc.vendor_id ?? '');
  const [notes, setNotes] = useState(doc.notes);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const panelOptions = useMemo(() => {
    const active = panels.filter((p) => p.status === 'active');
    if (doc.panel_id && !active.some((p) => p.id === doc.panel_id)) {
      const existing = panels.find((p) => p.id === doc.panel_id);
      const label = existing
        ? `${existing.name} (${existing.status})`
        : `${doc.panel_name ?? 'Linked panel'} (inactive)`;
      return [
        { id: doc.panel_id, name: label },
        ...active.map((p) => ({ id: p.id, name: p.name })),
      ];
    }
    return active.map((p) => ({ id: p.id, name: p.name }));
  }, [doc.panel_id, doc.panel_name, panels]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!title.trim()) {
      setError('Document title is required.');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const updated = await updateDocument(doc.id, {
        title: title.trim(),
        doc_type: docType,
        asset_id: assetId || null,
        project_id: projectId || null,
        room_id: doc.room_id,
        panel_id: panelId || null,
        vendor_id: vendorId || null,
        notes: notes.trim(),
      });
      onSaved(updated);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to update document.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal titleId={titleId} onClose={onClose} preventClose={saving} maxWidthClass="max-w-lg">
      <div className="mb-4 flex items-center justify-between">
        <h2 id={titleId} className="text-base font-semibold">
          Edit Document Metadata
        </h2>
        <button
          type="button"
          disabled={saving}
          onClick={onClose}
          aria-label="Close"
          className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 disabled:opacity-50 dark:hover:bg-slate-800"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <form onSubmit={handleSubmit} className="space-y-3 text-xs">
        <div>
          <label htmlFor={`${titleId}-title`} className="mb-1 block font-medium">
            Title
          </label>
          <input
            id={`${titleId}-title`}
            type="text"
            required
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
          />
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor={`${titleId}-type`} className="mb-1 block font-medium">
              Type
            </label>
            <select
              id={`${titleId}-type`}
              value={docType}
              onChange={(e) => setDocType(e.target.value as DocumentType)}
              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
            >
              {DOC_TYPES.map((t) => (
                <option key={t} value={t}>
                  {DOC_TYPE_LABELS[t]}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor={`${titleId}-asset`} className="mb-1 block font-medium">
              Asset
            </label>
            <select
              id={`${titleId}-asset`}
              value={assetId}
              onChange={(e) => setAssetId(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
            >
              <option value="">None</option>
              {assets.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor={`${titleId}-project`} className="mb-1 block font-medium">
              Project
            </label>
            <select
              id={`${titleId}-project`}
              value={projectId}
              onChange={(e) => setProjectId(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
            >
              <option value="">None</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.title}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor={`${titleId}-panel`} className="mb-1 block font-medium">
              Panel
            </label>
            <select
              id={`${titleId}-panel`}
              value={panelId}
              onChange={(e) => setPanelId(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
            >
              <option value="">None</option>
              {panelOptions.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
          <div className="sm:col-span-2">
            <label htmlFor={`${titleId}-vendor`} className="mb-1 block font-medium">
              Vendor
            </label>
            <select
              id={`${titleId}-vendor`}
              value={vendorId}
              onChange={(e) => setVendorId(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
            >
              <option value="">None</option>
              {vendors.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div>
          <label htmlFor={`${titleId}-notes`} className="mb-1 block font-medium">
            Notes
          </label>
          <textarea
            id={`${titleId}-notes`}
            rows={2}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
          />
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
            onClick={onClose}
            className="rounded-lg border border-slate-300 px-3.5 py-2 font-medium hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:hover:bg-slate-800"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={saving}
            className="rounded-lg bg-amber-500 px-4 py-2 font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-50"
          >
            {saving ? 'Saving...' : 'Save Changes'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
