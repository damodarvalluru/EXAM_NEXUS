import type { ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  PERMISSIONS,
  type OrganisationReviewAlertView,
  type PlatformOverview,
} from '@examnexus/shared';
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  Building2,
  FileCheck2,
  Gauge,
  KeyRound,
  Radio,
  ShieldAlert,
  Users,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { hasPermission } from '../../components/auth/PermissionGate';
import { apiGet } from '../../lib/api-client';
import { Badge } from '../../components/ui/Badge';
import { Card } from '../../components/ui/Card';
import { ErrorBanner, LoadingRows, PageHeader } from '../../components/ui/DataState';
import { Skeleton } from '../../components/ui/Skeleton';
import { useAuth } from '../auth/AuthProvider';

export function AdminOverviewPage() {
  const { user } = useAuth();
  const canReadOrganisations = hasPermission(
    user?.permissions ?? [],
    PERMISSIONS.PLATFORM_ORGANISATIONS_READ,
  );
  const query = useQuery({
    queryKey: ['admin', 'overview'],
    queryFn: ({ signal }) => apiGet<PlatformOverview>('/admin/overview', { signal }),
  });
  const alerts = useQuery({
    queryKey: ['admin', 'organisation-alerts'],
    queryFn: ({ signal }) => apiGet<OrganisationReviewAlertView[]>('/admin/organisation-alerts', { signal }),
    enabled: canReadOrganisations,
  });

  if (query.isError) return <ErrorBanner error={query.error} onRetry={() => void query.refetch()} />;

  return (
    <div className="admin-dashboard-enter space-y-6">
      <PageHeader title="Platform overview" subtitle="Live counts computed from the database on every request. Click any card to open its management page." />
      {canReadOrganisations && (
        <Card className="admin-panel admin-alert-card overview-glow-card">
          <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <span className="grid h-8 w-8 place-items-center rounded-lg bg-warning/10 text-warning">
                  <AlertTriangle size={16} />
                </span>
                <h2 className="text-sm font-semibold tracking-wide text-ink">Organisation review alerts</h2>
              </div>
              <p className="mt-2 text-xs text-muted">
                Only organisations currently awaiting human review appear here. Approved organisations are removed immediately.
              </p>
            </div>
            {!alerts.isLoading && !alerts.isError && Boolean(alerts.data?.length) && (
              <Badge tone="warning">{alerts.data!.length} to review</Badge>
            )}
          </div>
          {alerts.isError ? (
            <ErrorBanner error={alerts.error} onRetry={() => void alerts.refetch()} />
          ) : alerts.isLoading ? (
            <LoadingRows count={2} />
          ) : (
            <AlertList items={alerts.data ?? []} />
          )}
        </Card>
      )}
      {query.isLoading || !query.data ? <LoadingRows count={7} /> : <Overview data={query.data} />}
    </div>
  );
}

