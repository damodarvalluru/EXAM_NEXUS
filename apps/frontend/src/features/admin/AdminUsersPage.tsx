import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  PASSWORD_REQUIREMENTS,
  isStrongPassword,
  type AdminUserActivityView,
  type AdminUserDetailView,
  type PlatformUserView,
} from '@examnexus/shared';
import { Activity, Ban, CheckCircle2, Eye, Lock, ShieldOff, UserCheck, UserPlus, X } from 'lucide-react';
import { apiGet, apiPatch, apiPost } from '../../lib/api-client';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { EmptyState, ErrorBanner, LoadingRows, PageHeader, Pagination, statusTone } from '../../components/ui/DataState';
import { PasswordInput } from '../../components/ui/PasswordInput';

interface UserList {
  items: PlatformUserView[];
  total: number;
  page: number;
  pageSize: number;
}

type ModalMode =
  | { type: 'details'; userId: string }
  | { type: 'activity'; userId: string }
  | { type: 'restrict'; user: PlatformUserView }
  | { type: 'disable'; user: PlatformUserView }
  | { type: 'blacklist'; user: PlatformUserView }
  | { type: 'unblacklist'; user: PlatformUserView }
  | { type: 'enable'; user: PlatformUserView }
  | null;

const ROLES = ['SUPER_ADMIN', 'PLATFORM_STAFF', 'AUDITOR'];
const STATUSES = ['ACTIVE', 'INACTIVE', 'SUSPENDED', 'LOCKED', 'RESTRICTED', 'DISABLED', 'BLACKLISTED'];

function userStatusTone(status: string): 'success' | 'warning' | 'danger' | 'neutral' {
  if (status === 'ACTIVE') return 'success';
  if (status === 'RESTRICTED' || status === 'SUSPENDED' || status === 'LOCKED') return 'warning';
  if (status === 'DISABLED' || status === 'BLACKLISTED') return 'danger';
  return 'neutral';
}

