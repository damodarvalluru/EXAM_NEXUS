import type { ReactNode } from 'react';
import { AlertCircle, Inbox, RefreshCw } from 'lucide-react';
import type { ApiError } from '../../lib/api-client';
import { Button } from './Button';

export function PageHeader({
  title,
  subtitle,
  action,
}: {
  title: string;
  subtitle?: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-4">
      <div>
        <h1 className="text-3xl font-bold tracking-tight text-ink">{title}</h1>
        {subtitle && <p className="mt-1.5 max-w-2xl text-base leading-6 text-muted">{subtitle}</p>}
      </div>
      {action && <div className="flex shrink-0 items-center gap-2">{action}</div>}
    </div>
  );
}

export function ErrorBanner({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const message = error instanceof Error ? error.message : (error as ApiError)?.message ?? 'Request failed';
  return (
    <div className="flex items-start gap-3 rounded-lg border border-danger/25 bg-danger/10 p-4 text-base text-danger shadow-1">
      <span className="mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-md bg-danger/10">
        <AlertCircle size={16} />
      </span>
      <div className="flex-1">
        <p className="font-semibold">Unable to load live data</p>
        <p className="mt-1 text-xs leading-relaxed opacity-90">{message}</p>
      </div>
      {onRetry && (
        <Button variant="secondary" onClick={onRetry}>
          <RefreshCw size={14} /> Retry
        </Button>
      )}
    </div>
  );
}

export function EmptyState({ message }: { message: string }) {
  return (
    <div className="flex flex-col items-center gap-3 rounded-lg border border-dashed border-line bg-surface-2/40 py-12 text-center text-base text-muted">
      <span className="relative grid h-12 w-12 place-items-center rounded-lg bg-brand-soft text-brand">
        <Inbox size={22} />
        <svg className="seal-ring absolute inset-0 h-full w-full" viewBox="0 0 48 48" aria-hidden="true">
          <circle cx="24" cy="24" r="22" pathLength="100" />
        </svg>
      </span>
      <p className="max-w-sm leading-relaxed">{message}</p>
    </div>
  );
}

export function LoadingRows({ count = 4 }: { count?: number }) {
  return (
    <div className="space-y-2.5">
      {Array.from({ length: count }, (_, index) => (
        <div
          key={index}
          className="skeleton-shimmer h-11 rounded-lg"
        />
      ))}
    </div>
  );
}

export function Pagination({
  page,
  pageSize,
  total,
  onChange,
}: {
  page: number;
  pageSize: number;
  total: number;
  onChange: (page: number) => void;
}) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  return (
    <div className="flex items-center justify-between gap-3 border-t border-line pt-3 text-xs text-muted">
      <span>
        Page {page} of {pages} · {total} total
      </span>
      <div className="flex gap-2">
        <Button variant="secondary" disabled={page <= 1} onClick={() => onChange(page - 1)}>
          Previous
        </Button>
        <Button variant="secondary" disabled={page >= pages} onClick={() => onChange(page + 1)}>
          Next
        </Button>
      </div>
    </div>
  );
}

export function statusTone(status: string): 'neutral' | 'success' | 'warning' | 'danger' {
  if (['APPROVED', 'ACTIVE', 'CONNECTED', 'SUCCESS', 'VERIFIED', 'PUBLISHED', 'COMPLETED'].includes(status)) return 'success';
  if (['REJECTED', 'SUSPENDED', 'LOCKED', 'FAILED', 'DENIED', 'ERROR', 'DISABLED', 'BLACKLISTED', 'TERMINATED'].includes(status)) return 'danger';
  if (['SUBMITTED', 'UNDER_REVIEW', 'VERIFICATION_REQUIRED', 'PENDING_VERIFICATION', 'WARNING', 'RESTRICTED', 'RE_REGISTRATION_REQUIRED', 'IN_PROGRESS', 'REVISION'].includes(status)) return 'warning';
  return 'neutral';
}
