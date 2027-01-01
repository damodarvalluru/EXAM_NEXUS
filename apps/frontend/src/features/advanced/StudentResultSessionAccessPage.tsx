import { useEffect, useState, type FormEvent } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useParams } from 'react-router-dom';
import { Award, Clock, History, LockKeyhole, ShieldCheck, User } from 'lucide-react';
import type {
  StudentResultSessionEffectiveStatus,
  StudentResultSessionPortalView,
  StudentResultSessionVerifyResponse,
} from '@examnexus/shared';
import { apiGet, publicGet, publicPost } from '../../lib/api-client';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { EmptyState, LoadingRows, PageHeader } from '../../components/ui/DataState';
import { PasswordInput } from '../../components/ui/PasswordInput';
import { formatDate, Notice } from './common';

interface PublicSessionInfo {
  id: string;
  title: string;
  organisationName: string;
  effectiveStatus: StudentResultSessionEffectiveStatus;
  expiresAt: string;
  remainingSeconds: number;
}

export function StudentResultSessionAccessPage() {
  const { sessionId = '' } = useParams();
  const [identifier, setIdentifier] = useState('');
  const [studentPassword, setStudentPassword] = useState('');
  const [sessionPassword, setSessionPassword] = useState('');
  const [scopedToken, setScopedToken] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [remaining, setRemaining] = useState<number>(0);

  const infoQuery = useQuery({
    queryKey: ['public', 'result-session-info', sessionId],
    queryFn: ({ signal }) =>
      publicGet<PublicSessionInfo>(`/public/result-sessions/${encodeURIComponent(sessionId)}`, { signal }),
    enabled: Boolean(sessionId),
    retry: false,
  });

  const portalQuery = useQuery({
    queryKey: ['public', 'result-session-portal', scopedToken],
    queryFn: ({ signal }) =>
      apiGet<StudentResultSessionPortalView>('/public/result-sessions/me', {
        signal,
        skipRefresh: true,
        headers: { Authorization: `Bearer ${scopedToken}` },
      }),
    enabled: Boolean(scopedToken),
    retry: false,
  });

  useEffect(() => {
    const secs = portalQuery.data?.session.remainingSeconds ?? infoQuery.data?.remainingSeconds ?? 0;
    setRemaining(secs);
  }, [portalQuery.data?.session.remainingSeconds, infoQuery.data?.remainingSeconds]);

  useEffect(() => {
    if (remaining <= 0) return;
    const timer = window.setInterval(() => {
      setRemaining((prev) => {
        if (prev <= 1) {
          setScopedToken(null);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [remaining > 0]);

  const verifyMutation = useMutation({
    mutationFn: () =>
      publicPost<StudentResultSessionVerifyResponse>(
        `/public/result-sessions/${encodeURIComponent(sessionId)}/verify`,
        {
          identifier: identifier.trim(),
          studentPassword,
          sessionPassword,
        },
      ),
    onSuccess: (res) => {
      setScopedToken(res.accessToken);
      setStudentPassword('');
      setSessionPassword('');
      setErrorMsg(null);
    },
    onError: (err) => {
      setErrorMsg(err instanceof Error ? err.message : 'Verification failed.');
    },
  });

  const handleVerify = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setErrorMsg(null);
    verifyMutation.mutate();
  };

  if (infoQuery.isLoading) {
    return (
      <div className="mx-auto max-w-3xl py-10">
        <LoadingRows count={4} />
      </div>
    );
  }

  if (infoQuery.isError || !infoQuery.data) {
    return (
      <div className="mx-auto max-w-xl py-10">
        <Card title="Result session unavailable">
          <p className="text-sm text-muted">
            {infoQuery.error instanceof Error
              ? infoQuery.error.message
              : 'This student result-access session could not be found.'}
          </p>
        </Card>
      </div>
    );
  }

  const info = infoQuery.data;
  const expired = info.effectiveStatus !== 'ACTIVE' || (scopedToken && remaining <= 0);

  if (portalQuery.data && !expired) {
    const portal = portalQuery.data;
    const mins = Math.floor(remaining / 60);
    const secs = remaining % 60;
    return (
      <div className="mx-auto max-w-5xl space-y-6 py-4">
        <PageHeader
          title={portal.session.title}
          subtitle={`${portal.session.organisationName} · Personal student result view`}
          action={
            <div className="flex items-center gap-2">
              <Badge tone="success">
                <Clock size={12} className="mr-1 inline" />
                {String(mins).padStart(2, '0')}:{String(secs).padStart(2, '0')} left
              </Badge>
              <Button variant="secondary" onClick={() => setScopedToken(null)}>
                Exit session
              </Button>
            </div>
          }
        />

        <div className="grid gap-4 md:grid-cols-4">
          <Card title="Attempts">
            <p className="font-display text-2xl font-bold tabular-nums">{portal.performance.totalAttempts}</p>
            <p className="text-xs text-muted">{portal.performance.completedAttempts} completed</p>
          </Card>
          <Card title="Published results">
            <p className="font-display text-2xl font-bold tabular-nums">{portal.performance.publishedResults}</p>
            <p className="text-xs text-muted">{portal.performance.passedCount} passed</p>
          </Card>
          <Card title="Average %">
            <p className="font-display text-2xl font-bold tabular-nums text-brand">
              {portal.performance.averagePercentage !== null ? `${portal.performance.averagePercentage}%` : '—'}
            </p>
            <p className="text-xs text-muted">Across published results</p>
          </Card>
          <Card title="Pass rate">
            <p className="font-display text-2xl font-bold tabular-nums text-success">
              {portal.performance.passRate !== null ? `${portal.performance.passRate}%` : '—'}
            </p>
            <p className="text-xs text-muted">Your verified performance</p>
          </Card>
        </div>

        <Card title="Student details">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <p className="text-xs text-muted">Full name</p>
              <p className="mt-1 inline-flex items-center gap-1.5 text-sm font-semibold">
                <User size={14} className="text-brand" /> {portal.student.fullName}
              </p>
            </div>
            <div>
              <p className="text-xs text-muted">Student / Roll No</p>
              <p className="mt-1 font-mono text-sm font-medium">
                {portal.student.rollNumber || portal.student.candidateCode}
              </p>
            </div>
            <div>
              <p className="text-xs text-muted">Email</p>
              <p className="mt-1 text-sm font-medium">{portal.student.email || '—'}</p>
            </div>
            <div>
              <p className="text-xs text-muted">Status</p>
              <div className="mt-1">
                <Badge tone="success">{portal.student.status}</Badge>
              </div>
            </div>
          </div>
        </Card>

        <Card title="Published exam results">
          {portal.results.length === 0 ? (
            <EmptyState message="No published results are available for your account yet." />
          ) : (
            <div className="space-y-2">
              {portal.results.map((result) => (
                <div
                  key={result.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-surface-2 p-3"
                >
                  <div>
                    <p className="inline-flex items-center gap-1.5 text-sm font-semibold">
                      <Award size={14} className="text-brand" /> {result.examinationTitle}
                    </p>
                    <p className="mt-0.5 text-xs text-muted">
                      Published {formatDate(result.publishedAt)}
                      {result.grade ? ` · Grade ${result.grade}` : ''}
                    </p>
                  </div>
                  <div className="flex items-center gap-3">
                    <span className="font-mono text-sm font-bold tabular-nums">
                      {result.score}/{result.maxScore} ({result.percentage}%)
                    </span>
                    <Badge tone={result.passed ? 'success' : 'danger'}>
                      {result.passed ? 'PASSED' : 'NOT PASSED'}
                    </Badge>
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>

        <div className="grid gap-4 lg:grid-cols-2">
          <Card title="Examination attempts & history">
            {portal.attempts.length === 0 ? (
              <EmptyState message="No examination attempts recorded." />
            ) : (
              <div className="space-y-2">
                {portal.attempts.map((attempt) => (
                  <div
                    key={attempt.id}
                    className="flex items-center justify-between gap-2 rounded-lg border border-line p-3 text-sm"
                  >
                    <div>
                      <p className="font-medium">{attempt.examinationTitle}</p>
                      <p className="text-xs text-muted">
                        Attempt #{attempt.attemptNumber} · {formatDate(attempt.submittedAt || attempt.startedAt)}
                      </p>
                    </div>
                    <Badge tone="neutral">{attempt.status.replaceAll('_', ' ')}</Badge>
                  </div>
                ))}
              </div>
            )}
          </Card>

          <Card title="Recent account activity">
            {portal.activity.length === 0 ? (
              <EmptyState message="No recent activity recorded." />
            ) : (
              <div className="space-y-2">
                {portal.activity.map((item) => (
                  <div key={item.id} className="rounded-lg border border-line p-3 text-sm">
                    <p className="inline-flex items-center gap-1.5 font-medium capitalize">
                      <History size={13} className="text-brand" /> {item.description}
                    </p>
                    <p className="mt-0.5 text-[11px] text-muted">{formatDate(item.createdAt)}</p>
                  </div>
                ))}
              </div>
            )}
          </Card>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-lg space-y-5 py-8">
      <PageHeader
        title={info.title}
        subtitle={`${info.organisationName} · Secure student result access`}
      />
      <Notice message={errorMsg} tone="danger" />
      <Card
        title="Verify your identity"
        subtitle="Enter your student account credentials and the common session password provided by your organisation administrator."
      >
        {expired ? (
          <div className="space-y-2 text-sm text-danger">
            <p className="inline-flex items-center gap-1.5 font-semibold">
              <LockKeyhole size={16} /> Session {info.effectiveStatus.toLowerCase()}
            </p>
            <p className="text-muted">
              This student result-access session is no longer active and cannot be reused.
            </p>
          </div>
        ) : (
          <form onSubmit={handleVerify} className="space-y-4">
            <div className="flex items-center justify-between rounded-lg border border-line bg-surface-2 px-3 py-2 text-xs">
              <span className="inline-flex items-center gap-1.5 text-muted">
                <ShieldCheck size={14} className="text-success" /> Session active until {formatDate(info.expiresAt)}
              </span>
              <Badge tone="success">
                {Math.ceil(info.remainingSeconds / 60)} min left
              </Badge>
            </div>
            <div>
              <label htmlFor="rs-identifier" className="mb-1 block text-xs font-medium">
                Email, Roll Number, or Student ID
              </label>
              <input
                id="rs-identifier"
                className="input"
                value={identifier}
                onChange={(event) => setIdentifier(event.target.value)}
                required
                autoComplete="username"
              />
            </div>
            <div>
              <label htmlFor="rs-student-pw" className="mb-1 block text-xs font-medium">
                Your student password
              </label>
              <PasswordInput
                id="rs-student-pw"
                className="input"
                value={studentPassword}
                onChange={(event) => setStudentPassword(event.target.value)}
                required
                autoComplete="current-password"
              />
            </div>
            <div>
              <label htmlFor="rs-session-pw" className="mb-1 block text-xs font-medium">
                Common session password
              </label>
              <PasswordInput
                id="rs-session-pw"
                className="input"
                value={sessionPassword}
                onChange={(event) => setSessionPassword(event.target.value)}
                required
                autoComplete="off"
              />
            </div>
            <Button type="submit" className="w-full" disabled={verifyMutation.isPending}>
              {verifyMutation.isPending ? 'Verifying…' : 'Access my results'}
            </Button>
          </form>
        )}
      </Card>
      {portalQuery.isError && (
        <Notice
          tone="danger"
          message={portalQuery.error instanceof Error ? portalQuery.error.message : 'Session expired or invalid.'}
        />
      )}
    </div>
  );
}
