import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Info } from 'lucide-react';
import { useNavigate, useParams } from 'react-router-dom';
import { PERMISSIONS } from '@examnexus/shared';
import type {
  LiveMonitoringExaminationView,
  MonitoringAgentView,
  ProctorAttemptView,
  ReviewRiskDto,
  RiskAssessmentView,
  SecurityEventView,
} from '@examnexus/shared';
import { apiGet, apiPatch, apiPost } from '../../lib/api-client';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { EmptyState, LoadingRows, PageHeader } from '../../components/ui/DataState';
import { useAuth } from '../auth/AuthProvider';
import {
  AdvancedErrorBanner,
  AdvisoryNote,
  formatDate,
  formatValue,
  Notice,
  riskTone,
  useInvalidateAdvanced,
} from './common';

interface ReviewState {
  assessmentId: string;
  investigated: boolean;
  appealStatus: string;
  note: string;
}

function emptyReview(assessment: RiskAssessmentView | undefined): ReviewState {
  return {
    assessmentId: assessment?.id ?? '',
    investigated: Boolean(assessment?.reviewedBy),
    appealStatus: assessment?.appealStatus ?? '',
    note: '',
  };
}

export function ProctoringPage() {
  const { attemptId: paramAttemptId } = useParams();
  const navigate = useNavigate();
  const invalidateAdvanced = useInvalidateAdvanced();
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const [notice, setNotice] = useState<string | null>(null);
  const [mutationError, setMutationError] = useState<string | null>(null);
  const [review, setReview] = useState<ReviewState>(emptyReview(undefined));
  const [agentDrafts, setAgentDrafts] = useState<Record<string, string[]>>({});
  const [suspensionReasons, setSuspensionReasons] = useState<Record<string, string>>({});
  const canAssignMonitors = Boolean(
    user?.permissions.includes('*') ||
    user?.permissions.includes(PERMISSIONS.ORG_MONITORING_ASSIGN),
  );

  const attempts = useQuery({
    queryKey: ['advanced', 'proctoring', 'attempts'],
    queryFn: ({ signal }) => apiGet<ProctorAttemptView[]>('/advanced/proctoring/attempts', { signal }),
  });
  const selectedAttemptId = paramAttemptId ?? attempts.data?.[0]?.attemptId ?? null;
  const detail = useQuery({
    queryKey: ['advanced', 'proctoring', 'attempts', selectedAttemptId],
    queryFn: ({ signal }) => {
      if (!selectedAttemptId) throw new Error('Select an attempt first.');
      return apiGet<ProctorAttemptView>(`/advanced/proctoring/attempts/${encodeURIComponent(selectedAttemptId)}`, { signal });
    },
    enabled: Boolean(selectedAttemptId),
  });
  const liveExaminations = useQuery({
    queryKey: ['advanced', 'proctoring', 'live-examinations'],
    queryFn: ({ signal }) =>
      apiGet<LiveMonitoringExaminationView[]>('/advanced/proctoring/live-examinations', { signal }),
  });
  const monitoringAgents = useQuery({
    queryKey: ['advanced', 'proctoring', 'monitor-agents'],
    queryFn: ({ signal }) => apiGet<MonitoringAgentView[]>('/advanced/proctoring/monitor-agents', { signal }),
    enabled: canAssignMonitors,
  });

  useEffect(() => {
    setReview(emptyReview(detail.data?.assessments[0]));
  }, [detail.data]);
  useEffect(() => {
    if (!liveExaminations.data) return;
    setAgentDrafts((current) => {
      const next = { ...current };
      for (const examination of liveExaminations.data) {
        if (!next[examination.examinationId]) {
          next[examination.examinationId] = examination.monitorAgents.map((agent) => agent.userId);
        }
      }
      return next;
    });
  }, [liveExaminations.data]);

  const investigate = useMutation({
    mutationFn: ({ eventId, investigated }: { eventId: string; investigated: boolean }) =>
      apiPatch<SecurityEventView>(`/advanced/proctoring/events/${encodeURIComponent(eventId)}`, { investigated }),
    onSuccess: (result) => {
      setNotice(`Event marked ${result.investigated ? 'investigated' : 'not investigated'}.`);
      setMutationError(null);
      invalidateAdvanced();
      void queryClient.invalidateQueries({ queryKey: ['advanced', 'proctoring', 'attempts', selectedAttemptId] });
    },
    onError: (error) => {
      setMutationError(error instanceof Error ? error.message : 'Could not update event');
      setNotice(null);
    },
  });

  const assess = useMutation({
    mutationFn: (attemptId: string) =>
      apiPost<RiskAssessmentView>(`/advanced/proctoring/attempts/${encodeURIComponent(attemptId)}/assess`),
    onSuccess: (result) => {
      setNotice(`Advisory assessment recorded: ${result.level} (${result.score}).`);
      setMutationError(null);
      setReview(emptyReview(result));
      invalidateAdvanced();
      void queryClient.invalidateQueries({ queryKey: ['advanced', 'proctoring', 'attempts', selectedAttemptId] });
    },
    onError: (error) => {
      setMutationError(error instanceof Error ? error.message : 'Could not create assessment');
      setNotice(null);
    },
  });

  const reviewRisk = useMutation({
    mutationFn: ({ assessmentId, payload }: { assessmentId: string; payload: ReviewRiskDto }) =>
      apiPost<RiskAssessmentView>(`/advanced/proctoring/assessments/${encodeURIComponent(assessmentId)}/review`, payload),
    onSuccess: () => {
      setNotice('Human review of the risk assessment saved.');
      setMutationError(null);
      setReview((current) => ({ ...current, note: '' }));
      invalidateAdvanced();
      void queryClient.invalidateQueries({ queryKey: ['advanced', 'proctoring', 'attempts', selectedAttemptId] });
    },
    onError: (error) => {
      setMutationError(error instanceof Error ? error.message : 'Could not save risk review');
      setNotice(null);
    },
  });
  const assignMonitors = useMutation({
    mutationFn: ({ examinationId, userIds }: { examinationId: string; userIds: string[] }) =>
      apiPost(`/advanced/proctoring/examinations/${encodeURIComponent(examinationId)}/monitor-agents`, { userIds }),
    onSuccess: async () => {
      setNotice('Monitoring agents assigned.');
      setMutationError(null);
      await queryClient.invalidateQueries({ queryKey: ['advanced', 'proctoring', 'live-examinations'] });
    },
    onError: (error) => {
      setMutationError(error instanceof Error ? error.message : 'Could not assign monitoring agents');
      setNotice(null);
    },
  });
  const suspendStudent = useMutation({
    mutationFn: ({ attemptId, reason }: { attemptId: string; reason: string }) =>
      apiPost<{ suspendedUntil: string }>(
        `/advanced/proctoring/attempts/${encodeURIComponent(attemptId)}/suspend`,
        { reason },
      ),
    onSuccess: async (result) => {
      setNotice(`Student suspended until ${formatDate(result.suspendedUntil)}.`);
      setMutationError(null);
      await queryClient.invalidateQueries({ queryKey: ['advanced', 'proctoring', 'live-examinations'] });
      await queryClient.invalidateQueries({ queryKey: ['advanced', 'proctoring', 'attempts'] });
    },
    onError: (error) => {
      setMutationError(error instanceof Error ? error.message : 'Could not suspend student');
      setNotice(null);
    },
  });

  const submitReview = () => {
    if (!review.assessmentId) return;
    const payload: ReviewRiskDto = {
      investigated: review.investigated,
      ...(review.appealStatus.trim() ? { appealStatus: review.appealStatus.trim() } : {}),
      ...(review.note.trim() ? { note: review.note.trim() } : {}),
    };
    reviewRisk.mutate({ assessmentId: review.assessmentId, payload });
  };

  if (attempts.isError) {
    return <AdvancedErrorBanner error={attempts.error} onRetry={() => void attempts.refetch()} />;
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Proctoring review"
        subtitle="Recorded session events and explainable risk assessments for human review."
      />
      <Notice message={notice} />
      <Notice message={mutationError} tone="danger" />
      {liveExaminations.isError && <AdvancedErrorBanner error={liveExaminations.error} onRetry={() => void liveExaminations.refetch()} />}
      {canAssignMonitors && monitoringAgents.isError && (
        <AdvancedErrorBanner error={monitoringAgents.error} onRetry={() => void monitoringAgents.refetch()} />
      )}
      <AdvisoryNote>
        <strong>Advisory signals only.</strong> Browser, device and connection events are indicators, not proof of misconduct.
        Risk scores never automatically disqualify a candidate. Reviewers inspect the recorded evidence and rules, then record
        their own decision and appeal status; no action is inferred or applied by this screen.
      </AdvisoryNote>

      <Card title="Live examinations" subtitle="Running exams, assigned monitors and flagged activity.">
        {liveExaminations.isLoading || !liveExaminations.data ? <LoadingRows count={4} /> : liveExaminations.data.length === 0 ? (
          <EmptyState message="No examinations are currently live." />
        ) : (
          <div className="space-y-4">
            {liveExaminations.data.map((examination) => (
              <section key={examination.examinationId} className="rounded-xl border border-line p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h2 className="font-semibold">{examination.title}</h2>
                    <p className="mt-1 text-xs text-muted">
                      {examination.attempts.length} active students · {examination.monitorAgents.length} assigned monitors
                    </p>
                  </div>
                  <div className="text-right text-xs text-muted">
                    <p>Starts {formatDate(examination.startsAt)}</p>
                    <p>Ends {formatDate(examination.endsAt)}</p>
                  </div>
                </div>
                <p className="mt-3 text-xs text-muted">
                  Assigned monitors: {examination.monitorAgents.map((agent) => agent.name).join(', ') || 'None'}
                </p>
                {canAssignMonitors && (
                  <div className="mt-3 flex flex-wrap items-end gap-2">
                    <label className="min-w-[220px] flex-1 text-xs font-medium">
                      Assign monitoring agents
                      <select
                        className="input mt-1 min-h-20"
                        multiple
                        value={agentDrafts[examination.examinationId] ?? []}
                        onChange={(event) => setAgentDrafts((current) => ({
                          ...current,
                          [examination.examinationId]: Array.from(event.target.selectedOptions).map((option) => option.value),
                        }))}
                      >
                        {(monitoringAgents.data ?? []).map((agent) => (
                          <option key={agent.userId} value={agent.userId}>{agent.name} · {agent.email}</option>
                        ))}
                      </select>
                    </label>
                    <Button
                      variant="secondary"
                      disabled={assignMonitors.isPending || monitoringAgents.isLoading}
                      onClick={() => assignMonitors.mutate({
                        examinationId: examination.examinationId,
                        userIds: agentDrafts[examination.examinationId] ?? [],
                      })}
                    >
                      {assignMonitors.isPending ? 'Assigning…' : 'Assign Agents'}
                    </Button>
                  </div>
                )}
                {examination.attempts.length === 0 ? <EmptyState message="No active students in this examination." /> : (
                  <div className="mt-4 space-y-3">
                    {examination.attempts.map((attempt) => {
                      const suspended = attempt.suspendedUntil && Date.parse(attempt.suspendedUntil) > Date.now();
                      return (
                        <div key={attempt.attemptId} className="rounded-lg border border-line bg-surface-2/50 p-3">
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <div>
                              <p className="text-sm font-medium">{attempt.candidateName}</p>
                              <p className="text-xs text-muted">
                                Candidate {attempt.candidateCode} · risk {attempt.riskScore}
                                {suspended ? ` · suspended until ${formatDate(attempt.suspendedUntil)}` : ''}
                              </p>
                              <p className="mt-1 text-xs text-warning">
                                {attempt.suspiciousActivities.length} unreviewed high-risk activity event(s)
                              </p>
                            </div>
                            <div className="flex gap-2">
                              <Button
                                variant="secondary"
                                onClick={() => navigate(`/org/proctoring/${encodeURIComponent(attempt.attemptId)}?focus=activity`)}
                              >
                                Review Activity
                              </Button>
                              <Button
                                variant="ghost"
                                onClick={() => navigate(`/org/proctoring/${encodeURIComponent(attempt.attemptId)}?focus=student`)}
                              >
                                View Student Details
                              </Button>
                            </div>
                          </div>
                          {attempt.suspiciousActivities.length > 0 && (
                            <ul className="mt-2 space-y-1 text-xs text-muted">
                              {attempt.suspiciousActivities.slice(0, 3).map((event) => (
                                <li key={event.id}>
                                  {event.eventType} · {formatDate(event.serverTime)}
                                </li>
                              ))}
                            </ul>
                          )}
                          {!suspended && (
                            <div className="mt-3 flex flex-wrap items-end gap-2">
                              <label className="min-w-[220px] flex-1 text-xs font-medium">
                                Suspension reason
                                <input
                                  className="input mt-1"
                                  value={suspensionReasons[attempt.attemptId] ?? ''}
                                  onChange={(event) => setSuspensionReasons((current) => ({
                                    ...current,
                                    [attempt.attemptId]: event.target.value,
                                  }))}
                                />
                              </label>
                              <Button
                                variant="secondary"
                                className="border-rose-300 text-rose-700 hover:border-rose-400 hover:bg-rose-50"
                                disabled={suspendStudent.isPending || !(suspensionReasons[attempt.attemptId] ?? '').trim()}
                                onClick={() => suspendStudent.mutate({
                                  attemptId: attempt.attemptId,
                                  reason: suspensionReasons[attempt.attemptId] ?? '',
                                })}
                              >
                                Suspend Student (15 minutes)
                              </Button>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            ))}
          </div>
        )}
      </Card>

      <div className="grid gap-4 xl:grid-cols-3">
        <Card title="Attempts" subtitle="Select an attempt to inspect its event trail.">
          {attempts.isLoading ? <LoadingRows count={6} /> : !attempts.data?.length ? (
            <EmptyState message="No proctored attempts recorded." />
          ) : (
            <div className="space-y-2">
              {attempts.data.map((attempt) => (
                <button
                  key={attempt.attemptId}
                  type="button"
                  onClick={() => navigate(`/org/proctoring/${encodeURIComponent(attempt.attemptId)}`)}
                  className={`w-full rounded-lg border p-3 text-left text-sm transition ${
                    selectedAttemptId === attempt.attemptId ? 'border-brand bg-brand/5' : 'border-line hover:bg-surface-2'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium">{attempt.candidateName}</span>
                    <Badge tone={riskTone(attempt.assessments[0]?.level ?? '')}>
                      Risk {attempt.riskScore}
                    </Badge>
                  </div>
                  <p className="mt-1 text-xs text-muted">{attempt.examinationTitle}</p>
                  <p className="mt-2 text-[11px] text-muted">
                    {attempt.events.length} event{attempt.events.length === 1 ? '' : 's'} · {attempt.assessments.length} assessment{attempt.assessments.length === 1 ? '' : 's'}
                  </p>
                </button>
              ))}
            </div>
          )}
        </Card>

        <div className="space-y-4 xl:col-span-2">
          <Card title="Student & attempt details">
            {!selectedAttemptId ? <EmptyState message="Select an attempt to continue." /> : detail.isError ? (
              <AdvancedErrorBanner error={detail.error} onRetry={() => void detail.refetch()} />
            ) : detail.isLoading || !detail.data ? <LoadingRows count={8} /> : (
              <div className="space-y-4">
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  <div className="rounded-lg border border-line bg-surface-2 p-3">
                    <p className="text-xs text-muted">Student / Candidate</p>
                    <p className="mt-1 text-sm font-medium">{detail.data.candidateName}</p>
                    <p className="mt-0.5 font-mono text-[11px] text-muted">{detail.data.candidateCode}</p>
                  </div>
                  <div className="rounded-lg border border-line bg-surface-2 p-3">
                    <p className="text-xs text-muted">Examination & status</p>
                    <p className="mt-1 text-sm font-medium">{detail.data.examinationTitle}</p>
                    <p className="mt-0.5 text-[11px] text-muted">
                      {detail.data.status}
                      {detail.data.suspendedUntil && Date.parse(detail.data.suspendedUntil) > Date.now()
                        ? ` · Suspended until ${formatDate(detail.data.suspendedUntil)}`
                        : ''}
                    </p>
                  </div>
                  <div className="rounded-lg border border-line bg-surface-2 p-3">
                    <p className="text-xs text-muted">Attempt risk score</p>
                    <p className="mt-1 text-sm font-medium">{detail.data.riskScore} <span className="text-xs text-muted">(advisory)</span></p>
                  </div>
                  <div className="rounded-lg border border-line bg-surface-2 p-3">
                    <p className="text-xs text-muted">Session profile & device</p>
                    <p className="mt-1 text-sm font-medium">{detail.data.session?.securityProfile ?? 'No session recorded'}</p>
                    <p className="mt-0.5 break-all text-[11px] text-muted">{detail.data.session?.deviceId ?? '—'}</p>
                  </div>
                </div>
                <p className="rounded-lg border border-line bg-surface-2/60 p-2.5 text-xs text-muted">
                  Browser monitoring captures focus/visibility shifts (tab switching, window blur, fullscreen exit), clipboard/shortcut interactions, and network disconnects without video recording. OS-level external applications (e.g. external Chrome tabs or Google Lens) are recorded only as focus-loss / interaction signals unless a managed kiosk or browser extension integration supplies native telemetry.
                </p>

                {detail.data.session && (
                  <div className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted">
                    <span>Session ID: <span className="font-mono text-ink">{detail.data.session.id}</span></span>
                    <span>Client: {detail.data.session.secureClientVersion ?? '—'}</span>
                    <span>Last heartbeat: {formatDate(detail.data.session.heartbeatAt)}</span>
                    <span>Disconnected: {formatDate(detail.data.session.disconnectedAt)}</span>
                    <span>Terminated: {formatDate(detail.data.session.terminatedAt)}</span>
                  </div>
                )}

                <div className="flex flex-wrap gap-2 border-t border-line pt-3">
                  <Button
                    variant="secondary"
                    disabled={assess.isPending}
                    onClick={() => selectedAttemptId && assess.mutate(selectedAttemptId)}
                  >
                    {assess.isPending ? 'Assessing…' : 'Run advisory assessment'}
                  </Button>
                  <span className="self-center text-xs text-muted">
                    Recomputes risk from recorded events; it does not change candidate status.
                  </span>
                </div>
              </div>
            )}
          </Card>

          <Card title="Recorded security events" subtitle="Evidence is shown exactly as captured by the exam client.">
            {detail.isLoading || !detail.data ? <LoadingRows count={5} /> : detail.data.events.length === 0 ? (
              <EmptyState message="No security events recorded for this attempt." />
            ) : (
              <div className="space-y-2">
                {detail.data.events.map((event) => (
                  <div key={event.id} className="rounded-lg border border-line p-3 text-sm">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <span className="font-medium">{event.eventType}</span>
                        <span className="ml-2 text-xs text-muted">{event.category} · weight {event.riskWeight}</span>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge tone={riskTone(event.severity)}>{event.severity}</Badge>
                        <Badge tone={event.investigated ? 'success' : 'neutral'}>
                          {event.investigated ? 'Investigated' : 'Awaiting review'}
                        </Badge>
                        <Button
                          variant="secondary"
                          disabled={investigate.isPending}
                          onClick={() => investigate.mutate({ eventId: event.id, investigated: !event.investigated })}
                        >
                          {event.investigated ? 'Reopen' : 'Mark investigated'}
                        </Button>
                      </div>
                    </div>
                    <p className="mt-1 text-xs text-muted">
                      Server: {formatDate(event.serverTime)} · Client: {formatDate(event.clientTime)}
                    </p>
                    <details className="mt-2 text-xs">
                      <summary className="cursor-pointer text-muted">Recorded evidence</summary>
                      <pre className="mt-2 overflow-x-auto whitespace-pre-wrap break-words rounded border border-line bg-surface-2 p-2 text-[11px]">
                        {formatValue(event.evidence)}
                      </pre>
                    </details>
                  </div>
                ))}
              </div>
            )}
          </Card>

          <Card title="Risk assessments and human review" subtitle="Rules and model output are displayed for inspection.">
            {detail.isLoading || !detail.data ? <LoadingRows count={5} /> : detail.data.assessments.length === 0 ? (
              <EmptyState message="No assessments recorded. Run an advisory assessment to generate one." />
            ) : (
              <div className="space-y-4">
                <div className="space-y-2">
                  {detail.data.assessments.map((assessment) => (
                    <div
                      key={assessment.id}
                      className={`rounded-lg border p-3 text-sm ${
                        review.assessmentId === assessment.id ? 'border-brand bg-brand/5' : 'border-line'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-medium">Assessment {assessment.id.slice(0, 8)}</span>
                          <Badge tone={riskTone(assessment.level)}>{assessment.level}</Badge>
                          <span className="text-xs text-muted">Score {assessment.score}</span>
                        </div>
                        <Button variant="ghost" onClick={() => setReview(emptyReview(assessment))}>
                          Review this assessment
                        </Button>
                      </div>
                      <p className="mt-1 text-xs text-muted">
                        Created {formatDate(assessment.createdAt)} · model {assessment.modelVersion ?? 'rule-based'}
                      </p>
                      <p className="mt-1 text-xs">
                        Human review: {assessment.reviewedBy ?? 'Not recorded'}
                        {assessment.reviewedAt ? ` at ${formatDate(assessment.reviewedAt)}` : ''} · Appeal: {assessment.appealStatus ?? 'Not recorded'}
                      </p>
                      <details className="mt-2 text-xs">
                        <summary className="cursor-pointer text-muted">Explainable rules</summary>
                        <pre className="mt-2 overflow-x-auto whitespace-pre-wrap break-words rounded border border-line bg-surface-2 p-2 text-[11px]">
                          {formatValue(assessment.rules)}
                        </pre>
                      </details>
                    </div>
                  ))}
                </div>

                <div className="space-y-3 border-t border-line pt-4">
                  <div className="flex items-center gap-2 text-xs font-medium text-muted">
                    <Info size={14} /> Human review decision
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium" htmlFor="risk-assessment-select">Assessment</label>
                    <select
                      id="risk-assessment-select"
                      className="input"
                      value={review.assessmentId}
                      onChange={(event) => {
                        const assessment = detail.data.assessments.find((item) => item.id === event.target.value);
                        setReview(emptyReview(assessment));
                      }}
                    >
                      {detail.data.assessments.map((assessment) => (
                        <option key={assessment.id} value={assessment.id}>{assessment.id} · {assessment.level}</option>
                      ))}
                    </select>
                  </div>
                  <label className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={review.investigated}
                      onChange={(event) => setReview((current) => ({ ...current, investigated: event.target.checked }))}
                    />
                    Mark this assessment as reviewed by a human
                  </label>
                  <div>
                    <label className="mb-1 block text-xs font-medium" htmlFor="risk-appeal-status">Appeal status (optional)</label>
                    <input
                      id="risk-appeal-status"
                      className="input"
                      value={review.appealStatus}
                      onChange={(event) => setReview((current) => ({ ...current, appealStatus: event.target.value }))}
                      placeholder="e.g. OPEN, UPHELD, OVERTURNED — use your organisation's values"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium" htmlFor="risk-review-note">Review note (optional)</label>
                    <textarea
                      id="risk-review-note"
                      className="input"
                      rows={2}
                      value={review.note}
                      onChange={(event) => setReview((current) => ({ ...current, note: event.target.value }))}
                    />
                  </div>
                  <Button disabled={!review.assessmentId || reviewRisk.isPending} onClick={submitReview}>
                    {reviewRisk.isPending ? 'Saving review…' : 'Save human review'}
                  </Button>
                  <p className="text-xs text-muted">
                    This records reviewer context only. It does not create a finding, sanction or automatic disqualification.
                  </p>
                </div>
              </div>
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}
