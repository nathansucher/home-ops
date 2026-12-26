import { FormEvent, useCallback, useEffect, useId, useState } from 'react';
import {
  Bell,
  Check,
  Copy,
  Link2,
  Plus,
  QrCode,
  Send,
  Settings,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import {
  HouseholdUser,
  NotificationChannel,
  NotificationChannelType,
  ShareLink,
  ShareScope,
  UserRole,
  createNotificationChannel,
  createShareLink,
  createUser,
  deleteNotificationChannel,
  deleteShareLink,
  deleteUser,
  listNotificationChannels,
  listShareLinks,
  listUsers,
  runDigestNow,
  testNotificationChannel,
  updateNotificationChannel,
  updateUser,
} from '../../api/admin';
import { ApiError } from '../../api/client';
import { Modal } from '../ui/Modal';
import { QrLabelModal } from '../ui/QrLabelModal';

interface AdminSettingsModalProps {
  onClose: () => void;
}

type AdminTab = 'users' | 'notifications' | 'shares';

export function AdminSettingsModal({ onClose }: AdminSettingsModalProps) {
  const titleId = useId();
  const [tab, setTab] = useState<AdminTab>('users');
  const [error, setError] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Users state
  const [users, setUsers] = useState<HouseholdUser[]>([]);
  const [newUsername, setNewUsername] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newRole, setNewRole] = useState<UserRole>('member');
  const [resetUserId, setResetUserId] = useState<string | null>(null);
  const [resetPassword, setResetPassword] = useState('');

  // Notifications state
  const [channels, setChannels] = useState<NotificationChannel[]>([]);
  const [chName, setChName] = useState('');
  const [chType, setChType] = useState<NotificationChannelType>('ntfy');
  const [chUrl, setChUrl] = useState('');
  const [chToken, setChToken] = useState('');
  const [chUserKey, setChUserKey] = useState('');

  // Shares state
  const [shares, setShares] = useState<ShareLink[]>([]);
  const [shareLabel, setShareLabel] = useState('');
  const [shareScope, setShareScope] = useState<ShareScope>('emergency');
  const [shareDays, setShareDays] = useState('30');
  const [createdShare, setCreatedShare] = useState<{ id: string; label: string; token: string } | null>(null);
  const [copiedToken, setCopiedToken] = useState(false);
  const [qrTarget, setQrTarget] = useState<{ title: string; hashPath: string } | null>(null);

  const loadAll = useCallback(async () => {
    setError(null);
    try {
      const [u, c, s] = await Promise.all([
        listUsers(),
        listNotificationChannels(),
        listShareLinks(),
      ]);
      setUsers(u);
      setChannels(c);
      setShares(s);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load admin settings.');
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  async function handleCreateUser(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setStatusMsg(null);
    setBusy(true);
    try {
      await createUser({ username: newUsername, password: newPassword, role: newRole });
      setNewUsername('');
      setNewPassword('');
      setNewRole('member');
      setStatusMsg('User created.');
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to create user.');
    } finally {
      setBusy(false);
    }
  }

  async function handleResetUserPassword(e: FormEvent) {
    e.preventDefault();
    if (!resetUserId) return;
    setError(null);
    setStatusMsg(null);
    setBusy(true);
    try {
      await updateUser(resetUserId, { password: resetPassword });
      setResetUserId(null);
      setResetPassword('');
      setStatusMsg('Password updated and active sessions cleared for user.');
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to reset password.');
    } finally {
      setBusy(false);
    }
  }

  async function handleRoleChange(user: HouseholdUser, role: UserRole) {
    setError(null);
    setBusy(true);
    try {
      await updateUser(user.id, { role });
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to update role.');
    } finally {
      setBusy(false);
    }
  }

  async function handleToggleActive(user: HouseholdUser) {
    setError(null);
    setBusy(true);
    try {
      await updateUser(user.id, { is_active: !user.is_active });
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to update user status.');
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteUser(user: HouseholdUser) {
    if (!window.confirm(`Delete household user "${user.username}"?`)) return;
    setError(null);
    setBusy(true);
    try {
      await deleteUser(user.id);
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to delete user.');
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateChannel(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setStatusMsg(null);
    setBusy(true);
    try {
      await createNotificationChannel({
        name: chName.trim(),
        channel_type: chType,
        endpoint_url: chUrl.trim(),
        auth_token: chToken.trim(),
        user_key: chUserKey.trim(),
        is_enabled: true,
        notify_overdue: true,
        notify_due_soon_days: 7,
        notify_warranty_days: 30,
        notify_low_stock: true,
        digest_interval_hours: 24,
      });
      setChName('');
      setChUrl('');
      setChToken('');
      setChUserKey('');
      setStatusMsg('Notification channel added.');
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to add channel.');
    } finally {
      setBusy(false);
    }
  }

  async function handleToggleChannel(ch: NotificationChannel) {
    setError(null);
    setStatusMsg(null);
    setBusy(true);
    try {
      await updateNotificationChannel(ch.id, {
        name: ch.name,
        channel_type: ch.channel_type,
        endpoint_url: ch.endpoint_url,
        auth_token: '',
        user_key: '',
        is_enabled: !ch.is_enabled,
        notify_overdue: ch.notify_overdue,
        notify_due_soon_days: ch.notify_due_soon_days,
        notify_warranty_days: ch.notify_warranty_days,
        notify_low_stock: ch.notify_low_stock,
        digest_interval_hours: ch.digest_interval_hours,
      });
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to update channel.');
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteChannel(ch: NotificationChannel) {
    if (!window.confirm(`Delete notification channel "${ch.name}"?`)) return;
    setError(null);
    setBusy(true);
    try {
      await deleteNotificationChannel(ch.id);
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to delete channel.');
    } finally {
      setBusy(false);
    }
  }

  async function handleTestChannel(id: string) {
    setError(null);
    setStatusMsg(null);
    setBusy(true);
    try {
      await testNotificationChannel(id);
      setStatusMsg('Test notification sent successfully.');
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Test failed.');
      await loadAll();
    } finally {
      setBusy(false);
    }
  }

  async function handleRunDigest() {
    setError(null);
    setStatusMsg(null);
    setBusy(true);
    try {
      const summary = await runDigestNow();
      setStatusMsg(
        `Digest run: ${summary.channels_sent} sent, ${summary.channels_skipped} skipped, ${summary.channels_failed} failed.`
      );
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Digest run failed.');
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateShare(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setStatusMsg(null);
    const parsedDays = shareDays.trim() === '' ? null : Number.parseInt(shareDays, 10);
    if (parsedDays != null && (!Number.isFinite(parsedDays) || parsedDays < 1 || parsedDays > 365)) {
      setError('Expiry days must be blank or between 1 and 365.');
      return;
    }
    setBusy(true);
    try {
      const res = await createShareLink({
        label: shareLabel.trim(),
        scope: shareScope,
        expires_in_days: parsedDays,
      });
      setShareLabel('');
      setCreatedShare({ id: res.link.id, label: res.link.label, token: res.token });
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to create share link.');
    } finally {
      setBusy(false);
    }
  }

  async function handleRevokeShare(s: ShareLink) {
    if (!window.confirm(`Revoke share link "${s.label}"?`)) return;
    setError(null);
    setBusy(true);
    try {
      await deleteShareLink(s.id);
      if (createdShare?.id === s.id) setCreatedShare(null);
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to revoke share link.');
    } finally {
      setBusy(false);
    }
  }

  const createdShareUrl = createdShare
    ? `${window.location.origin}${window.location.pathname}#share=${createdShare.token}`
    : '';

  return (
    <>
      <Modal
        titleId={titleId}
        onClose={onClose}
        preventClose={busy || Boolean(qrTarget)}
        maxWidthClass="max-w-3xl"
      >
        <div className="mb-4 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Settings className="h-5 w-5 text-amber-500" />
            <h2 id={titleId} className="text-base font-semibold">
              Household &amp; Platform Settings
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={busy || Boolean(qrTarget)}
            aria-label="Close"
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 disabled:opacity-50 dark:hover:bg-slate-800"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mb-4 flex gap-1 rounded-xl border border-slate-200 bg-slate-50 p-1 text-xs dark:border-slate-800 dark:bg-slate-950/60">
          {(
            [
              { key: 'users', label: 'Household Users', Icon: Users },
              { key: 'notifications', label: 'Notifications', Icon: Bell },
              { key: 'shares', label: 'Share Links', Icon: Link2 },
            ] as const
          ).map(({ key, label, Icon }) => (
            <button
              key={key}
              type="button"
              onClick={() => {
                setTab(key);
                setError(null);
                setStatusMsg(null);
              }}
              className={`flex flex-1 items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 font-medium transition ${
                tab === key
                  ? 'bg-amber-500 text-slate-950 font-semibold'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              {label}
            </button>
          ))}
        </div>

        {error && (
          <div className="mb-3 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-500">
            {error}
          </div>
        )}
        {statusMsg && (
          <div className="mb-3 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300">
            {statusMsg}
          </div>
        )}

        {tab === 'users' && (
          <div className="space-y-4 text-xs">
            <div className="divide-y divide-slate-200 rounded-xl border border-slate-200 dark:divide-slate-800 dark:border-slate-800">
              {users.map((u) => (
                <div key={u.id} className="flex flex-wrap items-center justify-between gap-2 p-3">
                  <div>
                    <div className="font-semibold">
                      {u.username}{' '}
                      {u.is_owner && (
                        <span className="ml-1 rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] text-amber-700 dark:text-amber-300">
                          Owner
                        </span>
                      )}
                      {!u.is_active && (
                        <span className="ml-1 rounded bg-red-500/15 px-1.5 py-0.5 text-[10px] text-red-600 dark:text-red-400">
                          Disabled
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-slate-500">Role: {u.role}</div>
                  </div>
                  {!u.is_owner && (
                    <div className="flex items-center gap-2">
                      <select
                        value={u.role}
                        disabled={busy}
                        onChange={(e) => void handleRoleChange(u, e.target.value as UserRole)}
                        className="rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs disabled:opacity-50 dark:border-slate-700 dark:bg-slate-950"
                      >
                        <option value="admin">Admin</option>
                        <option value="member">Member</option>
                        <option value="viewer">Viewer</option>
                      </select>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          setResetUserId(u.id);
                          setResetPassword('');
                        }}
                        className="rounded-lg border border-slate-300 px-2.5 py-1 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:hover:bg-slate-800"
                      >
                        Reset PW
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleToggleActive(u)}
                        className="rounded-lg border border-slate-300 px-2.5 py-1 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:hover:bg-slate-800"
                      >
                        {u.is_active ? 'Disable' : 'Enable'}
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleDeleteUser(u)}
                        aria-label={`Delete ${u.username}`}
                        className="rounded-lg p-1.5 text-red-500 hover:bg-red-500/10 disabled:opacity-50"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>

            {resetUserId && (
              <form
                onSubmit={handleResetUserPassword}
                className="flex flex-wrap items-center gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 p-3"
              >
                <span className="font-medium">
                  New password for{' '}
                  {users.find((u) => u.id === resetUserId)?.username ?? 'user'}:
                </span>
                <input
                  type="password"
                  required
                  minLength={8}
                  value={resetPassword}
                  onChange={(e) => setResetPassword(e.target.value)}
                  placeholder="8+ characters"
                  className="min-w-44 flex-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-900"
                />
                <button
                  type="submit"
                  disabled={busy}
                  className="rounded-lg bg-amber-500 px-3 py-1.5 font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-50"
                >
                  Save Password
                </button>
                <button
                  type="button"
                  onClick={() => setResetUserId(null)}
                  className="rounded-lg border border-slate-300 px-3 py-1.5 dark:border-slate-700"
                >
                  Cancel
                </button>
              </form>
            )}

            <form
              onSubmit={handleCreateUser}
              className="grid grid-cols-1 gap-2 rounded-xl border border-slate-200 bg-slate-50 p-3 sm:grid-cols-4 dark:border-slate-800 dark:bg-slate-950/60"
            >
              <input
                type="text"
                required
                value={newUsername}
                onChange={(e) => setNewUsername(e.target.value)}
                placeholder="Username"
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-900"
              />
              <input
                type="password"
                required
                minLength={8}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="Password (8+ chars)"
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-900"
              />
              <select
                value={newRole}
                onChange={(e) => setNewRole(e.target.value as UserRole)}
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-900"
              >
                <option value="member">Member (Read/Write)</option>
                <option value="viewer">Viewer (Read-Only)</option>
                <option value="admin">Admin (Full)</option>
              </select>
              <button
                type="submit"
                disabled={busy}
                className="inline-flex items-center justify-center gap-1 rounded-lg bg-amber-500 px-3 py-1.5 font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-50"
              >
                <Plus className="h-3.5 w-3.5" />
                Add User
              </button>
            </form>
          </div>
        )}

        {tab === 'notifications' && (
          <div className="space-y-4 text-xs">
            <div className="flex justify-end">
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleRunDigest()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-1.5 font-medium hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:hover:bg-slate-800"
              >
                <Send className="h-3.5 w-3.5" />
                Run Digest Now
              </button>
            </div>

            {channels.length === 0 ? (
              <p className="rounded-xl border border-dashed border-slate-300 p-6 text-center text-slate-500 dark:border-slate-800">
                No outbound notification channels configured.
              </p>
            ) : (
              <div className="divide-y divide-slate-200 rounded-xl border border-slate-200 dark:divide-slate-800 dark:border-slate-800">
                {channels.map((ch) => (
                  <div key={ch.id} className="flex flex-wrap items-center justify-between gap-2 p-3">
                    <div className="min-w-0">
                      <div className="font-semibold">
                        {ch.name}{' '}
                        <span className="ml-1 rounded bg-slate-200 px-1.5 py-0.5 text-[10px] uppercase dark:bg-slate-800">
                          {ch.channel_type}
                        </span>
                      </div>
                      <div className="truncate text-[11px] font-mono text-slate-500">
                        {ch.endpoint_url}
                      </div>
                      {ch.last_status && (
                        <div
                          className={`text-[10px] ${
                            ch.last_status === 'ok' ? 'text-emerald-600' : 'text-red-500'
                          }`}
                        >
                          Last: {ch.last_status}
                          {ch.last_sent_at ? ` (${ch.last_sent_at.slice(0, 16).replace('T', ' ')})` : ''}
                          {ch.last_error ? ` · ${ch.last_error}` : ''}
                        </div>
                      )}
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleToggleChannel(ch)}
                        className="rounded-lg border border-slate-300 px-2.5 py-1 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:hover:bg-slate-800"
                      >
                        {ch.is_enabled ? 'Pause' : 'Enable'}
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleTestChannel(ch.id)}
                        className="rounded-lg border border-slate-300 px-2.5 py-1 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:hover:bg-slate-800"
                      >
                        Send Test
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleDeleteChannel(ch)}
                        aria-label={`Delete ${ch.name}`}
                        className="rounded-lg p-1.5 text-red-500 hover:bg-red-500/10 disabled:opacity-50"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            <form
              onSubmit={handleCreateChannel}
              className="space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-950/60"
            >
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                <input
                  type="text"
                  required
                  value={chName}
                  onChange={(e) => setChName(e.target.value)}
                  placeholder="Channel name (e.g. Home ntfy)"
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-900"
                />
                <select
                  value={chType}
                  onChange={(e) => setChType(e.target.value as NotificationChannelType)}
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-900"
                >
                  <option value="ntfy">ntfy</option>
                  <option value="pushover">Pushover</option>
                  <option value="discord">Discord Webhook</option>
                  <option value="slack">Slack Webhook</option>
                  <option value="webhook">Generic Webhook</option>
                </select>
                <input
                  type="url"
                  required
                  value={chUrl}
                  onChange={(e) => setChUrl(e.target.value)}
                  placeholder="https://ntfy.sh/my-topic"
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-900"
                />
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                <input
                  type="password"
                  value={chToken}
                  onChange={(e) => setChToken(e.target.value)}
                  placeholder="Auth token / Pushover app token"
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-900"
                />
                <input
                  type="text"
                  value={chUserKey}
                  required={chType === 'pushover'}
                  onChange={(e) => setChUserKey(e.target.value)}
                  placeholder={
                    chType === 'pushover'
                      ? 'Pushover user key (required)'
                      : 'Pushover user key (unused)'
                  }
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-900"
                />
                <button
                  type="submit"
                  disabled={busy}
                  className="inline-flex items-center justify-center gap-1 rounded-lg bg-amber-500 px-3 py-1.5 font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-50"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Add Channel
                </button>
              </div>
            </form>
          </div>
        )}

        {tab === 'shares' && (
          <div className="space-y-4 text-xs">
            {createdShare && (
              <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 space-y-2">
                <div className="font-semibold text-amber-800 dark:text-amber-300">
                  One-time Share Link Created: {createdShare.label}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <code className="min-w-0 flex-1 truncate rounded bg-white px-2 py-1 text-[11px] dark:bg-slate-950">
                    {createdShareUrl}
                  </code>
                  <button
                    type="button"
                    onClick={() => {
                      void (async () => {
                        if (!navigator.clipboard?.writeText) {
                          setError(
                            'Clipboard unavailable on non-HTTPS origins. Select and copy the URL above.'
                          );
                          return;
                        }
                        try {
                          await navigator.clipboard.writeText(createdShareUrl);
                          setCopiedToken(true);
                          setTimeout(() => setCopiedToken(false), 1800);
                        } catch {
                          setError('Could not copy automatically. Select and copy the URL above.');
                        }
                      })();
                    }}
                    className="inline-flex items-center gap-1 rounded-lg bg-amber-500 px-2.5 py-1 font-semibold text-slate-950"
                  >
                    {copiedToken ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                    {copiedToken ? 'Copied' : 'Copy'}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setQrTarget({
                        title: createdShare.label,
                        hashPath: `#share=${createdShare.token}`,
                      })
                    }
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 font-medium dark:border-slate-700 dark:bg-slate-900"
                  >
                    <QrCode className="h-3.5 w-3.5" />
                    QR
                  </button>
                </div>
                <p className="text-[10px] text-slate-600 dark:text-slate-400">
                  Copy or print this QR now — the raw token is stored hashed and cannot be viewed again.
                </p>
              </div>
            )}

            {shares.length === 0 ? (
              <p className="rounded-xl border border-dashed border-slate-300 p-6 text-center text-slate-500 dark:border-slate-800">
                No active read-only share links.
              </p>
            ) : (
              <div className="divide-y divide-slate-200 rounded-xl border border-slate-200 dark:divide-slate-800 dark:border-slate-800">
                {shares.map((s) => (
                  <div key={s.id} className="flex flex-wrap items-center justify-between gap-2 p-3">
                    <div>
                      <div className="font-semibold">
                        {s.label}{' '}
                        <span className="ml-1 rounded bg-slate-200 px-1.5 py-0.5 text-[10px] uppercase dark:bg-slate-800">
                          {s.scope}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-500">
                        {s.expires_at ? `Expires ${s.expires_at.slice(0, 10)}` : 'No expiration'}
                        {s.last_used_at ? ` · Last viewed ${s.last_used_at.slice(0, 10)}` : ''}
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleRevokeShare(s)}
                      className="inline-flex items-center gap-1 rounded-lg border border-red-300 px-2.5 py-1 text-red-600 hover:bg-red-500/10 disabled:opacity-50 dark:border-red-800 dark:text-red-400"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      Revoke
                    </button>
                  </div>
                ))}
              </div>
            )}

            <form
              onSubmit={handleCreateShare}
              className="grid grid-cols-1 gap-2 rounded-xl border border-slate-200 bg-slate-50 p-3 sm:grid-cols-4 dark:border-slate-800 dark:bg-slate-950/60"
            >
              <input
                type="text"
                required
                value={shareLabel}
                onChange={(e) => setShareLabel(e.target.value)}
                placeholder="Label (e.g. Babysitter / Plumber)"
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-900"
              />
              <select
                value={shareScope}
                onChange={(e) => setShareScope(e.target.value as ShareScope)}
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-900"
              >
                <option value="emergency">Emergency Sheet Only</option>
                <option value="contractor">Emergency + Breaker Directory</option>
              </select>
              <input
                type="number"
                min={1}
                max={365}
                value={shareDays}
                onChange={(e) => setShareDays(e.target.value)}
                placeholder="Expiry days (optional)"
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-900"
              />
              <button
                type="submit"
                disabled={busy}
                className="inline-flex items-center justify-center gap-1 rounded-lg bg-amber-500 px-3 py-1.5 font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-50"
              >
                <Plus className="h-3.5 w-3.5" />
                Create Link
              </button>
            </form>
          </div>
        )}
      </Modal>

      {qrTarget && (
        <QrLabelModal
          title={qrTarget.title}
          subtitle="Read-only shared link"
          hashPath={qrTarget.hashPath}
          onClose={() => setQrTarget(null)}
        />
      )}
    </>
  );
}
