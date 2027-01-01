import { useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  PERMISSIONS,
  type AuditLogView,
  type OrganisationDetail,
  type OrganisationView,
  type ReviewDecision,
} from '@examnexus/shared';
import { AlertTriangle, CheckCircle2, Download, ExternalLink, RotateCcw, ShieldAlert } from 'lucide-react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { hasPermission } from '../../components/auth/PermissionGate';
import { ApiError, apiDownload, apiGet, apiPost } from '../../lib/api-client';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { CodeBoxInput } from '../../components/ui/CodeBoxInput';
import { EmptyState, ErrorBanner, LoadingRows, PageHeader, Pagination, statusTone } from '../../components/ui/DataState';
import { PasswordInput } from '../../components/ui/PasswordInput';
import { useAuth } from '../auth/AuthProvider';

interface Paged<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

interface ReviewInput {
  decision: ReviewDecision;
  reason?: string;
  suspendedUntil?: string;
}

interface RestrictionSummary {
  label: string;
  tone: 'success' | 'warning' | 'danger';
  detail: string;
}

const STATUSES = [
  'SUBMITTED',
  'UNDER_REVIEW',
  'VERIFICATION_REQUIRED',
  'APPROVED',
  'REJECTED',
  'SUSPENDED',
  'DISABLED',
  'BLACKLISTED',
  'RE_REGISTRATION_REQUIRED',
];
const DECISIONS: ReviewDecision[] = [
  'APPROVE',
  'REQUEST_INFO',
  'REJECT',
  'SUSPEND',
  'REACTIVATE',
  'RE_REGISTER',
  'DISABLE',
  'BLACKLIST',
];

