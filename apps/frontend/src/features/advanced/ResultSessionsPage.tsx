import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Copy, Clock, ShieldCheck, Ban } from 'lucide-react';
import type {
  StudentResultSessionListResponse,
  StudentResultSessionView,
} from '@examnexus/shared';
import { apiGet, apiPost } from '../../lib/api-client';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { EmptyState, LoadingRows, PageHeader } from '../../components/ui/DataState';
import { PasswordInput } from '../../components/ui/PasswordInput';
import { AdvancedErrorBanner, formatDate, Notice } from './common';

function formatCountdown(seconds: number): string {
  if (seconds <= 0) return '00:00';
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function ResultSessionsPage() {
  const queryClient = useQueryClient();
  const [title, setTitle] = useState('');
  const [durationMinutes, setDurationMinutes] = useState(30);
  const [password, setPassword] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const sessionsQuery = useQuery({
    queryKey: ['advanced', 'result-sessions'],
    queryFn: ({ signal }) =>
      apiGet<StudentResultSessionListResponse>('/advanced/result-sessions', { signal }),
    refetchInterval: 15_000,
  });

  const createMutation = useMutation({
    mutationFn: () =>
      apiPost<StudentResultSessionView>('/advanced/result-sessions', {
        title: title.trim(),
        durationMinutes: Number(durationMinutes),
        password,
      }),
    onSuccess: (created) => {
      setNotice(`Session "${created.title}" created and active for ${created.durationMinutes} minutes.`);
      setErrorMsg(null);
      setTitle('');
      setPassword('');
      void queryClient.invalidateQueries({ queryKey: ['advanced', 'result-sessions'] });
    },
    onError: (err) => {
      setErrorMsg(err instanceof Error ? err.message : 'Could not create session');
      setNotice(null);
    },
  });

  const revokeMutation = useMutation({
    mutationFn: (id: string) =>
      apiPost<StudentResultSessionView>(`/advanced/result-sessions/${encodeURIComponent(id)}/revoke`, {}),
    onSuccess: (revoked) => {
      setNotice(`Session "${revoked.title}" revoked immediately.`);
      setErrorMsg(null);
      void queryClient.invalidateQueries({ queryKey: ['advanced', 'result-sessions'] });
    },
    onError: (err) => {
      setErrorMsg(err instanceof Error ? err.message : 'Could not revoke session');
      setNotice(null);
    },
  });

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setErrorMsg(null);
    if (title.trim().length < 3) {
      setErrorMsg('Enter a session title of at least 3 characters.');
      return;
    }
    if (!Number.isInteger(Number(durationMinutes)) || Number(durationMinutes) < 1 || Number(durationMinutes) > 59) {
      setErrorMsg('Duration must be strictly below 60 minutes (1 to 59 minutes).');
      return;
    }
    if (password.trim().length < 8) {
      setErrorMsg('Common session password must be at least 8 characters.');
      return;
    }
    createMutation.mutate();
  };

  const copyLink = async (session: StudentResultSessionView) => {
    const url = `${window.location.origin}${session.accessPath}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopiedId(session.id);
      setTimeout(() => setCopiedId(null), 2000);
    } catch {
      setNotice(`Copy this link manually: ${url}`);
    }
  };

  if (sessionsQuery.isError) {
    return <AdvancedErrorBanner error={sessionsQuery.error} onRetry={() => void sessionsQuery.refetch()} />;
  }

  const data = sessionsQuery.data;
  const quotaExhausted = Boolean(data && data.quotaRemaining <= 0);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Student Result Access Sessions"
        subtitle="Create short-lived, password-protected sessions (max 59 minutes, 2 sessions per rolling 7 days) so students can securely review only their own records."
      />
      <Notice message={notice} />
      <Notice message={errorMsg} tone="danger" />

      <div className="grid gap-4 sm:grid-cols-3">
        <Card title="7-day quota used">
          <p className="font-display text-3xl font-bold tabular-nums text-ink">
            {data ? `${data.quotaUsedInLast7Days} / ${data.quotaLimitPer7Days}` : '—'}
          </p>
          <p className="mt-1 text-xs text-muted">Enforced server-side per rolling 7 days.</p>
        </Card>
        <Card title="Remaining quota">
          <p className="font-display text-3xl font-bold tabular-nums text-brand">
            {data ? data.quotaRemaining : '—'}
          </p>
          <p className="mt-1 text-xs text-muted">Sessions you can still create now.</p>
        </Card>
        <Card title="Max session duration">
          <p className="font-display text-3xl font-bold tabular-nums text-ink">
            {data ? `${data.maxDurationMinutes} min` : '59 min'}
          </p>
          <p className="mt-1 text-xs text-muted">Automatically expires when timer ends.</p>
        </Card>
      </div>

      <Card
        title="Create a new result-access session"
        subtitle="Only Organisation Administrators can create sessions. The common password is stored with Argon2id hashing and is never shown again."
      >
        <form onSubmit={handleSubmit} className="grid gap-4 md:grid-cols-3">
          <div>
            <label htmlFor="srs-title" className="mb-1 block text-xs font-medium text-ink">
              Session title
            </label>
            <input
              id="srs-title"
              className="input"
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              placeholder="e.g., Semester 4 Midterm Results"
              disabled={quotaExhausted || createMutation.isPending}
              required
            />
          </div>
          <div>
            <label htmlFor="srs-duration" className="mb-1 block text-xs font-medium text-ink">
              Duration (1–59 minutes)
            </label>
            <input
              id="srs-duration"
              type="number"
              min={1}
              max={59}
              step={1}
              className="input tabular-nums"
              value={durationMinutes}
              onChange={(event) => setDurationMinutes(Number(event.target.value))}
              disabled={quotaExhausted || createMutation.isPending}
              required
            />
          </div>
          <div>
            <label htmlFor="srs-password" className="mb-1 block text-xs font-medium text-ink">
              Common session password
            </label>
            <PasswordInput
              id="srs-password"
              className="input"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              placeholder="Minimum 8 characters"
              disabled={quotaExhausted || createMutation.isPending}
              autoComplete="new-password"
              required
            />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 md:col-span-3">
            <p className="flex items-center gap-1.5 text-xs text-muted">
              <ShieldCheck size={14} className="text-brand" />
              Students must enter BOTH their own login credentials AND this common session password.
            </p>
            <Button type="submit" disabled={quotaExhausted || createMutation.isPending}>
              {quotaExhausted
                ? '7-day quota reached (2/2)'
                : createMutation.isPending
                  ? 'Creating session…'
                  : 'Create session'}
            </Button>
          </div>
        </form>
      </Card>

      <Card title="Session history & active windows" subtitle="All creation and revocation actions are permanently audited.">
        {sessionsQuery.isLoading ? (
          <LoadingRows count={4} />
        ) : !data || data.sessions.length === 0 ? (
          <EmptyState message="No student result-access sessions have been created yet." />
        ) : (
          <div className="space-y-3">
            {data.sessions.map((session) => (
              <div
                key={session.id}
                className="flex flex-col gap-3 rounded-xl border border-line bg-surface-2 p-4 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="font-semibold text-ink">{session.title}</p>
                    <Badge
                      tone={
                        session.effectiveStatus === 'ACTIVE'
                          ? 'success'
                          : session.effectiveStatus === 'REVOKED'
                            ? 'danger'
                            : 'neutral'
                      }
                    >
                      {session.effectiveStatus}
                    </Badge>
                  </div>
                  <p className="flex flex-wrap items-center gap-3 text-xs text-muted">
                    <span className="inline-flex items-center gap-1">
                      <Clock size={12} /> {session.durationMinutes} min window
                    </span>
                    <span>Expires: {formatDate(session.expiresAt)}</span>
                    {session.effectiveStatus === 'ACTIVE' && (
                      <span className="font-mono font-semibold text-brand">
                        {formatCountdown(session.remainingSeconds)} remaining
                      </span>
                    )}
                  </p>
                  <p className="truncate font-mono text-[11px] text-muted">
                    {window.location.origin}
                    {session.accessPath}
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="secondary"
                    onClick={() => void copyLink(session)}
                    aria-label={`Copy link for ${session.title}`}
                  >
                    {copiedId === session.id ? <Check size={14} /> : <Copy size={14} />}
                    <span className="ml-1.5">{copiedId === session.id ? 'Copied' : 'Copy link'}</span>
                  </Button>
                  {session.effectiveStatus === 'ACTIVE' && (
                    <Button
                      variant="ghost"
                      disabled={revokeMutation.isPending}
                      onClick={() => revokeMutation.mutate(session.id)}
                    >
                      <Ban size={14} className="mr-1.5" />
                      Revoke
                    </Button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}
