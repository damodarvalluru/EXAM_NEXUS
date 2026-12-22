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
        <h1 className="text-2xl font-bold tracking-tight text-ink sm:text-[1.7rem]">{title}</h1>
        {subtitle && <p className="mt-1.5 max-w-2xl text-sm leading-6 text-muted">{subtitle}</p>}
      </div>
      {action && <div className="flex shrink-0 items-center gap-2">{action}</div>}
    </div>
  );
}

export function ErrorBanner({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const message = error instanceof Error ? error.message : (error as ApiError)?.message ?? 'Request failed';
  return (
    <div className="flex items-start gap-3 rounded-2xl border border-danger/25 bg-danger/[0.07] p-4 text-sm text-danger shadow-sm">
      <span className="mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-danger/10">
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
    <div className="flex flex-col items-center gap-3 rounded-2xl border border-dashed border-line/80 bg-surface-2/40 py-12 text-center text-sm text-muted">
      <span className="grid h-12 w-12 place-items-center rounded-2xl bg-brand/10 text-brand">
        <Inbox size={22} />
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
          className="h-11 animate-pulse rounded-xl bg-[linear-gradient(90deg,rgba(148,163,184,0.10),rgba(148,163,184,0.20),rgba(148,163,184,0.10))] bg-[length:200%_100%]"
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