function formatDuration(milliseconds: number): string {
  const minutes = Math.max(0, Math.round(milliseconds / 60_000));
  const days = Math.floor(minutes / 1_440);
  const hours = Math.floor((minutes % 1_440) / 60);
  const remainder = minutes % 60;
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${remainder}m`;
  return `${remainder}m`;
}

function restrictionSummary(organisation: OrganisationView): RestrictionSummary {
  if (organisation.status !== 'SUSPENDED') {
    return { label: 'No active restriction', tone: 'success', detail: 'Organisation access is not suspended.' };
  }
  if (!organisation.suspendedUntil) {
    return {
      label: 'Restriction active',
      tone: 'warning',
      detail: 'No end time was recorded for this restriction.',
    };
  }
  const end = new Date(organisation.suspendedUntil);
  if (!Number.isFinite(end.getTime())) {
    return { label: 'Restriction active', tone: 'warning', detail: 'Recorded end time could not be displayed.' };
  }
  const overdue = end.getTime() <= Date.now();
  const duration = organisation.suspendedAt
    ? formatDuration(end.getTime() - new Date(organisation.suspendedAt).getTime())
    : 'not recorded';
  return {
    label: overdue ? 'Review overdue' : 'Temporary restriction active',
    tone: overdue ? 'danger' : 'warning',
    detail: `${end.toLocaleString()} · recorded duration ${duration}`,
  };
}

export function AdminOrganisationsPage({ verificationOnly = false }: { verificationOnly?: boolean }) {
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const query = useQuery({
    queryKey: ['admin', 'organisations', page, search, status],
    queryFn: ({ signal }) => {
      const params = new URLSearchParams({ page: String(page), pageSize: '20' });
      if (search) params.set('search', search);
      if (status) params.set('status', status);
      return apiGet<Paged<OrganisationView>>(`/organisations?${params.toString()}`, { signal });
    },
  });

  return (
    <div className="space-y-5">
      <PageHeader
        title={verificationOnly ? 'Organisation verification queue' : 'Organisation management'}
        subtitle="Live organisation records and verification state from the platform database."
      />
      <Card>
        <div className="mb-4 flex flex-wrap gap-3">
          <input
            className="input max-w-xs"
            placeholder="Search name, slug, email or registration number"
            value={search}
            onChange={(event) => { setSearch(event.target.value); setPage(1); }}
          />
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
          <EmptyState message="No organisations match these filters." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-line text-xs uppercase tracking-wide text-muted">
                  <th className="py-2">Organisation</th>
                  <th className="py-2">Official email</th>
                  <th className="py-2">Status</th>
                  <th className="py-2">Submitted</th>
                  <th className="py-2" />
                </tr>
              </thead>
              <tbody>
                {query.data.items.map((organisation) => (
                  <tr key={organisation.id} className="border-b border-line/60 last:border-0">
                    <td className="py-3">
                      <p className="font-medium">{organisation.name}</p>
                      <p className="text-xs text-muted">{organisation.slug}</p>
                    </td>
                    <td className="py-3 text-muted">{organisation.officialEmail}</td>
                    <td className="py-3">
                      <Badge tone={statusTone(organisation.status)}>{organisation.status}</Badge>
                      {organisation.status === 'SUSPENDED' && organisation.suspendedUntil && (
                        <p className="mt-1 text-[11px] text-muted">
                          Until {new Date(organisation.suspendedUntil).toLocaleString()}
                        </p>
                      )}
                    </td>
                    <td className="py-3 text-xs text-muted">
                      {organisation.verificationSubmittedAt ? new Date(organisation.verificationSubmittedAt).toLocaleString() : '—'}
                    </td>
                    <td className="py-3 text-right">
                      <Link className="inline-flex items-center gap-1 text-xs text-brand no-underline" to={`/admin/organisations/${organisation.id}`}>
                        Review <ExternalLink size={13} />
                      </Link>
                    </td>
                  </tr>
                ))}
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

export function AdminOrganisationDetailPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const { user, stepUp } = useAuth();
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: ['admin', 'organisation', id],
    queryFn: ({ signal }) => apiGet<OrganisationDetail>(`/organisations/${id}`, { signal }),
    enabled: Boolean(id),
  });
  const canReadAudit = hasPermission(user?.permissions ?? [], PERMISSIONS.PLATFORM_AUDIT_READ);
  const audit = useQuery({
    queryKey: ['admin', 'organisation-audit', id],
    queryFn: ({ signal }) =>
      apiGet<Paged<AuditLogView>>(`/admin/audit-logs?tenantId=${encodeURIComponent(id)}&pageSize=10`, { signal }),
    enabled: canReadAudit && Boolean(id),
  });
  const [decision, setDecision] = useState<ReviewDecision>('APPROVE');
  const [reason, setReason] = useState('');
  const [restrictionEnd, setRestrictionEnd] = useState('');
  const [pendingReview, setPendingReview] = useState<ReviewInput | null>(null);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [downloadingKey, setDownloadingKey] = useState<string | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [confirmedSlug, setConfirmedSlug] = useState('');
  const [backupReference, setBackupReference] = useState('');
  const [backupVerified, setBackupVerified] = useState(false);
  const [confirmationPhrase, setConfirmationPhrase] = useState('');
  const [stepUpInput, setStepUpInput] = useState({ password: '', pin: '', code: '' });
  const [stepUpAt, setStepUpAt] = useState<number | null>(null);
  const latestVerification = query.data?.verifications[0];
  const manualApproval =
    decision === 'APPROVE' && Boolean(latestVerification?.manualReviewRequired);
  const requiresReason =
    decision === 'SUSPEND' ||
    decision === 'REACTIVATE' ||
    decision === 'DISABLE' ||
    decision === 'BLACKLIST' ||
    decision === 'RE_REGISTER' ||
    manualApproval;
  const stepUpValid = stepUpAt !== null && Date.now() - stepUpAt < 10 * 60_000;
  const canManageOrganisation = hasPermission(
    user?.permissions ?? [],
    PERMISSIONS.PLATFORM_ORGANISATIONS_MANAGE,
  );
  const deletionStatus = useQuery({
    queryKey: ['admin', 'organisation-deletion-status', id],
    queryFn: ({ signal }) =>
      apiGet<{
        deletionJobId: string;
        status: string;
        attemptCount: number;
        lastError: string | null;
        requestedAt: string;
        updatedAt: string;
        completedAt: string | null;
      } | null>(`/organisations/${id}/deletion-status`, { signal }),
    enabled: canManageOrganisation && Boolean(id),
  });

  const review = useMutation({
    mutationFn: (input: ReviewInput) =>
      apiPost(`/organisations/${id}/review`, {
        decision: input.decision,
        ...(input.reason ? { reason: input.reason } : {}),
        ...(input.suspendedUntil ? { suspendedUntil: input.suspendedUntil } : {}),
      }),
    onSuccess: async () => {
      setReviewError(null);
      setReason('');
      setRestrictionEnd('');
      setPendingReview(null);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['admin', 'organisation', id] }),
        queryClient.invalidateQueries({ queryKey: ['admin', 'organisations'] }),
        queryClient.invalidateQueries({ queryKey: ['admin', 'overview'] }),
        queryClient.invalidateQueries({ queryKey: ['admin', 'organisation-alerts'] }),
        queryClient.invalidateQueries({ queryKey: ['admin', 'organisation-audit', id] }),
      ]);
    },
    onError: (error) => setReviewError(error instanceof Error ? error.message : 'Review failed'),
  });

  const permanentDeletion = useMutation({
    mutationFn: () =>
      apiPost<{ deletionJobId: string; status: 'COMPLETED' }>(
        `/organisations/${id}/permanent-delete`,
        {
          confirmedSlug,
          backupReference,
          backupVerified,
          confirmationPhrase,
        },
      ),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['admin', 'organisations'] }),
        queryClient.invalidateQueries({ queryKey: ['admin', 'overview'] }),
      ]);
      navigate('/admin/organisations', { replace: true });
    },
    onError: (error) => {
      if (error instanceof ApiError && error.code === 'STEP_UP_REQUIRED') {
        setStepUpAt(null);
      }
    },
    onSettled: async () => {
      await queryClient.invalidateQueries({
        queryKey: ['admin', 'organisation-deletion-status', id],
      });
    },
  });
  const verifyDeletionStepUp = useMutation({
    mutationFn: () => stepUp(stepUpInput),
    onSuccess: () => {
      setStepUpAt(Date.now());
      setStepUpInput({ password: '', pin: '', code: '' });
    },
  });

  const prepareReview = (override?: ReviewDecision) => {
    const target = override ?? decision;
    setReviewError(null);
    if (
      requiresReason ||
      target === 'SUSPEND' ||
      target === 'REACTIVATE' ||
      target === 'DISABLE' ||
      target === 'BLACKLIST' ||
      target === 'RE_REGISTER'
    ) {
      if (!reason.trim()) {
        setReviewError('Record a reviewer reason before changing this organisation’s status.');
        return;
      }
    }
    let suspendedUntil: string | undefined;
    if (target === 'SUSPEND') {
      const end = restrictionEnd ? new Date(restrictionEnd) : null;
      if (!end || !Number.isFinite(end.getTime()) || end.getTime() <= Date.now()) {
        setReviewError('Choose a future end time for the temporary restriction.');
        return;
      }
      suspendedUntil = end.toISOString();
    }
    const input: ReviewInput = {
      decision: target,
      reason: reason.trim() || undefined,
      suspendedUntil,
    };
    if (override) setDecision(target);
    if (
      target === 'SUSPEND' ||
      target === 'REACTIVATE' ||
      target === 'DISABLE' ||
      target === 'BLACKLIST' ||
      target === 'RE_REGISTER'
    ) {
      setPendingReview(input);
      return;
    }
    review.mutate(input);
  };

  const download = async (key: string) => {
    setDownloadingKey(key);
    setDownloadError(null);
    try {
      const blob = await apiDownload(`/organisations/${id}/document?key=${encodeURIComponent(key)}`);
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = key.split('/').pop() ?? 'document';
      anchor.click();
      URL.revokeObjectURL(url);
    } catch (cause) {
      setDownloadError(cause instanceof Error ? cause.message : 'Document download failed');
    } finally {
      setDownloadingKey(null);
    }
  };

  if (query.isError) return <ErrorBanner error={query.error} onRetry={() => void query.refetch()} />;
  if (query.isLoading || !query.data) return <LoadingRows count={6} />;
  const organisation = query.data;
  const restriction = restrictionSummary(organisation);

  return (
    <div className="space-y-5">
      <PageHeader
        title={organisation.name}
        subtitle={`${organisation.slug} · ${organisation.officialEmail}`}
      />
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Registration">
          <dl className="grid grid-cols-2 gap-3 text-sm">
            <Detail
              label="Status"
              value={<Badge tone={statusTone(organisation.status)}>{organisation.status}</Badge>}
            />
            <Detail
              label="Restriction"
              value={<Badge tone={restriction.tone}>{restriction.label}</Badge>}
            />
            <Detail
              label="Restriction end / duration"
              value={<span className="text-xs">{restriction.detail}</span>}
            />
            <Detail label="Registration number" value={organisation.registrationNumber ?? '—'} />
            <Detail label="Phone" value={organisation.contactPhone ?? '—'} />
            <Detail label="Website" value={organisation.website ?? '—'} />
            <Detail label="Users" value={String(organisation.counts.users)} />
            <Detail label="Candidates" value={String(organisation.counts.candidates)} />
            <Detail label="Examinations" value={String(organisation.counts.examinations)} />
            <Detail label="Integrations" value={String(organisation.counts.integrations)} />
          </dl>
        </Card>
        <Card
          title="Review decision"
          subtitle="Records the reviewer, decision, reason and risk in the verification history."
        >
          <div className="space-y-3">
            {latestVerification?.manualReviewRequired && (
              <p className="rounded-lg border border-warning/30 bg-warning/10 p-3 text-xs text-warning">
                Manual review required · {latestVerification.riskLevel ?? 'UNKNOWN'} risk. A
                recorded reason is required to approve.
              </p>
            )}
            <select
              aria-label="Review decision"
              className="input"
              value={decision}
              onChange={(event) => {
                setDecision(event.target.value as ReviewDecision);
                setPendingReview(null);
                setReviewError(null);
              }}
            >
              {DECISIONS.map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
            {decision === 'SUSPEND' && (
              <div className="rounded-xl border border-warning/30 bg-warning/5 p-3">
                <label className="block text-xs font-medium text-ink" htmlFor="restriction-end">
                  Restriction ends at
                </label>
                <input
                  id="restriction-end"
                  className="input mt-2"
                  type="datetime-local"
                  value={restrictionEnd}
                  onChange={(event) => setRestrictionEnd(event.target.value)}
                />
                <p className="mt-2 text-xs text-muted">
                  A future end time is required. Reaching it does not restore access automatically;
                  an authorized administrator must reinstate the organisation manually.
                </p>
              </div>
            )}
            <textarea
              aria-label="Reviewer reason"
              className="input min-h-24"
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder={requiresReason ? 'Reviewer reason (required)' : 'Reason (optional)'}
            />
            {reviewError && (
              <p role="alert" className="text-xs text-danger">
                {reviewError}
              </p>
            )}
            {pendingReview ? (
              <div
                role="alertdialog"
                aria-label="Confirm restriction decision"
                className="admin-confirm-panel"
              >
                <div className="flex items-start gap-2">
                  {pendingReview.decision === 'SUSPEND' ? (
                    <ShieldAlert className="mt-0.5 shrink-0 text-warning" size={16} />
                  ) : (
                    <CheckCircle2 className="mt-0.5 shrink-0 text-success" size={16} />
                  )}
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-ink">
                      {pendingReview.decision === 'SUSPEND'
                        ? 'Confirm temporary restriction'
                        : pendingReview.decision === 'DISABLE'
                          ? 'Confirm organisation disablement'
                          : pendingReview.decision === 'BLACKLIST'
                            ? 'Confirm organisation blacklist'
                            : pendingReview.decision === 'RE_REGISTER'
                              ? 'Confirm re-registration requirement'
                              : 'Confirm manual reinstatement'}
                    </p>
                    <p className="mt-1 text-xs text-muted">
                      {pendingReview.decision === 'SUSPEND'
                        ? `Status becomes SUSPENDED until ${pendingReview.suspendedUntil ? new Date(pendingReview.suspendedUntil).toLocaleString() : '—'}. All organisation sessions will be revoked.`
                        : pendingReview.decision === 'DISABLE'
                          ? 'Status becomes DISABLED. All organisation admin and staff accounts lose access; all data is preserved.'
                          : pendingReview.decision === 'BLACKLIST'
                            ? 'Status becomes BLACKLISTED. All organisation admin and staff accounts lose access until reinstated by the app admin.'
                            : pendingReview.decision === 'RE_REGISTER'
                              ? 'Status becomes RE_REGISTRATION_REQUIRED. Organisation must re-register; existing sessions are revoked.'
                              : 'Status becomes APPROVED and organisation access is restored (individual user restrictions remain unaffected).'}
                    </p>
                    <p className="mt-1 text-xs text-muted">Reason: {pendingReview.reason}</p>
                  </div>
                </div>
                <div className="mt-3 flex flex-wrap gap-2">
                  <Button onClick={() => review.mutate(pendingReview)} disabled={review.isPending}>
                    {review.isPending
                      ? 'Saving…'
                      : pendingReview.decision === 'SUSPEND'
                        ? 'Confirm restriction'
                        : 'Confirm reinstatement'}
                  </Button>
                  <Button
                    variant="secondary"
                    onClick={() => setPendingReview(null)}
                    disabled={review.isPending}
                  >
                    Cancel
                  </Button>
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap gap-2">
                <Button onClick={() => prepareReview()} disabled={review.isPending}>
                  {review.isPending ? 'Saving…' : 'Submit decision'}
                </Button>
                {organisation.status === 'SUSPENDED' && (
                  <Button
                    variant="secondary"
                    onClick={() => prepareReview('REACTIVATE')}
                    disabled={review.isPending}
                  >
                    <RotateCcw size={14} /> Reinstate organisation
                  </Button>
                )}
              </div>
            )}
          </div>
        </Card>
      </div>
      <Card title="Verification history">
        {downloadError && <p className="mb-3 text-xs text-danger">{downloadError}</p>}
        {organisation.verifications.length === 0 ? (
          <EmptyState message="No verification submissions recorded." />
        ) : (
          <div className="space-y-4">
            {organisation.verifications.map((verification) => (
              <div key={verification.id} className="rounded-lg border border-line p-3">
                <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                  <span className="font-medium">{verification.stage}</span>
                  <span className="flex flex-wrap items-center gap-2">
                    {verification.riskLevel && (
                      <Badge tone="neutral">{verification.riskLevel} risk</Badge>
                    )}
                    {verification.manualReviewRequired && (
                      <Badge tone="warning">Manual review</Badge>
                    )}
                    <Badge tone={statusTone(verification.status)}>{verification.status}</Badge>
                  </span>
                </div>
                {verification.decision && (
                  <p className="mt-2 text-xs text-muted">
                    Decision: {verification.decision} · Source: {verification.decisionSource ?? '—'}{' '}
                    · Reviewer: {verification.reviewerId ?? '—'} ·{' '}
                    {verification.reviewedAt
                      ? new Date(verification.reviewedAt).toLocaleString()
                      : '—'}
                  </p>
                )}
                {(verification.reason ?? verification.notes) && (
                  <p className="mt-2 text-xs text-muted">
                    {verification.reason ?? verification.notes}
                  </p>
                )}
                {verification.criteria.length > 0 && (
                  <details className="mt-2 text-xs text-muted">
                    <summary className="cursor-pointer">
                      Decision criteria (
                      {verification.criteria.filter((criterion) => criterion.passed).length}/
                      {verification.criteria.length} passed)
                    </summary>
                    <ul className="mt-2 space-y-1">
                      {verification.criteria.map((criterion) => (
                        <li key={criterion.key}>
                          {criterion.passed ? '✓' : '✗'} {criterion.detail}
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
                {verification.documentKeys.length > 0 && (
                  <div className="mt-3 space-y-1">
                    {verification.documentKeys.map((key) => (
                      <button
                        key={key}
                        type="button"
                        onClick={() => void download(key)}
                        disabled={downloadingKey === key}
                        className="flex items-center gap-2 text-xs text-brand underline disabled:cursor-wait disabled:text-muted"
                      >
                        <Download size={13} />{' '}
                        {downloadingKey === key ? `Downloading ${key}…` : key}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </Card>
      {canManageOrganisation &&
        !['REJECTED', 'BLACKLISTED', 'DISABLED', 'RE_REGISTRATION_REQUIRED'].includes(organisation.status) && (
        <Card
          title="Permanent organisation deletion"
          subtitle="Reject, disable, blacklist, or mark the organisation for re-registration first to unlock irreversible deletion."
        >
          <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-muted">
            <p>
              To permanently remove all users, examinations, questions, results, evaluations, and monitoring logs for{' '}
              <strong className="text-ink">{organisation.name}</strong>, submit a <strong className="text-ink">REJECT</strong> review decision above first.
            </p>
            <Button
              variant="secondary"
              onClick={() => {
                setDecision('REJECT');
                setPendingReview(null);
                setReviewError(null);
              }}
            >
              Prepare rejection
            </Button>
          </div>
        </Card>
      )}
      {canManageOrganisation &&
        ['REJECTED', 'BLACKLISTED', 'DISABLED', 'RE_REGISTRATION_REQUIRED'].includes(organisation.status) && (
        <Card
          title="Permanently delete organisation"
          subtitle="Irreversibly removes this organisation and its tenant data. This action requires recent step-up authentication."
        >
          <div className="space-y-3">
            {deletionStatus.isError ? (
              <ErrorBanner
                error={deletionStatus.error}
                onRetry={() => void deletionStatus.refetch()}
              />
            ) : (
              deletionStatus.data && (
                <div className="rounded-lg border border-line p-3 text-xs">
                  <p className="font-medium text-ink">
                    Deletion {deletionStatus.data.status.toLowerCase()} · attempt{' '}
                    {deletionStatus.data.attemptCount}
                  </p>
                  <p className="mt-1 break-all font-mono text-muted">
                    Job {deletionStatus.data.deletionJobId}
                  </p>
                  {deletionStatus.data.lastError && (
                    <p className="mt-1 text-danger">{deletionStatus.data.lastError}</p>
                  )}
                </div>
              )
            )}
            <p className="rounded-lg border border-danger/30 bg-danger/10 p-3 text-xs text-danger">
              This action cannot be undone. Create and verify a restorable database backup first.
              The backup reference is recorded for audit purposes; ExamNexus does not create or
              verify that backup.
            </p>
            <label className="block text-xs font-medium text-ink" htmlFor="delete-org-slug">
              Type the organisation slug: {organisation.slug}
            </label>
            <input
              id="delete-org-slug"
              className="input"
              autoComplete="off"
              value={confirmedSlug}
              onChange={(event) => setConfirmedSlug(event.target.value)}
            />
            <label className="block text-xs font-medium text-ink" htmlFor="delete-backup-reference">
              Verified backup reference
            </label>
            <input
              id="delete-backup-reference"
              className="input"
              autoComplete="off"
              value={backupReference}
              onChange={(event) => setBackupReference(event.target.value)}
              placeholder="Backup identifier or approved storage reference"
            />
            <label className="flex items-start gap-2 text-xs text-muted">
              <input
                type="checkbox"
                checked={backupVerified}
                onChange={(event) => setBackupVerified(event.target.checked)}
              />
              I verified that this backup can be restored.
            </label>
            <label
              className="block text-xs font-medium text-ink"
              htmlFor="delete-confirmation-phrase"
            >
              Type PERMANENTLY DELETE to continue
            </label>
            <input
              id="delete-confirmation-phrase"
              className="input"
              autoComplete="off"
              value={confirmationPhrase}
              onChange={(event) => setConfirmationPhrase(event.target.value)}
            />
            <div className="rounded-lg border border-line p-3">
              <p className="text-xs font-medium text-ink">Verify step-up authentication</p>
              <div className="mt-2 grid gap-2 sm:grid-cols-3">
                <PasswordInput
                  toggleLabel="step-up password"
                  autoComplete="current-password"
                  aria-label="Step-up password"
                  placeholder="Password"
                  value={stepUpInput.password}
                  onChange={(event) =>
                    setStepUpInput({ ...stepUpInput, password: event.target.value, pin: '' })
                  }
                />
                <PasswordInput
                  toggleLabel="Super Admin PIN"
                  inputMode="numeric"
                  autoComplete="off"
                  aria-label="Super Admin PIN"
                  placeholder="Super Admin PIN"
                  value={stepUpInput.pin}
                  onChange={(event) =>
                    setStepUpInput({ ...stepUpInput, pin: event.target.value, password: '' })
                  }
                />
                <div className="sm:col-span-3">
                  <CodeBoxInput
                    length={6}
                    variant="mfa"
                    idPrefix="org-delete-mfa"
                    label="Step-up 6-digit authenticator code"
                    value={stepUpInput.code}
                    onChange={(next) =>
                      setStepUpInput({
                        ...stepUpInput,
                        code: next,
                      })
                    }
                    disabled={verifyDeletionStepUp.isPending}
                    autoFocus={false}
                  />
                </div>
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <Button
                  variant="secondary"
                  disabled={
                    verifyDeletionStepUp.isPending ||
                    (!stepUpInput.password && !stepUpInput.pin && !stepUpInput.code)
                  }
                  onClick={() => verifyDeletionStepUp.mutate()}
                >
                  {verifyDeletionStepUp.isPending ? 'Verifying…' : 'Verify'}
                </Button>
                <span className="text-xs text-muted">
                  {stepUpValid
                    ? 'Verified for up to 10 minutes.'
                    : 'Required immediately before deletion.'}
                </span>
              </div>
              {verifyDeletionStepUp.error && (
                <p role="alert" className="mt-2 text-xs text-danger">
                  {verifyDeletionStepUp.error.message}
                </p>
              )}
            </div>
            {permanentDeletion.error && (
              <ErrorBanner
                error={permanentDeletion.error}
                onRetry={() => permanentDeletion.mutate()}
              />
            )}
            <Button
              variant="secondary"
              className="border-danger/40 text-danger hover:border-danger/60 hover:bg-danger/5"
              disabled={
                permanentDeletion.isPending ||
                confirmedSlug !== organisation.slug ||
                backupReference.trim().length < 4 ||
                !backupVerified ||
                confirmationPhrase !== 'PERMANENTLY DELETE' ||
                !stepUpValid
              }
              onClick={() => permanentDeletion.mutate()}
            >
              {permanentDeletion.isPending ? 'Deleting organisation…' : 'Permanently delete'}
            </Button>
          </div>
        </Card>
      )}
      {canManageOrganisation && (
        <Card title="Organisation status history" subtitle="Separate lifecycle history maintained independently of individual user restrictions.">
          {!organisation.statusHistory?.length ? (
            <EmptyState message="No organisation status transitions recorded yet." />
          ) : (
            <ul className="space-y-2 text-xs">
              {organisation.statusHistory.map((entry) => (
                <li key={entry.id} className="rounded-lg border border-line bg-surface-2/60 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-ink">
                      {entry.decision} ({entry.previousStatus ?? '—'} → {entry.newStatus})
                    </span>
                    <span className="text-muted">{new Date(entry.createdAt).toLocaleString()}</span>
                  </div>
                  {entry.reason && <p className="mt-1 text-muted">Reason: {entry.reason}</p>}
                  {entry.actorEmail && <p className="mt-0.5 text-[11px] text-muted">By: {entry.actorEmail}</p>}
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}
      {canReadAudit && (
        <Card
          title="Restriction audit history"
          subtitle="Authoritative review actions for this organisation, newest first."
        >
          {audit.isError ? (
            <ErrorBanner error={audit.error} onRetry={() => void audit.refetch()} />
          ) : audit.isLoading || !audit.data ? (
            <LoadingRows count={3} />
          ) : audit.data.items.length === 0 ? (
            <EmptyState message="No audit events recorded for this organisation." />
          ) : (
            <ul className="space-y-2">
              {audit.data.items.map((event) => (
                <li
                  key={event.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line p-3 text-xs"
                >
                  <span className="min-w-0">
                    <span className="font-mono text-ink">{event.action}</span>
                    <span className="ml-2 text-muted">{event.actorEmail ?? 'system'}</span>
                  </span>
                  <span className="flex flex-wrap items-center gap-2 text-muted">
                    <Badge tone={statusTone(event.outcome)}>{event.outcome}</Badge>
                    {new Date(event.createdAt).toLocaleString()}
                  </span>
                </li>
              ))}
            </ul>
          )}
          <Link
            className="mt-4 inline-flex items-center gap-1 text-xs text-brand no-underline"
            to={`/admin/audit-logs?tenantId=${encodeURIComponent(id)}`}
          >
            Open full audit log <ExternalLink size={13} />
          </Link>
        </Card>
      )}
      {restriction.tone === 'danger' && (
        <p className="flex items-center gap-2 rounded-xl border border-danger/30 bg-danger/10 p-3 text-xs text-danger">
          <AlertTriangle size={14} /> The recorded restriction window has ended. Review and
          reinstate manually if access should be restored.
        </p>
      )}
    </div>
  );
}

function Detail({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-muted">{label}</dt>
      <dd className="mt-0.5">{value}</dd>
    </div>
  );
}