export function AdminUsersPage() {
  const queryClient = useQueryClient();
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [newUser, setNewUser] = useState({ email: '', password: '', username: '', globalRole: 'PLATFORM_STAFF' });
  const [modal, setModal] = useState<ModalMode>(null);

  const [restrictForm, setRestrictForm] = useState({
    durationValue: '24',
    durationUnit: 'HOURS' as 'MINUTES' | 'HOURS' | 'DAYS' | 'MONTHS',
    reason: '',
    notifyEmail: true,
    notifySms: true,
  });
  const [actionReason, setActionReason] = useState('');
  const [notifyEmail, setNotifyEmail] = useState(true);
  const [notifySms, setNotifySms] = useState(true);

  const query = useQuery({
    queryKey: ['admin', 'users', page, search, status],
    queryFn: ({ signal }) => {
      const params = new URLSearchParams({ page: String(page), pageSize: '20' });
      if (search) params.set('search', search);
      if (status) params.set('status', status);
      return apiGet<UserList>(`/admin/users?${params.toString()}`, { signal });
    },
  });

  const detailUserId = modal?.type === 'details' ? modal.userId : null;
  const activityUserId = modal?.type === 'activity' ? modal.userId : null;

  const detailQuery = useQuery({
    queryKey: ['admin', 'user-detail', detailUserId],
    queryFn: ({ signal }) =>
      apiGet<AdminUserDetailView>(`/admin/users/${encodeURIComponent(detailUserId ?? '')}`, { signal }),
    enabled: Boolean(detailUserId),
  });

  const activityQuery = useQuery({
    queryKey: ['admin', 'user-activity', activityUserId],
    queryFn: ({ signal }) =>
      apiGet<AdminUserActivityView>(`/admin/users/${encodeURIComponent(activityUserId ?? '')}/activity`, { signal }),
    enabled: Boolean(activityUserId),
  });

  const invalidate = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['admin', 'users'] }),
      queryClient.invalidateQueries({ queryKey: ['admin', 'overview'] }),
      queryClient.invalidateQueries({ queryKey: ['admin', 'user-detail'] }),
    ]);
  };

  const resetActionState = () => {
    setActionReason('');
    setNotifyEmail(true);
    setNotifySms(true);
    setActionError(null);
  };

  const setRole = useMutation({
    mutationFn: ({ id, globalRole }: { id: string; globalRole: string }) =>
      apiPatch(`/admin/users/${id}/role`, { globalRole }),
    onSuccess: invalidate,
  });

  const create = useMutation({
    mutationFn: () =>
      apiPost('/admin/users', {
        email: newUser.email,
        password: newUser.password,
        username: newUser.username || undefined,
        globalRole: newUser.globalRole,
      }),
    onSuccess: async () => {
      setFormError(null);
      setCreateOpen(false);
      setNewUser({ email: '', password: '', username: '', globalRole: 'PLATFORM_STAFF' });
      await invalidate();
    },
    onError: (error) => setFormError(error instanceof Error ? error.message : 'Create failed'),
  });

  const restrictMutation = useMutation({
    mutationFn: (userId: string) =>
      apiPost<{ success: true; restrictedUntil: string }>(`/admin/users/${encodeURIComponent(userId)}/restrict`, {
        durationValue: Number(restrictForm.durationValue),
        durationUnit: restrictForm.durationUnit,
        reason: restrictForm.reason.trim(),
        notifyEmail: restrictForm.notifyEmail,
        notifySms: restrictForm.notifySms,
      }),
    onSuccess: async (res) => {
      setNotice(`Individual user restricted until ${new Date(res.restrictedUntil).toLocaleString()}. Other organisation users are unaffected.`);
      setModal(null);
      resetActionState();
      await invalidate();
    },
    onError: (error) => setActionError(error instanceof Error ? error.message : 'Restriction failed'),
  });

  const disableMutation = useMutation({
    mutationFn: (userId: string) =>
      apiPost<{ success: true; disabledUntil: string }>(`/admin/users/${encodeURIComponent(userId)}/disable`, {
        reason: actionReason.trim(),
        notifyEmail,
        notifySms,
      }),
    onSuccess: async (res) => {
      setNotice(`Individual user disabled for 6 months until ${new Date(res.disabledUntil).toLocaleString()}. You may re-enable them early at any time.`);
      setModal(null);
      resetActionState();
      await invalidate();
    },
    onError: (error) => setActionError(error instanceof Error ? error.message : 'Disable failed'),
  });

  const enableMutation = useMutation({
    mutationFn: (userId: string) =>
      apiPost(`/admin/users/${encodeURIComponent(userId)}/enable`, {
        reason: actionReason.trim() || undefined,
        notifyEmail,
        notifySms,
      }),
    onSuccess: async () => {
      setNotice('User account re-enabled.');
      setModal(null);
      resetActionState();
      await invalidate();
    },
    onError: (error) => setActionError(error instanceof Error ? error.message : 'Enable failed'),
  });

  const blacklistMutation = useMutation({
    mutationFn: (userId: string) =>
      apiPost(`/admin/users/${encodeURIComponent(userId)}/blacklist`, {
        reason: actionReason.trim(),
        notifyEmail,
        notifySms,
      }),
    onSuccess: async () => {
      setNotice('Individual user blacklisted. Other organisation accounts continue operating normally.');
      setModal(null);
      resetActionState();
      await invalidate();
    },
    onError: (error) => setActionError(error instanceof Error ? error.message : 'Blacklist failed'),
  });

  const unblacklistMutation = useMutation({
    mutationFn: (userId: string) =>
      apiPost<{ success: true; newStatus: string }>(`/admin/users/${encodeURIComponent(userId)}/unblacklist`, {
        reason: actionReason.trim() || undefined,
        notifyEmail,
        notifySms,
      }),
    onSuccess: async (res) => {
      setNotice(`User removed from blacklist. Current status: ${res.newStatus}.`);
      setModal(null);
      resetActionState();
      await invalidate();
    },
    onError: (error) => setActionError(error instanceof Error ? error.message : 'Could not remove from blacklist'),
  });

  const isRestrictionActive = (user: PlatformUserView) =>
    user.status === 'RESTRICTED' && Boolean(user.restrictedUntil && Date.parse(user.restrictedUntil) > Date.now());

  return (
    <div className="space-y-5">
      <PageHeader
        title="Centralised user management"
        subtitle="Manage platform users, organisation admins, and staff individually. Individual restrictions never affect other users in the same organisation."
        action={
          <Button onClick={() => setCreateOpen((value) => !value)}>
            <UserPlus size={15} /> Create platform user
          </Button>
        }
      />

      {notice && (
        <div role="status" className="admin-success-toast">
          <CheckCircle2 size={18} className="shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      {createOpen && (
        <Card title="Create platform user" subtitle="The new user must enrol in MFA at next sign-in.">
          <div className="grid gap-3 sm:grid-cols-2">
            <input className="input" placeholder="Email" value={newUser.email} onChange={(event) => setNewUser({ ...newUser, email: event.target.value })} />
            <input className="input" placeholder="Username (optional)" value={newUser.username} onChange={(event) => setNewUser({ ...newUser, username: event.target.value })} />
            <PasswordInput toggleLabel="password" placeholder="Password" value={newUser.password} onChange={(event) => setNewUser({ ...newUser, password: event.target.value })} />
            <select className="input" value={newUser.globalRole} onChange={(event) => setNewUser({ ...newUser, globalRole: event.target.value })}>
              {ROLES.map((role) => <option key={role} value={role}>{role}</option>)}
            </select>
          </div>
          <p className="mt-2 text-xs text-muted">{PASSWORD_REQUIREMENTS.join(' · ')}</p>
          {formError && <p className="mt-2 text-xs text-danger">{formError}</p>}
          <Button className="mt-3" disabled={create.isPending || !newUser.email || !isStrongPassword(newUser.password)} onClick={() => create.mutate()}>
            {create.isPending ? 'Creating…' : 'Create user'}
          </Button>
        </Card>
      )}

      {modal && (
        <Card
          title={
            modal.type === 'details'
              ? 'User details & history'
              : modal.type === 'activity'
                ? 'User activity & login history'
                : modal.type === 'restrict'
                  ? `Restrict access — ${modal.user.email}`
                  : modal.type === 'disable'
                    ? `Disable user (6 months) — ${modal.user.email}`
                    : modal.type === 'blacklist'
                      ? `Blacklist user — ${modal.user.email}`
                      : modal.type === 'unblacklist'
                        ? `Remove from blacklist — ${modal.user.email}`
                        : `Enable user — ${modal.user.email}`
          }
          className="border-brand/35 shadow-sm"
        >
          <div className="mb-3 flex justify-end">
            <Button variant="ghost" onClick={() => { setModal(null); resetActionState(); }}>
              <X size={15} /> Close
            </Button>
          </div>

          {modal.type === 'details' && (
            detailQuery.isLoading ? <LoadingRows count={4} /> : detailQuery.isError ? (
              <ErrorBanner error={detailQuery.error} onRetry={() => void detailQuery.refetch()} />
            ) : detailQuery.data ? (
              <div className="space-y-4 text-xs">
                <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  <div><dt className="text-muted">Full Name</dt><dd className="font-medium text-ink">{[detailQuery.data.firstName, detailQuery.data.lastName].filter(Boolean).join(' ') || '—'}</dd></div>
                  <div><dt className="text-muted">Email</dt><dd className="font-medium text-ink">{detailQuery.data.email ?? '—'}</dd></div>
                  <div><dt className="text-muted">Username</dt><dd className="font-medium text-ink">{detailQuery.data.username ?? '—'}</dd></div>
                  <div><dt className="text-muted">Mobile Number</dt><dd className="font-medium text-ink">{detailQuery.data.phone ?? '—'}</dd></div>
                  <div><dt className="text-muted">Organisation</dt><dd className="font-medium text-ink">{detailQuery.data.organisationName ?? 'Platform'} {detailQuery.data.organisationStatus ? `(${detailQuery.data.organisationStatus})` : ''}</dd></div>
                  <div><dt className="text-muted">Department</dt><dd className="font-medium text-ink">{detailQuery.data.departmentName ?? '—'}</dd></div>
                  <div><dt className="text-muted">Designation</dt><dd className="font-medium text-ink">{detailQuery.data.designation ?? '—'}</dd></div>
                  <div><dt className="text-muted">Roles</dt><dd className="font-medium text-ink">{detailQuery.data.globalRole ?? (detailQuery.data.tenantRoles?.join(', ') || '—')}</dd></div>
                  <div><dt className="text-muted">Status</dt><dd><Badge tone={userStatusTone(detailQuery.data.status)}>{detailQuery.data.status}</Badge></dd></div>
                  <div><dt className="text-muted">MFA</dt><dd>{detailQuery.data.mfaEnabled ? 'Enrolled' : 'Not enrolled'}</dd></div>
                  <div><dt className="text-muted">Last Login</dt><dd>{detailQuery.data.lastLoginAt ? new Date(detailQuery.data.lastLoginAt).toLocaleString() : '—'} {detailQuery.data.lastLoginIp ? `(${detailQuery.data.lastLoginIp})` : ''}</dd></div>
                  <div><dt className="text-muted">Created</dt><dd>{new Date(detailQuery.data.createdAt).toLocaleString()}</dd></div>
                </dl>
                {(detailQuery.data.restrictedUntil || detailQuery.data.disabledUntil || detailQuery.data.blacklistedAt) && (
                  <div className="rounded-xl border border-warning/30 bg-warning/10 p-3 space-y-1">
                    {detailQuery.data.restrictedUntil && <p><strong>Restricted until:</strong> {new Date(detailQuery.data.restrictedUntil).toLocaleString()} — {detailQuery.data.restrictionReason}</p>}
                    {detailQuery.data.disabledUntil && <p><strong>Disabled until:</strong> {new Date(detailQuery.data.disabledUntil).toLocaleString()} — {detailQuery.data.disableReason}</p>}
                    {detailQuery.data.blacklistedAt && <p><strong>Blacklisted:</strong> {new Date(detailQuery.data.blacklistedAt).toLocaleString()} — {detailQuery.data.blacklistReason}</p>}
                  </div>
                )}
                <div>
                  <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted">Status & Restriction History</h3>
                  {!detailQuery.data.history.length ? <EmptyState message="No status transitions recorded." /> : (
                    <ul className="space-y-2">
                      {detailQuery.data.history.map((item) => (
                        <li key={item.id} className="rounded-lg border border-line bg-surface-2 p-2.5">
                          <div className="flex flex-wrap justify-between gap-2">
                            <span className="font-semibold text-ink">{item.action} ({item.previousStatus ?? '—'} → {item.newStatus})</span>
                            <span className="text-muted">{new Date(item.createdAt).toLocaleString()}</span>
                          </div>
                          {item.reason && <p className="mt-1 text-muted">Reason: {item.reason}</p>}
                          {item.effectiveUntil && <p className="text-muted">Until: {new Date(item.effectiveUntil).toLocaleString()}</p>}
                          <p className="mt-0.5 text-[11px] text-muted">By: {item.actorEmail ?? 'system'} · Email: {item.notifyEmail ? 'Yes' : 'No'} · SMS: {item.notifySms ? 'Yes' : 'No'}</p>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            ) : null
          )}

          {modal.type === 'activity' && (
            activityQuery.isLoading ? <LoadingRows count={4} /> : activityQuery.isError ? (
              <ErrorBanner error={activityQuery.error} onRetry={() => void activityQuery.refetch()} />
            ) : activityQuery.data ? (
              <div className="grid gap-4 lg:grid-cols-2 text-xs">
                <div>
                  <h3 className="mb-2 font-semibold uppercase tracking-wide text-muted">Login History</h3>
                  {!activityQuery.data.authEvents.length ? <EmptyState message="No login events recorded." /> : (
                    <ul className="max-h-72 space-y-2 overflow-y-auto pr-1">
                      {activityQuery.data.authEvents.map((e) => (
                        <li key={e.id} className="rounded-lg border border-line bg-surface-2 p-2.5">
                          <div className="flex justify-between gap-2">
                            <Badge tone={statusTone(e.outcome)}>{e.outcome}</Badge>
                            <span className="text-muted">{new Date(e.createdAt).toLocaleString()}</span>
                          </div>
                          <p className="mt-1 text-muted">{e.method} · IP: {e.ip ?? '—'}</p>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
                <div>
                  <h3 className="mb-2 font-semibold uppercase tracking-wide text-muted">Actions & Exam Activity</h3>
                  {!activityQuery.data.auditLogs.length ? <EmptyState message="No audit actions recorded." /> : (
                    <ul className="max-h-72 space-y-2 overflow-y-auto pr-1">
                      {activityQuery.data.auditLogs.map((log) => (
                        <li key={log.id} className="rounded-lg border border-line bg-surface-2 p-2.5">
                          <div className="flex justify-between gap-2">
                            <span className="font-mono font-medium text-ink">{log.action}</span>
                            <span className="text-muted">{new Date(log.createdAt).toLocaleString()}</span>
                          </div>
                          <p className="mt-1 text-muted">{log.resourceType}{log.examTitle ? ` · ${log.examTitle}` : ''}{log.studentName ? ` · Student: ${log.studentName}` : ''}</p>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            ) : null
          )}

          {modal.type === 'restrict' && (
            <div className="space-y-3 text-xs">
              <p className="rounded-lg border border-warning/30 bg-warning/10 p-3 text-warning">
                <strong>Non-removable restriction:</strong> Once confirmed, neither the user nor the app admin can remove this restriction before the duration expires. Access restores automatically upon expiry if no other block applies. Other users in the organisation are unaffected.
              </p>
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="space-y-1">Duration value
                  <input className="input" type="number" min={1} max={3650} value={restrictForm.durationValue} onChange={(e) => setRestrictForm({ ...restrictForm, durationValue: e.target.value })} />
                </label>
                <label className="space-y-1">Unit
                  <select className="input" value={restrictForm.durationUnit} onChange={(e) => setRestrictForm({ ...restrictForm, durationUnit: e.target.value as typeof restrictForm.durationUnit })}>
                    <option value="MINUTES">Minutes</option>
                    <option value="HOURS">Hours</option>
                    <option value="DAYS">Days</option>
                    <option value="MONTHS">Months</option>
                  </select>
                </label>
              </div>
              <label className="block space-y-1">Reason for restriction (required)
                <textarea className="input min-h-20" value={restrictForm.reason} onChange={(e) => setRestrictForm({ ...restrictForm, reason: e.target.value })} placeholder="Explain the activity triggering this restriction" />
              </label>
              <div className="flex flex-wrap gap-4">
                <label className="flex items-center gap-2"><input type="checkbox" checked={restrictForm.notifyEmail} onChange={(e) => setRestrictForm({ ...restrictForm, notifyEmail: e.target.checked })} /> Notify via Email</label>
                <label className="flex items-center gap-2"><input type="checkbox" checked={restrictForm.notifySms} onChange={(e) => setRestrictForm({ ...restrictForm, notifySms: e.target.checked })} /> Notify via SMS</label>
              </div>
              {actionError && <p className="text-danger">{actionError}</p>}
              <Button disabled={restrictMutation.isPending || restrictForm.reason.trim().length < 3 || Number(restrictForm.durationValue) < 1} onClick={() => restrictMutation.mutate(modal.user.id)}>
                {restrictMutation.isPending ? 'Applying…' : 'Confirm & apply restriction'}
              </Button>
            </div>
          )}

          {(modal.type === 'disable' || modal.type === 'blacklist' || modal.type === 'unblacklist' || modal.type === 'enable') && (
            <div className="space-y-3 text-xs">
              {modal.type === 'disable' && (
                <p className="rounded-lg border border-warning/30 bg-warning/10 p-3 text-warning">
                  Disables this individual account for <strong>exactly 6 months</strong>. Unlike a restriction, you may re-enable them early at any time.
                </p>
              )}
              {modal.type === 'blacklist' && (
                <p className="rounded-lg border border-danger/30 bg-danger/10 p-3 text-danger">
                  Blocks this individual account indefinitely until removed from the blacklist. Other organisation users remain unaffected.
                </p>
              )}
              {modal.type === 'unblacklist' && (
                <p className="rounded-lg border border-brand/25 bg-brand/5 p-3 text-ink">
                  Removes the blacklist mark. Access restores immediately only if no active restriction or 6-month disablement remains.
                </p>
              )}
              <label className="block space-y-1">
                Reason {(modal.type === 'disable' || modal.type === 'blacklist') ? '(required)' : '(optional)'}
                <textarea className="input min-h-20" value={actionReason} onChange={(e) => setActionReason(e.target.value)} />
              </label>
              <div className="flex flex-wrap gap-4">
                <label className="flex items-center gap-2"><input type="checkbox" checked={notifyEmail} onChange={(e) => setNotifyEmail(e.target.checked)} /> Notify via Email</label>
                <label className="flex items-center gap-2"><input type="checkbox" checked={notifySms} onChange={(e) => setNotifySms(e.target.checked)} /> Notify via SMS</label>
              </div>
              {actionError && <p className="text-danger">{actionError}</p>}
              <Button
                disabled={
                  (disableMutation.isPending || blacklistMutation.isPending || unblacklistMutation.isPending || enableMutation.isPending) ||
                  ((modal.type === 'disable' || modal.type === 'blacklist') && actionReason.trim().length < 3)
                }
                onClick={() => {
                  if (modal.type === 'disable') disableMutation.mutate(modal.user.id);
                  else if (modal.type === 'blacklist') blacklistMutation.mutate(modal.user.id);
                  else if (modal.type === 'unblacklist') unblacklistMutation.mutate(modal.user.id);
                  else enableMutation.mutate(modal.user.id);
                }}
              >
                Confirm {modal.type}
              </Button>
            </div>
          )}
        </Card>
      )}

      <Card>
        <div className="mb-4 flex flex-wrap gap-3">
          <input className="input max-w-xs" placeholder="Search name, email, or username" value={search} onChange={(event) => { setSearch(event.target.value); setPage(1); }} />
          <select className="input max-w-xs" value={status} onChange={(event) => { setStatus(event.target.value); setPage(1); }}>
            <option value="">All statuses</option>
            {STATUSES.map((value) => <option key={value} value={value}>{value}</option>)}
          </select>
        </div>
        {query.isError ? (
          <ErrorBanner error={query.error} onRetry={() => void query.refetch()} />
        ) : query.isLoading || !query.data ? (
          <LoadingRows />
        ) : query.data.items.length === 0 ? (
          <EmptyState message="No users match these filters." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-line uppercase tracking-wide text-muted">
                  <th className="py-2 pr-3">User</th>
                  <th className="py-2 pr-3">Organisation & Dept</th>
                  <th className="py-2 pr-3">Role</th>
                  <th className="py-2 pr-3">Status</th>
                  <th className="py-2 pr-3">MFA</th>
                  <th className="py-2">Actions</th>
                </tr>
              </thead>
              <tbody>
                {query.data.items.map((user) => {
                  const restricted = isRestrictionActive(user);
                  return (
                    <tr key={user.id} className="border-b border-line/60 align-top last:border-0">
                      <td className="py-3 pr-3">
                        <p className="font-semibold text-ink">{[user.firstName, user.lastName].filter(Boolean).join(' ') || user.email || user.id}</p>
                        <p className="text-muted">{user.email}</p>
                        {user.phone && <p className="font-mono text-[11px] text-muted">{user.phone}</p>}
                      </td>
                      <td className="py-3 pr-3">
                        <p className="font-medium text-ink">{user.organisationName ?? 'Platform'}</p>
                        <p className="text-muted">{user.departmentName ?? (user.organisationSlug ?? '—')}</p>
                      </td>
                      <td className="py-3 pr-3">
                        {user.globalRole ? (
                          <select
                            className="input max-w-[160px] py-1 text-xs"
                            value={user.globalRole}
                            onChange={(event) => setRole.mutate({ id: user.id, globalRole: event.target.value })}
                          >
                            {ROLES.map((role) => <option key={role} value={role}>{role}</option>)}
                          </select>
                        ) : (
                          <span>{user.tenantRoles?.join(', ') || 'Tenant user'}</span>
                        )}
                      </td>
                      <td className="py-3 pr-3">
                        <Badge tone={userStatusTone(user.status)}>{user.status}</Badge>
                        {user.restrictedUntil && user.status === 'RESTRICTED' && (
                          <p className="mt-1 text-[10px] text-warning">Locked until {new Date(user.restrictedUntil).toLocaleString()}</p>
                        )}
                        {user.disabledUntil && user.status === 'DISABLED' && (
                          <p className="mt-1 text-[10px] text-danger">Until {new Date(user.disabledUntil).toLocaleDateString()}</p>
                        )}
                      </td>
                      <td className="py-3 pr-3">
                        <Badge tone={user.mfaEnabled ? 'success' : 'warning'}>{user.mfaEnabled ? 'Enrolled' : 'None'}</Badge>
                      </td>
                      <td className="py-3">
                        <div className="flex flex-wrap gap-1.5">
                          <Button variant="ghost" onClick={() => setModal({ type: 'details', userId: user.id })}>
                            <Eye size={13} /> View Details
                          </Button>
                          <Button variant="ghost" onClick={() => setModal({ type: 'activity', userId: user.id })}>
                            <Activity size={13} /> Activity
                          </Button>
                          {!user.globalRole && (
                            <>
                              {!restricted && (
                                <Button variant="secondary" onClick={() => { resetActionState(); setModal({ type: 'restrict', user }); }}>
                                  <Lock size={13} /> Restrict Access
                                </Button>
                              )}
                              {!restricted && user.status !== 'DISABLED' && user.status !== 'BLACKLISTED' && (
                                <Button variant="secondary" onClick={() => { resetActionState(); setModal({ type: 'disable', user }); }}>
                                  <ShieldOff size={13} /> Disable
                                </Button>
                              )}
                              {user.status !== 'BLACKLISTED' ? (
                                <Button variant="secondary" onClick={() => { resetActionState(); setModal({ type: 'blacklist', user }); }}>
                                  <Ban size={13} /> Blacklist
                                </Button>
                              ) : (
                                <Button variant="secondary" onClick={() => { resetActionState(); setModal({ type: 'unblacklist', user }); }}>
                                  <UserCheck size={13} /> Remove from Blacklist
                                </Button>
                              )}
                              {user.status !== 'ACTIVE' && user.status !== 'BLACKLISTED' && !restricted && (
                                <Button variant="secondary" onClick={() => { resetActionState(); setModal({ type: 'enable', user }); }}>
                                  <CheckCircle2 size={13} /> Enable
                                </Button>
                              )}
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <div className="mt-4">
              <Pagination page={query.data.page} pageSize={query.data.pageSize} total={query.data.total} onChange={setPage} />
            </div>
          </div>
        )}
      </Card>
    </div>
  );
}