function AlertList({ items }: { items: OrganisationReviewAlertView[] }) {
  if (items.length === 0) {
    return <p className="py-3 text-sm text-muted">No organisations currently require review.</p>;
  }
  return (
    <ul className="space-y-3">
      {items.map((alert) => {
        const failedChecks = alert.criteria.filter((criterion) => !criterion.passed).length;
        return (
          <li
            key={alert.id}
            className="flex flex-wrap items-center gap-3 rounded-lg border border-line bg-surface-2 p-3.5 transition hover:border-warning/45"
          >
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-warning/10 text-warning">
              <AlertTriangle size={16} />
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <span className="font-semibold text-ink">{alert.organisationName}</span>
                <Badge tone={alert.riskLevel === 'HIGH' ? 'danger' : 'warning'}>
                  {alert.riskLevel ?? 'UNKNOWN'} risk
                </Badge>
              </div>
              <p className="mt-1 text-xs text-muted">
                {alert.organisationStatus} · {alert.verificationStatus} · {failedChecks} unmet evidence checks ·{' '}
                {new Date(alert.createdAt).toLocaleString()}
              </p>
            </div>
            <Link className="admin-review-btn shrink-0" to={`/admin/organisations/${alert.organisationId}`}>
              Review <ArrowUpRight size={14} />
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

function Overview({ data }: { data: PlatformOverview }) {
  const metrics: Array<{ label: string; value: number; icon: ReactNode; tone: string; to: string }> = [
    { label: 'Organisations', value: data.organisations.total, icon: <Building2 size={18} />, tone: 'brand', to: '/admin/organisations' },
    { label: 'Pending verification', value: data.organisations.pending, icon: <FileCheck2 size={18} />, tone: 'warning', to: '/admin/verification' },
    { label: 'Users', value: data.users.total, icon: <Users size={18} />, tone: 'brand', to: '/admin/users' },
    { label: 'Super Admins', value: data.users.superAdmins, icon: <KeyRound size={18} />, tone: 'success', to: '/admin/users' },
    { label: 'Examinations', value: data.examinations.total, icon: <Gauge size={18} />, tone: 'brand', to: '/admin/reports' },
    { label: 'Live exams', value: data.examinations.live, icon: <Radio size={18} />, tone: 'success', to: '/admin/live-attempts' },
    { label: 'Auth events (24h)', value: data.authentication.last24Hours, icon: <Activity size={18} />, tone: 'warning', to: '/admin/auth-logs' },
  ];
  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {metrics.map((metric) => (
          <Link
            key={metric.label}
            to={metric.to}
            className="admin-metric-card overview-glow-card group block no-underline"
          >
            <svg className="seal-ring seal-ring--draw metric-seal" viewBox="0 0 32 32" aria-hidden="true">
              <circle cx="16" cy="16" r="14" pathLength="100" />
            </svg>
            <div className="flex items-start justify-between gap-3">
              <p className="text-xs font-medium uppercase tracking-wide text-muted">{metric.label}</p>
              <span className={`admin-metric-icon admin-metric-icon-${metric.tone}`}>{metric.icon}</span>
            </div>
            <div className="mt-2 flex items-end justify-between">
              <p className="text-2xl font-semibold tabular-nums text-ink">{metric.value.toLocaleString()}</p>
              <ArrowUpRight size={15} className="text-muted transition duration-2 ease-expo group-hover:-translate-y-0.5 group-hover:translate-x-0.5 group-hover:text-brand" />
            </div>
          </Link>
        ))}
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="admin-panel overview-glow-card">
          <PanelTitle icon={<Building2 size={16} />} title="Organisations by status" />
          <Breakdown rows={data.organisations.byStatus} linkBase="/admin/organisations" />
        </Card>
        <Card className="admin-panel overview-glow-card">
          <PanelTitle icon={<ShieldAlert size={16} />} title="Authentication outcomes (24h)" />
          <Breakdown rows={data.authentication.byOutcome} linkBase="/admin/auth-logs" />
        </Card>
      </div>
    </>
  );
}

function PanelTitle({ icon, title }: { icon: ReactNode; title: string }) {
  return (
    <div className="mb-4 flex items-center gap-2">
      <span className="grid h-8 w-8 place-items-center rounded-lg bg-brand/10 text-brand">{icon}</span>
      <h2 className="text-sm font-semibold tracking-wide text-ink">{title}</h2>
    </div>
  );
}

function Breakdown({ rows, linkBase }: { rows: Array<{ status?: string; outcome?: string; count: number }>; linkBase: string }) {
  if (!rows.length) return <p className="py-4 text-sm text-muted">No data recorded.</p>;
  return (
    <div className="space-y-2">
      {rows.map((row, index) => (
        <Link
          key={`${row.status ?? row.outcome}-${index}`}
          to={linkBase}
          className="flex items-center justify-between gap-3 rounded-lg px-2 py-1.5 text-sm no-underline transition hover:bg-surface-2"
        >
          <Badge tone="neutral">{row.status ?? row.outcome}</Badge>
          <span className="font-medium tabular-nums text-ink">{row.count}</span>
        </Link>
      ))}
    </div>
  );
}

export function AdminOverviewSkeleton() {
  return <Skeleton className="h-24 w-full" />;
}
