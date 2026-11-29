import type { ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { PlatformOverview } from '@examnexus/shared';
import {
  Activity,
  Building2,
  Clock3,
  FileCheck2,
  Gauge,
  KeyRound,
  PlugZap,
  Radio,
  ShieldAlert,
  Users,
} from 'lucide-react';
import { apiGet } from '../../lib/api-client';
import { Badge } from '../../components/ui/Badge';
import { Card } from '../../components/ui/Card';
import { ErrorBanner, LoadingRows, PageHeader } from '../../components/ui/DataState';
import { Skeleton } from '../../components/ui/Skeleton';

export function AdminOverviewPage() {
  const query = useQuery({
    queryKey: ['admin', 'overview'],
    queryFn: ({ signal }) => apiGet<PlatformOverview>('/admin/overview', { signal }),
  });

  if (query.isError) return <ErrorBanner error={query.error} onRetry={() => void query.refetch()} />;

  return (
    <div className="admin-dashboard-enter space-y-6">
      <PageHeader title="Platform overview" subtitle="Live counts computed from the database on every request." />
      {query.isLoading || !query.data ? <LoadingRows count={8} /> : <Overview data={query.data} />}
    </div>
  );
}

function Overview({ data }: { data: PlatformOverview }) {
  const metrics: Array<{ label: string; value: number; icon: ReactNode; tone: string }> = [
    { label: 'Organisations', value: data.organisations.total, icon: <Building2 size={18} />, tone: 'brand' },
    { label: 'Pending verification', value: data.organisations.pending, icon: <FileCheck2 size={18} />, tone: 'warning' },
    { label: 'Users', value: data.users.total, icon: <Users size={18} />, tone: 'brand' },
    { label: 'Super Admins', value: data.users.superAdmins, icon: <KeyRound size={18} />, tone: 'success' },
    { label: 'Examinations', value: data.examinations.total, icon: <Gauge size={18} />, tone: 'brand' },
    { label: 'Live exams', value: data.examinations.live, icon: <Radio size={18} />, tone: 'success' },
    { label: 'Integrations', value: data.integrations.total, icon: <PlugZap size={18} />, tone: 'brand' },
    { label: 'Auth events (24h)', value: data.authentication.last24Hours, icon: <Activity size={18} />, tone: 'warning' },
  ];
  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {metrics.map((metric, index) => (
          <article
            key={metric.label}
            className="admin-metric-card"
            style={{ animationDelay: `${index * 45}ms` }}
          >
            <div className="flex items-start justify-between gap-3">
              <p className="text-xs font-medium uppercase tracking-wide text-muted">{metric.label}</p>
              <span className={`admin-metric-icon admin-metric-icon-${metric.tone}`}>{metric.icon}</span>
            </div>
            <p className="mt-2 text-2xl font-semibold tabular-nums">{metric.value.toLocaleString()}</p>
          </article>
        ))}
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="admin-panel">
          <PanelTitle icon={<Building2 size={16} />} title="Organisations by status" />
          <Breakdown rows={data.organisations.byStatus} />
        </Card>
        <Card className="admin-panel">
          <PanelTitle icon={<ShieldAlert size={16} />} title="Authentication outcomes (24h)" />
          <Breakdown rows={data.authentication.byOutcome} />
        </Card>
      </div>
      <Card className="admin-panel">
        <PanelTitle icon={<Clock3 size={16} />} title="Operational signals" />
        <div className="grid gap-3 text-sm sm:grid-cols-3">
          <Signal label="Failed logins (24h)" value={data.authentication.failedLast24Hours} />
          <Signal label="Audit events (24h)" value={data.audit.last24Hours} />
          <Signal label="Exam attempts" value={data.examinations.attempts} />
        </div>
      </Card>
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

function Breakdown({ rows }: { rows: Array<{ status?: string; outcome?: string; count: number }> }) {
  if (!rows.length) return <p className="py-4 text-sm text-muted">No data recorded.</p>;
  return (
    <div className="space-y-2">
      {rows.map((row, index) => (
        <div key={`${row.status ?? row.outcome}-${index}`} className="flex items-center justify-between gap-3 text-sm">
          <Badge tone="neutral">{row.status ?? row.outcome}</Badge>
          <span className="font-medium tabular-nums">{row.count}</span>
        </div>
      ))}
    </div>
  );
}

function Signal({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-lg border border-line bg-surface-2 p-3">
      <p className="text-xs text-muted">{label}</p>
      <p className="mt-1 text-lg font-semibold tabular-nums">{value.toLocaleString()}</p>
    </div>
  );
}

export function AdminOverviewSkeleton() {
  return <Skeleton className="h-24 w-full" />;
}
