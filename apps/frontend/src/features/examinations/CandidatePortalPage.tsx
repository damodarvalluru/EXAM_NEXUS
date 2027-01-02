import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Eraser,
  Flag,
  GraduationCap,
  LayoutGrid,
  List,
  Send,
  X,
} from 'lucide-react';
import {
  EXAM_ATTENDANCE_STATUSES,
  EXAM_ATTENDANCE_STATUS_LABELS,
  type AttemptSummaryView,
  type AttemptView,
  type CandidateAttendanceView,
  type CandidateExamView,
  type CandidateResultView,
  type ExamAttendanceStatus,
  type QuestionView,
  type SubmitReceipt,
} from '@examnexus/shared';
import { ApiError, apiDownloadFile, apiGet, apiPost, apiPut, saveBlobAsFile } from '../../lib/api-client';
import { randomId } from '../../lib/id';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { EmptyState, ErrorBanner, LoadingRows, PageHeader, statusTone } from '../../components/ui/DataState';
import { useCandidateProctoring } from './useCandidateProctoring';

const CHOICE_TYPES = new Set(['SINGLE_CHOICE', 'TRUE_FALSE']);
const MULTI_TYPES = new Set(['MULTIPLE_CHOICE', 'MATCHING', 'ORDERING']);

function idempotencyKey(prefix: string): string {
  return `${prefix}:${randomId()}`;
}

function formatDuration(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  return `${minutes}:${String(remainder).padStart(2, '0')}`;
}

function formatSubmittedAnswer(value: unknown): string {
  if (value === null || value === undefined || value === '') return 'Not answered';
  if (Array.isArray(value)) return value.join(', ');
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

function AnswerInput({
  question,
  value,
  disabled,
  onChange,
}: {
  question: QuestionView;
  value: unknown;
  disabled: boolean;
  onChange: (value: unknown) => void;
}) {
  if (CHOICE_TYPES.has(question.type)) {
    return (
      <div className="space-y-1">
        {question.options.map((option) => (
          <label key={option.id} className="flex items-center gap-2 text-sm">
            <input
              type="radio"
              name={question.id}
              checked={value === option.id}
              disabled={disabled}
              onChange={() => onChange(option.id)}
            />
            <span><strong>{option.label}.</strong> {option.content}</span>
          </label>
        ))}
      </div>
    );
  }

  // FILL_BLANK questions are delivered with no options: the expected value is
  // hidden in the frozen version snapshot and used only by server-side grading.
  if (question.type === 'FILL_BLANK') {
    return (
      <input
        className="input w-full"
        type="text"
        disabled={disabled}
        value={typeof value === 'string' ? value : ''}
        placeholder="Type your answer"
        onChange={(event) => onChange(event.target.value)}
      />
    );
  }

  if (MULTI_TYPES.has(question.type)) {
    const selected = Array.isArray(value) ? value.map(String) : [];
    return (
      <div className="space-y-1">
        {question.options.map((option) => (
          <label key={option.id} className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={selected.includes(option.id)}
              disabled={disabled}
              onChange={(event) => onChange(event.target.checked ? [...selected, option.id] : selected.filter((id) => id !== option.id))}
            />
            <span><strong>{option.label}.</strong> {option.content}</span>
          </label>
        ))}
      </div>
    );
  }

  return (
    <textarea
      className="input w-full"
      rows={question.type === 'ESSAY' || question.type === 'LONG_ANSWER' ? 5 : 2}
      disabled={disabled}
      value={typeof value === 'string' ? value : ''}
      placeholder="Type your answer"
      onChange={(event) => onChange(event.target.value)}
    />
  );
}

export function CandidateResultCard({ result }: { result: CandidateResultView }) {
  const vis = result.visibleFields;
  const showTotal = vis ? vis.showTotalMarks : result.totalMarks !== null;
  const showScore = vis ? vis.showMarksObtained : result.score !== null;
  const showPct = vis ? vis.showPercentage : result.percentage !== null && result.percentage !== undefined;
  const showGrade = vis ? vis.showGrade : Boolean(result.grade);
  const showRank = vis ? vis.showRank : result.rank !== null && result.rank !== undefined;
  const showPass = vis ? vis.showPassFailStatus : result.passed !== null && result.passed !== undefined;
  const showSubjects = vis ? vis.showSubjectWiseMarks : Boolean(result.subjectBreakdown?.length);
  const showDetailed = vis ? vis.showDetailedAnswers : Boolean(result.detailedAnswers?.length);

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {showScore && (
          <div className="rounded-lg border border-line bg-surface-2 p-3">
            <p className="text-xs text-muted">Marks obtained</p>
            <p className="mt-1 text-lg font-semibold">
              {result.score ?? '—'}{showTotal && result.totalMarks !== null ? ` / ${result.totalMarks}` : ''}
            </p>
          </div>
        )}
        {!showScore && showTotal && (
          <div className="rounded-lg border border-line bg-surface-2 p-3">
            <p className="text-xs text-muted">Total marks</p>
            <p className="mt-1 text-lg font-semibold">{result.totalMarks ?? '—'}</p>
          </div>
        )}
        {showPct && (
          <div className="rounded-lg border border-line bg-surface-2 p-3">
            <p className="text-xs text-muted">Percentage</p>
            <p className="mt-1 text-lg font-semibold">{result.percentage ?? '—'}%</p>
          </div>
        )}
        {showGrade && (
          <div className="rounded-lg border border-line bg-surface-2 p-3">
            <p className="text-xs text-muted">Grade</p>
            <p className="mt-1 text-lg font-semibold">{result.grade ?? '—'}</p>
          </div>
        )}
        {showRank && (
          <div className="rounded-lg border border-line bg-surface-2 p-3">
            <p className="text-xs text-muted">Rank</p>
            <p className="mt-1 text-lg font-semibold">{result.rank ? `#${result.rank}` : '—'}</p>
          </div>
        )}
        {showPass && (
          <div className="rounded-lg border border-line bg-surface-2 p-3">
            <p className="text-xs text-muted">Result status</p>
            <div className="mt-1 flex items-center gap-2">
              <Badge tone={result.passed ? 'success' : 'danger'}>{result.passed ? 'PASSED' : 'FAILED'}</Badge>
              {result.passingMarks !== null && (
                <span className="text-xs text-muted">(Pass mark: {result.passingMarks})</span>
              )}
            </div>
          </div>
        )}
      </div>

      {!showScore && !showTotal && !showPct && !showGrade && !showRank && !showPass && !showSubjects && !showDetailed && (
        <p className="text-sm text-muted">Your submission has been recorded. Result details are restricted by your organisation.</p>
      )}

      {showSubjects && result.subjectBreakdown && result.subjectBreakdown.length > 0 && (
        <div className="space-y-2">
          <p className="text-xs font-semibold uppercase tracking-wide text-muted">Subject / Section Breakdown</p>
          <div className="overflow-x-auto rounded-lg border border-line">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-line bg-surface-2 text-muted">
                  <th className="p-2">Subject / Section</th>
                  <th className="p-2">Questions</th>
                  <th className="p-2">Marks Obtained</th>
                  <th className="p-2">Total Marks</th>
                  <th className="p-2">Percentage</th>
                </tr>
              </thead>
              <tbody>
                {result.subjectBreakdown.map((item) => (
                  <tr key={item.subject} className="border-b border-line/60 last:border-0">
                    <td className="p-2 font-medium">{item.subject}</td>
                    <td className="p-2">{item.questionCount}</td>
                    <td className="p-2">{item.marksObtained}</td>
                    <td className="p-2">{item.totalMarks}</td>
                    <td className="p-2">{item.percentage}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {showDetailed && result.detailedAnswers && result.detailedAnswers.length > 0 && (
        <div className="space-y-2">
          <p className="text-xs font-semibold uppercase tracking-wide text-muted">Detailed Answers</p>
          <div className="space-y-2">
            {result.detailedAnswers.map((item, idx) => (
              <div key={item.questionId} className="rounded-lg border border-line p-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-medium text-ink">{idx + 1}. {item.prompt}</p>
                  <div className="flex items-center gap-2">
                    {item.isCorrect !== null && (
                      <Badge tone={item.isCorrect ? 'success' : 'danger'}>{item.isCorrect ? 'Correct' : 'Incorrect'}</Badge>
                    )}
                    <span className="text-muted">{item.marksAwarded ?? 0} / {item.maxMarks}</span>
                  </div>
                </div>
                <p className="mt-1 text-muted">Your answer: <span className="text-ink">{formatSubmittedAnswer(item.submittedAnswer)}</span></p>
                {item.correctAnswer !== undefined && (
                  <p className="mt-1 text-success">Correct answer: {formatSubmittedAnswer(item.correctAnswer)}</p>
                )}
                {item.explanation && (
                  <p className="mt-1 text-muted">Explanation: {item.explanation}</p>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

export function CandidatePortalPage() {
  const queryClient = useQueryClient();
  const [attemptId, setAttemptId] = useState<string | null>(null);
  const [answers, setAnswers] = useState<Record<string, unknown>>({});
  const [dirty, setDirty] = useState<Record<string, boolean>>({});
  const [visited, setVisited] = useState<Record<string, boolean>>({});
  const [markedForReview, setMarkedForReview] = useState<Record<string, boolean>>({});
  const [currentIndex, setCurrentIndex] = useState(0);
  const [viewMode, setViewMode] = useState<'single' | 'all'>('single');
  const [confirmSubmitOpen, setConfirmSubmitOpen] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [receipt, setReceipt] = useState<SubmitReceipt | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [downloadingFormat, setDownloadingFormat] = useState<'xlsx' | 'pdf' | null>(null);
  const [reevalOpen, setReevalOpen] = useState(false);
  const [reevalReason, setReevalReason] = useState('');
  const [reevalNotice, setReevalNotice] = useState<string | null>(null);
  const [attendanceModalOpen, setAttendanceModalOpen] = useState(false);
  const [selectedAttendanceStatus, setSelectedAttendanceStatus] = useState<ExamAttendanceStatus | ''>('');
  const [attendanceError, setAttendanceError] = useState<string | null>(null);
  const [attendanceNotice, setAttendanceNotice] = useState<string | null>(null);
  const expiredSettledRef = useRef<string | null>(null);
  const [sessionConflict, setSessionConflict] = useState(false);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const exams = useQuery({
    queryKey: ['candidate', 'exams'],
    queryFn: ({ signal }) => apiGet<CandidateExamView[]>('/candidate/exams', { signal }),
  });
  const history = useQuery({
    queryKey: ['candidate', 'attempts'],
    queryFn: ({ signal }) => apiGet<AttemptSummaryView[]>('/candidate/attempts', { signal }),
  });
  const attempt = useQuery({
    queryKey: ['candidate', 'attempt', attemptId],
    enabled: Boolean(attemptId),
    queryFn: ({ signal }) => apiGet<AttemptView>(`/candidate/attempts/${attemptId}`, { signal }),
  });
  const attendanceQuery = useQuery({
    queryKey: ['candidate', 'attendance', attemptId],
    enabled: Boolean(attemptId) && attempt.data?.status === 'IN_PROGRESS',
    queryFn: ({ signal }) => apiGet<CandidateAttendanceView>(`/candidate/attempts/${attemptId}/attendance`, { signal }),
    refetchInterval: attendanceModalOpen ? 10_000 : 30_000,
    retry: false,
  });
  const markAttendance = useMutation({
    mutationFn: (status: ExamAttendanceStatus) =>
      apiPost<CandidateAttendanceView>(`/candidate/attempts/${attemptId}/attendance`, { status }),
    onSuccess: (updated) => {
      setAttendanceError(null);
      setAttendanceNotice(
        `Attendance recorded: ${updated.markedStatus ? EXAM_ATTENDANCE_STATUS_LABELS[updated.markedStatus] : 'Saved'}.`,
      );
      void queryClient.invalidateQueries({ queryKey: ['candidate', 'attendance', attemptId] });
    },
    onError: (err) => {
      setAttendanceError(err instanceof Error ? err.message : 'Unable to record attendance.');
    },
  });
  const result = useQuery({
    queryKey: ['candidate', 'result', attemptId],
    enabled: Boolean(attemptId) && (attempt.data?.status === 'SUBMITTED' || attempt.data?.status === 'AUTO_SUBMITTED' || Boolean(receipt)),
    retry: false,
    queryFn: ({ signal }) => apiGet<CandidateResultView>(`/candidate/attempts/${attemptId}/result`, { signal }),
  });
  useCandidateProctoring(attemptId, attempt.data?.status === 'IN_PROGRESS', () => setSessionConflict(true));

  useEffect(() => {
    if (!attempt.data) return;
    setAnswers(attempt.data.answers);
    setDirty({});
    setMarkedForReview({});
    setCurrentIndex(0);
    setConfirmSubmitOpen(false);
    const firstId = attempt.data.questions[0]?.id;
    setVisited(firstId ? { [firstId]: true } : {});
  }, [attempt.data?.id]);

  useEffect(() => {
    if (!confirmSubmitOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setConfirmSubmitOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [confirmSubmitOpen]);

  const start = useMutation({
    mutationFn: (examId: string) => apiPost<AttemptView>(`/candidate/exams/${examId}/start`),
    onSuccess: (view) => {
      setReceipt(null);
      setAttemptId(view.id);
      void queryClient.invalidateQueries({ queryKey: ['candidate', 'exams'] });
      void queryClient.invalidateQueries({ queryKey: ['candidate', 'attempts'] });
    },
  });

  const save = useMutation({
    mutationFn: ({ questionId, value }: { questionId: string; value: unknown }) =>
      apiPut(`/candidate/attempts/${attemptId}/answers`, {
        questionId,
        answer: { value },
        idempotencyKey: `answer:${attemptId}:${questionId}`,
      }),
    onSuccess: (_data, variables) => {
      setDirty((current) => ({ ...current, [variables.questionId]: false }));
    },
  });

  useEffect(() => {
    const pending = Object.keys(dirty).filter((key) => dirty[key]);
    if (
      !pending.length ||
      attempt.data?.status !== 'IN_PROGRESS' ||
      (attempt.data.suspendedUntil && Date.parse(attempt.data.suspendedUntil) > now)
    ) return;
    const timer = window.setTimeout(async () => {
      for (const questionId of pending) {
        await save.mutateAsync({ questionId, value: answers[questionId] });
      }
    }, 700);
    return () => window.clearTimeout(timer);
  }, [dirty, answers, attempt.data?.status, attempt.data?.suspendedUntil, now]);

  const submit = useMutation({
    mutationFn: async () => {
      const pending = Object.keys(dirty).filter((key) => dirty[key]);
      for (const questionId of pending) {
        await apiPut(`/candidate/attempts/${attemptId}/answers`, {
          questionId,
          answer: { value: answers[questionId] },
          idempotencyKey: `answer:${attemptId}:${questionId}`,
        });
      }
      return apiPost<SubmitReceipt>(`/candidate/attempts/${attemptId}/submit`, {
        idempotencyKey: idempotencyKey('submit'),
        clientTime: new Date().toISOString(),
      });
    },
    onSuccess: (value) => {
      setDirty({});
      setConfirmSubmitOpen(false);
      setReceipt(value);
      void attempt.refetch();
      void result.refetch();
      void queryClient.invalidateQueries({ queryKey: ['candidate', 'attempts'] });
      void queryClient.invalidateQueries({ queryKey: ['candidate', 'exams'] });
    },
  });

  const requestReeval = useMutation({
    mutationFn: () =>
      apiPost<{ id: string; status: string }>(
        `/candidate/attempts/${encodeURIComponent(attemptId ?? '')}/result/reevaluation`,
        { reason: reevalReason.trim() },
      ),
    onSuccess: () => {
      setReevalOpen(false);
      setReevalReason('');
      setReevalNotice('Re-evaluation request submitted to your organisation for review.');
    },
  });

  const remaining = useMemo(() => {
    if (!attempt.data?.serverEndAt) return 0;
    return Math.max(0, Math.floor((Date.parse(attempt.data.serverEndAt) - now) / 1000));
  }, [attempt.data?.serverEndAt, now]);

  useEffect(() => {
    if (
      attempt.data?.status === 'IN_PROGRESS' &&
      attempt.data.serverEndAt &&
      remaining === 0 &&
      expiredSettledRef.current !== attempt.data.id
    ) {
      expiredSettledRef.current = attempt.data.id;
      void attempt.refetch();
    }
  }, [attempt.data?.id, attempt.data?.status, attempt.data?.serverEndAt, remaining]);

  const updateAnswer = (questionId: string, value: unknown) => {
    setAnswers((current) => ({ ...current, [questionId]: value }));
    setDirty((current) => ({ ...current, [questionId]: true }));
  };

  if (exams.isError || attempt.isError) {
    return (
      <ErrorBanner
        error={exams.error ?? attempt.error}
        onRetry={() => {
          void exams.refetch();
          void attempt.refetch();
        }}
      />
    );
  }

  if (!attemptId) {
    const examList = exams.data ?? [];
    const historyList = history.data ?? [];
    const activeCount = examList.filter((e) => Boolean(e.inProgressAttemptId)).length;
    const availableCount = examList.filter((e) => e.available && !e.inProgressAttemptId).length;
    const completedCount = historyList.filter((h) => h.status === 'SUBMITTED' || h.status === 'AUTO_SUBMITTED').length;

    return (
      <div className="space-y-6">
        <div className="exam-hero-3d">
          <span className="exam-3d-orbit hidden sm:block" aria-hidden="true" />
          <div className="relative z-10 flex flex-wrap items-center gap-4">
            <span className="exam-3d-badge shrink-0" aria-hidden="true">
              <GraduationCap size={26} />
            </span>
            <div className="min-w-0 flex-1">
              <PageHeader title="Candidate portal" subtitle="Examinations assigned to your account, active attempts, and published results." />
            </div>
          </div>
        </div>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Card className="overview-glow-card">
            <p className="text-xs font-medium uppercase tracking-wide text-muted">Assigned examinations</p>
            <p className="mt-2 text-2xl font-bold tabular-nums text-ink">{examList.length}</p>
          </Card>
          <Card className="overview-glow-card">
            <p className="text-xs font-medium uppercase tracking-wide text-muted">Available to start</p>
            <p className="mt-2 text-2xl font-bold tabular-nums text-brand">{availableCount}</p>
          </Card>
          <Card className="overview-glow-card">
            <p className="text-xs font-medium uppercase tracking-wide text-muted">Active attempts</p>
            <p className="mt-2 text-2xl font-bold tabular-nums text-warning">{activeCount}</p>
          </Card>
          <Card className="overview-glow-card">
            <p className="text-xs font-medium uppercase tracking-wide text-muted">Completed attempts</p>
            <p className="mt-2 text-2xl font-bold tabular-nums text-success">{completedCount}</p>
          </Card>
        </div>
        {exams.isLoading ? <LoadingRows count={5} /> : examList.length === 0 ? <EmptyState message="No examinations have been assigned to you." /> : (
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {examList.map((exam) => (
              <Card key={exam.id} title={exam.title} className="exam-lobby-card flex flex-col hover:border-brand/35 hover:shadow-card-hover">
                <p className="flex-1 text-sm leading-relaxed text-muted">{exam.description ?? exam.instructions ?? 'No instructions supplied.'}</p>
                <div className="mt-4 space-y-1.5 rounded-xl bg-surface-2/70 p-3 text-xs text-muted">
                  <p className="font-medium text-ink">{exam.durationMinutes} minutes · {exam.totalMarks} marks</p>
                  <p>Attempts used: {exam.attemptsUsed} / {exam.maxAttempts}</p>
                  {!exam.available && <p className="font-medium text-danger">{exam.reason}</p>}
                </div>
                <div className="mt-4 flex flex-wrap gap-2">
                  {exam.inProgressAttemptId ? (
                    <Button disabled={start.isPending} onClick={() => { setReceipt(null); setAttemptId(exam.inProgressAttemptId!); }}>
                      Resume examination
                    </Button>
                  ) : (
                    <Button disabled={!exam.available || start.isPending} onClick={() => start.mutate(exam.id)}>
                      Start examination
                    </Button>
                  )}
                  {exam.latestAttemptId && !exam.inProgressAttemptId && (
                    <Button variant="secondary" onClick={() => { setReceipt(null); setAttemptId(exam.latestAttemptId!); }}>
                      View attempt & result
                    </Button>
                  )}
                </div>
              </Card>
            ))}
          </div>
        )}
        {start.error && <ErrorBanner error={start.error} />}

        <Card title="My attempts & results">
          {history.isLoading ? <LoadingRows count={3} /> : !(history.data?.length) ? (
            <EmptyState message="You have not started any examinations yet." />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-line text-xs uppercase tracking-wide text-muted">
                    <th className="py-2">Examination</th>
                    <th className="py-2">Attempt</th>
                    <th className="py-2">Status</th>
                    <th className="py-2">Submitted</th>
                    <th className="py-2">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {history.data.map((row) => (
                    <tr key={row.id} className="border-b border-line/60 last:border-0">
                      <td className="py-2 font-medium">{row.examinationTitle}</td>
                      <td className="py-2">#{row.attemptNumber}</td>
                      <td className="py-2"><Badge tone={statusTone(row.status)}>{row.status}</Badge></td>
                      <td className="py-2 text-xs text-muted">{row.submittedAt ? new Date(row.submittedAt).toLocaleString() : '—'}</td>
                      <td className="py-2">
                        <Button variant="ghost" onClick={() => { setReceipt(null); setAttemptId(row.id); }}>
                          {row.status === 'IN_PROGRESS' ? 'Resume' : 'View'}
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      </div>
    );
  }

  if (attempt.isLoading || !attempt.data) return <LoadingRows count={8} />;

  const view = attempt.data;
  const isActive = view.status === 'IN_PROGRESS';
  const suspensionRemaining = view.suspendedUntil
    ? Math.max(0, Date.parse(view.suspendedUntil) - now)
    : 0;
  const isSuspended = isActive && suspensionRemaining > 0;
  const submitted = view.status === 'SUBMITTED' || view.status === 'AUTO_SUBMITTED';
  const resultError = result.error as ApiError | null;
  const resultPending = resultError?.status === 404;

  const isAnswered = (questionId: string) => {
    const val = answers[questionId];
    if (val === undefined || val === null || val === '') return false;
    if (Array.isArray(val)) return val.length > 0;
    return true;
  };
  const paletteState = (questionId: string): 'unvisited' | 'unanswered' | 'answered' | 'review' | 'answered-review' => {
    const answered = isAnswered(questionId);
    const flagged = Boolean(markedForReview[questionId]);
    if (answered && flagged) return 'answered-review';
    if (flagged) return 'review';
    if (answered) return 'answered';
    if (visited[questionId]) return 'unanswered';
    return 'unvisited';
  };
  const jumpToQuestion = (idx: number) => {
    const bounded = Math.max(0, Math.min(view.questions.length - 1, idx));
    setCurrentIndex(bounded);
    const q = view.questions[bounded];
    if (q) setVisited((curr) => (curr[q.id] ? curr : { ...curr, [q.id]: true }));
  };
  const answeredCount = view.questions.filter((q) => isAnswered(q.id)).length;
  const reviewCount = view.questions.filter((q) => Boolean(markedForReview[q.id])).length;
  const unansweredCount = view.questions.length - answeredCount;
  const hasUnsaved = Object.values(dirty).some(Boolean);
  const lowTime = isActive && remaining > 0 && remaining <= 300;
  const activeQuestions = isActive && viewMode === 'single' && view.questions[currentIndex]
    ? [{ question: view.questions[currentIndex]!, index: currentIndex }]
    : view.questions.map((question, index) => ({ question, index }));

  return (
    <div className="space-y-5">
      {sessionConflict && (
        <div
          role="alert"
          className="rounded-xl border border-warning/40 bg-warning/10 p-3 text-xs text-ink"
        >
          This examination was opened in another tab or device. Only one active session is permitted;
          close the duplicate window and contact your instructor if this was unexpected. The event has
          been recorded as an advisory integrity signal for review.
        </div>
      )}
      {/* Distraction-free sticky examination header */}
      <div className="sticky top-16 z-10 -mx-1 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-surface px-4 py-3 shadow-card">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="truncate text-lg font-bold tracking-tight text-ink sm:text-xl">{view.title}</h1>
            <Badge tone={statusTone(view.status)} dot>{view.status}</Badge>
          </div>
          <p className="mt-0.5 text-xs text-muted">
            Attempt {view.attemptNumber} · {answeredCount}/{view.questions.length} answered
            {hasUnsaved ? ' · Saving changes…' : save.isPending ? ' · Syncing…' : isActive ? ' · All saved' : ''}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          {isActive && (
            <div
              aria-live="polite"
              className={`exam-timer flex items-center gap-2 rounded-xl border px-3.5 py-2 text-sm font-bold tabular-nums ${
                lowTime
                  ? 'exam-timer-low border-danger/40 bg-danger/10 text-danger'
                  : 'border-line bg-surface-2 text-ink'
              }`}
              title={view.serverEndAt ? `Server deadline: ${new Date(view.serverEndAt).toLocaleString()}` : undefined}
            >
              <Clock size={15} className={lowTime ? 'text-danger' : 'text-brand'} aria-hidden="true" />
              <svg className="timer-seal" viewBox="0 0 26 26" aria-hidden="true">
                <circle cx="13" cy="13" r="11" pathLength="100" />
              </svg>
              <span>{formatDuration(remaining)}</span>
            </div>
          )}
          {isActive && (
            <Button
              variant={attendanceQuery.data?.alreadyMarked ? 'secondary' : 'outline'}
              onClick={() => {
                setAttendanceError(null);
                setAttendanceNotice(null);
                setAttendanceModalOpen(true);
              }}
            >
              <CheckCircle2 size={14} className={attendanceQuery.data?.alreadyMarked ? 'text-success' : ''} />
              {attendanceQuery.data?.alreadyMarked ? 'Attendance marked' : 'Mark Attendance'}
            </Button>
          )}
          <Button variant="secondary" onClick={() => { setAttemptId(null); setReceipt(null); }}>
            Back to exams
          </Button>
        </div>
      </div>

      {view.instructions && (
        <details className="exam-instructions-box text-sm">
          <summary className="cursor-pointer font-semibold text-ink">Examination instructions</summary>
          <p className="mt-3 whitespace-pre-wrap break-words text-sm leading-relaxed text-muted">{view.instructions}</p>
        </details>
      )}
      {isSuspended && (
        <Card title="Temporary examination suspension">
          <p className="text-sm text-muted">
            An authorised monitor has temporarily suspended this attempt. You can continue in {formatDuration(Math.ceil(suspensionRemaining / 1000))}.
          </p>
        </Card>
      )}
      {save.error && <ErrorBanner error={save.error} />}
      {submit.error && <ErrorBanner error={submit.error} />}

      <div className={isActive ? 'grid gap-5 lg:grid-cols-[minmax(0,1fr)_280px]' : 'space-y-4'}>
        <div className="space-y-4">
          {isActive && view.questions.length > 1 && (
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="text-muted">
                {viewMode === 'single'
                  ? `Question ${currentIndex + 1} of ${view.questions.length}`
                  : `Showing all ${view.questions.length} questions`}
              </span>
              <div className="inline-flex rounded-xl border border-line bg-surface p-0.5">
                <button
                  type="button"
                  onClick={() => setViewMode('single')}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 font-medium transition ${
                    viewMode === 'single' ? 'bg-brand text-on-brand' : 'text-muted hover:text-ink'
                  }`}
                >
                  <LayoutGrid size={13} /> Focused
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('all')}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 font-medium transition ${
                    viewMode === 'all' ? 'bg-brand text-on-brand' : 'text-muted hover:text-ink'
                  }`}
                >
                  <List size={13} /> All
                </button>
              </div>
            </div>
          )}

          {activeQuestions.map(({ question, index }) => {
            const flagged = Boolean(markedForReview[question.id]);
            return (
              <Card
                key={question.id}
                title={`Question ${index + 1}`}
                subtitle={`${question.type.replace(/_/g, ' ')} · ${question.marks} mark${question.marks === 1 ? '' : 's'}${question.negativeMarks ? ` · -${question.negativeMarks} negative` : ''}`}
                action={
                  isActive ? (
                    <Badge tone={flagged ? 'warning' : isAnswered(question.id) ? 'success' : 'neutral'} dot>
                      {flagged ? 'Marked for review' : isAnswered(question.id) ? 'Answered' : 'Unanswered'}
                    </Badge>
                  ) : undefined
                }
              >
                <p className="mb-4 whitespace-pre-wrap text-[15px] font-medium leading-relaxed text-ink">{question.prompt}</p>
                <AnswerInput
                  question={question}
                  value={answers[question.id]}
                  disabled={!isActive || isSuspended}
                  onChange={(value) => {
                    updateAnswer(question.id, value);
                    setVisited((curr) => (curr[question.id] ? curr : { ...curr, [question.id]: true }));
                  }}
                />
                {isActive && (
                  <div className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-line/70 pt-4">
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        variant="secondary"
                        disabled={isSuspended || save.isPending || !dirty[question.id]}
                        onClick={() => save.mutate({ questionId: question.id, value: answers[question.id] })}
                      >
                        <CheckCircle2 size={14} /> Save answer
                      </Button>
                      <Button
                        variant={flagged ? 'outline' : 'ghost'}
                        disabled={isSuspended}
                        onClick={() => setMarkedForReview((curr) => ({ ...curr, [question.id]: !curr[question.id] }))}
                      >
                        <Flag size={14} /> {flagged ? 'Unmark review' : 'Mark for review'}
                      </Button>
                      {isAnswered(question.id) && (
                        <Button
                          variant="ghost"
                          disabled={isSuspended}
                          onClick={() => updateAnswer(question.id, '')}
                        >
                          <Eraser size={14} /> Clear response
                        </Button>
                      )}
                    </div>
                    {dirty[question.id] && <span className="text-xs text-muted">Saving shortly…</span>}
                  </div>
                )}
              </Card>
            );
          })}

          {isActive && viewMode === 'single' && view.questions.length > 1 && (
            <div className="flex items-center justify-between gap-2">
              <Button variant="secondary" disabled={currentIndex <= 0} onClick={() => jumpToQuestion(currentIndex - 1)}>
                <ChevronLeft size={16} /> Previous
              </Button>
              <Button variant="secondary" disabled={currentIndex >= view.questions.length - 1} onClick={() => jumpToQuestion(currentIndex + 1)}>
                Next <ChevronRight size={16} />
              </Button>
            </div>
          )}

          {isActive && (
            <div className="flex flex-wrap items-center gap-3 pt-1">
              <Button disabled={isSuspended || submit.isPending} onClick={() => setConfirmSubmitOpen(true)}>
                <Send size={15} /> {submit.isPending ? 'Submitting…' : 'Submit examination'}
              </Button>
              <Button variant="secondary" onClick={() => { setAttemptId(null); setReceipt(null); }}>Back to my examinations</Button>
            </div>
          )}
        </div>

        {/* Question navigation palette */}
        {isActive && (
          <aside className="lg:sticky lg:top-36 lg:self-start">
            <Card title="Question palette" subtitle="Select any question to jump directly">
              <div className="grid grid-cols-5 gap-2">
                {view.questions.map((question, idx) => {
                  const st = paletteState(question.id);
                  const current = viewMode === 'single' && idx === currentIndex;
                  return (
                    <button
                      key={question.id}
                      type="button"
                      onClick={() => {
                        setViewMode('single');
                        jumpToQuestion(idx);
                      }}
                      aria-label={`Question ${idx + 1}, ${st.replace('-', ' ')}`}
                      className={`exam-palette-btn exam-palette-${st} ${current ? 'exam-palette-current' : ''}`}
                    >
                      {idx + 1}
                    </button>
                  );
                })}
              </div>
              <dl className="mt-4 space-y-1.5 border-t border-line pt-3 text-[11px] text-muted">
                <div className="flex items-center justify-between">
                  <dt className="flex items-center gap-2"><span className="h-2.5 w-2.5 rounded-sm border border-success/50 bg-success/20" /> Answered</dt>
                  <dd className="font-semibold tabular-nums text-ink">{answeredCount}</dd>
                </div>
                <div className="flex items-center justify-between">
                  <dt className="flex items-center gap-2"><span className="h-2.5 w-2.5 rounded-sm border border-danger/50 bg-danger/15" /> Not answered / Unvisited</dt>
                  <dd className="font-semibold tabular-nums text-ink">{unansweredCount}</dd>
                </div>
                <div className="flex items-center justify-between">
                  <dt className="flex items-center gap-2"><span className="h-2.5 w-2.5 rounded-sm border border-warning/60 bg-warning/20" /> Marked for review</dt>
                  <dd className="font-semibold tabular-nums text-ink">{reviewCount}</dd>
                </div>
              </dl>
              <Button
                className="mt-4 w-full"
                disabled={isSuspended || submit.isPending}
                onClick={() => setConfirmSubmitOpen(true)}
              >
                <Send size={14} /> Finish & submit
              </Button>
            </Card>
          </aside>
        )}
      </div>

      {/* Submission confirmation modal */}
      {confirmSubmitOpen && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="submit-exam-modal-title"
          onClick={() => setConfirmSubmitOpen(false)}
        >
          <div className="modal-panel space-y-4" onClick={(event) => event.stopPropagation()}>
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 id="submit-exam-modal-title" className="text-lg font-bold text-ink">Submit examination?</h2>
                <p className="mt-1 text-xs text-muted">Once submitted, answers cannot be edited for this attempt.</p>
              </div>
              <button
                type="button"
                aria-label="Close confirmation dialog"
                onClick={() => setConfirmSubmitOpen(false)}
                className="rounded-lg p-1.5 text-muted hover:bg-surface-2 hover:text-ink"
              >
                <X size={18} />
              </button>
            </div>
            <div className="grid grid-cols-3 gap-2.5 text-center">
              <div className="rounded-xl border border-success/25 bg-success/10 p-3">
                <p className="text-lg font-bold tabular-nums text-success">{answeredCount}</p>
                <p className="text-[11px] font-medium text-muted">Answered</p>
              </div>
              <div className="rounded-xl border border-danger/25 bg-danger/10 p-3">
                <p className="text-lg font-bold tabular-nums text-danger">{unansweredCount}</p>
                <p className="text-[11px] font-medium text-muted">Unanswered</p>
              </div>
              <div className="rounded-xl border border-warning/25 bg-warning/10 p-3">
                <p className="text-lg font-bold tabular-nums text-warning">{reviewCount}</p>
                <p className="text-[11px] font-medium text-muted">For review</p>
              </div>
            </div>
            {attendanceQuery.data?.attendanceRequired && !attendanceQuery.data.alreadyMarked && (
              <div className="rounded-xl border border-warning/40 bg-warning/10 p-3 text-xs text-ink">
                <p className="font-semibold">Attendance required before submission</p>
                <p className="mt-1 text-muted">
                  Please click <strong>Mark Attendance</strong> and record your status before submitting this examination.
                </p>
                <Button
                  variant="secondary"
                  className="mt-2"
                  onClick={() => {
                    setConfirmSubmitOpen(false);
                    setAttendanceModalOpen(true);
                  }}
                >
                  Open Mark Attendance
                </Button>
              </div>
            )}
            <div className="flex flex-wrap justify-end gap-2 pt-2">
              <Button variant="secondary" onClick={() => setConfirmSubmitOpen(false)}>
                Continue examination
              </Button>
              <Button
                loading={submit.isPending}
                disabled={
                  isSuspended ||
                  submit.isPending ||
                  Boolean(attendanceQuery.data?.attendanceRequired && !attendanceQuery.data.alreadyMarked)
                }
                onClick={() => submit.mutate()}
              >
                {submit.isPending ? 'Submitting…' : 'Confirm submit'}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Single-student Digital Exam Attendance Modal (only visible when student clicks Mark Attendance) */}
      {attendanceModalOpen && isActive && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="mark-attendance-modal-title"
          onClick={() => setAttendanceModalOpen(false)}
        >
          <div className="modal-panel max-w-lg space-y-4" onClick={(event) => event.stopPropagation()}>
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 id="mark-attendance-modal-title" className="text-lg font-bold text-ink">
                  Mark Exam Attendance
                </h2>
                <p className="mt-1 text-xs text-muted">
                  Personal attendance record only. Select exactly one status for this examination.
                </p>
              </div>
              <button
                type="button"
                aria-label="Close attendance dialog"
                onClick={() => setAttendanceModalOpen(false)}
                className="rounded-lg p-1.5 text-muted hover:bg-surface-2 hover:text-ink"
              >
                <X size={18} />
              </button>
            </div>

            {attendanceQuery.isLoading ? (
              <LoadingRows count={3} />
            ) : !attendanceQuery.data ? (
              <p className="text-sm text-danger">Unable to load your attendance record. Please try again.</p>
            ) : !attendanceQuery.data.hasSheet ? (
              <p className="rounded-xl border border-line bg-surface-2 p-3 text-sm text-muted">
                No attendance sheet has been uploaded by your organisation for this examination yet.
              </p>
            ) : (
              <div className="space-y-4">
                <div className="grid gap-3 rounded-xl border border-line bg-surface-2/60 p-3.5 text-xs sm:grid-cols-2">
                  <div>
                    <p className="text-muted">Student Name</p>
                    <p className="mt-0.5 text-sm font-semibold text-ink">{attendanceQuery.data.studentName}</p>
                  </div>
                  <div>
                    <p className="text-muted">Roll Number</p>
                    <p className="mt-0.5 font-mono text-sm font-semibold text-ink">{attendanceQuery.data.rollNumber}</p>
                  </div>
                  <div className="sm:col-span-2">
                    <p className="text-muted">Examination</p>
                    <p className="mt-0.5 text-sm font-medium text-ink">{attendanceQuery.data.examinationTitle}</p>
                  </div>
                </div>

                {attendanceNotice && (
                  <p className="rounded-xl border border-success/30 bg-success/10 px-3 py-2 text-xs text-success">
                    {attendanceNotice}
                  </p>
                )}
                {attendanceError && (
                  <p className="rounded-xl border border-danger/30 bg-danger/10 px-3 py-2 text-xs text-danger">
                    {attendanceError}
                  </p>
                )}

                {attendanceQuery.data.alreadyMarked ? (
                  <div className="rounded-xl border border-success/30 bg-success/10 p-4 text-sm text-ink">
                    <p className="font-semibold text-success">Attendance already recorded</p>
                    <p className="mt-1 text-xs text-muted">
                      Selected status:{' '}
                      <strong className="text-ink">
                        {attendanceQuery.data.markedStatus
                          ? EXAM_ATTENDANCE_STATUS_LABELS[attendanceQuery.data.markedStatus]
                          : 'Recorded'}
                      </strong>
                      {attendanceQuery.data.markedAt
                        ? ` · ${new Date(attendanceQuery.data.markedAt).toLocaleString()}`
                        : ''}
                    </p>
                    <p className="mt-1 text-[11px] text-muted">
                      Attendance cannot be changed once submitted. You may now proceed to submit your examination when ready.
                    </p>
                  </div>
                ) : !attendanceQuery.data.eligibleToMark ? (
                  <div className="rounded-xl border border-warning/40 bg-warning/10 p-4 text-xs text-ink">
                    <p className="font-semibold">Attendance marking is not yet unlocked</p>
                    <p className="mt-1 text-muted">
                      Attendance can only be marked after half of the exam duration ({attendanceQuery.data.halfDurationMinutes} min of {attendanceQuery.data.durationMinutes} min) has elapsed, verified by the server clock.
                    </p>
                    <p className="mt-2 font-mono text-sm font-bold text-warning">
                      Unlocks in approximately {formatDuration(attendanceQuery.data.secondsUntilUnlock)}
                    </p>
                  </div>
                ) : (
                  <fieldset className="space-y-2">
                    <legend className="text-xs font-semibold uppercase tracking-wide text-muted">
                      Select exactly one Exam Status
                    </legend>
                    <div className="grid gap-2 sm:grid-cols-2">
                      {EXAM_ATTENDANCE_STATUSES.map((st) => {
                        const checked = selectedAttendanceStatus === st;
                        return (
                          <label
                            key={st}
                            className={`flex cursor-pointer items-center gap-2.5 rounded-xl border p-3 text-sm font-medium transition ${
                              checked
                                ? 'border-brand bg-brand/10 text-ink'
                                : 'border-line bg-surface hover:border-brand/40 text-muted'
                            }`}
                          >
                            <input
                              type="radio"
                              name="exam-attendance-status"
                              value={st}
                              checked={checked}
                              onChange={() => setSelectedAttendanceStatus(st)}
                            />
                            <span>{EXAM_ATTENDANCE_STATUS_LABELS[st]}</span>
                          </label>
                        );
                      })}
                    </div>
                  </fieldset>
                )}

                <div className="flex flex-wrap justify-end gap-2 pt-2">
                  <Button variant="secondary" onClick={() => setAttendanceModalOpen(false)}>
                    Close
                  </Button>
                  {!attendanceQuery.data.alreadyMarked && attendanceQuery.data.eligibleToMark && (
                    <Button
                      disabled={!selectedAttendanceStatus || markAttendance.isPending}
                      onClick={() => {
                        if (selectedAttendanceStatus) markAttendance.mutate(selectedAttendanceStatus);
                      }}
                    >
                      {markAttendance.isPending ? 'Saving attendance…' : 'Submit attendance'}
                    </Button>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {receipt && (
        <Card title="Submission receipt">
          <p className="text-sm">Receipt <code className="font-mono text-xs">{receipt.receiptHash}</code></p>
          <p className="mt-1 text-xs text-muted">
            Submitted {new Date(receipt.submittedAt).toLocaleString()}
            {!receipt.resultHidden && receipt.score !== null && (
              <> · score {receipt.score}{receipt.totalMarks !== null ? ` / ${receipt.totalMarks}` : ''}</>
            )}
          </p>
        </Card>
      )}

      {submitted && (
        <Card title="Result">
          {result.isLoading ? (
            <LoadingRows count={3} />
          ) : result.data ? (
            <div className="space-y-4">
              <div className="flex flex-wrap justify-end gap-2">
                <Button
                  variant="secondary"
                  disabled={downloadingFormat !== null}
                  onClick={() => {
                    if (!attemptId) return;
                    setDownloadingFormat('xlsx');
                    setDownloadError(null);
                    void apiDownloadFile(`/candidate/attempts/${encodeURIComponent(attemptId)}/result/download`, {
                      defaultFileName: 'my-exam-result.xlsx',
                    })
                      .then(({ blob, fileName }) => saveBlobAsFile(blob, fileName))
                      .catch((error) => setDownloadError(error instanceof Error ? error.message : 'Unable to download Excel scorecard'))
                      .finally(() => setDownloadingFormat(null));
                  }}
                >
                  {downloadingFormat === 'xlsx' ? 'Preparing Excel…' : 'Download scorecard (.xlsx)'}
                </Button>
                <Button
                  variant="secondary"
                  disabled={downloadingFormat !== null}
                  onClick={() => {
                    if (!attemptId) return;
                    setDownloadingFormat('pdf');
                    setDownloadError(null);
                    void apiDownloadFile(`/candidate/attempts/${encodeURIComponent(attemptId)}/result/download-pdf`, {
                      defaultFileName: 'my-exam-result.pdf',
                    })
                      .then(({ blob, fileName }) => saveBlobAsFile(blob, fileName))
                      .catch((error) => setDownloadError(error instanceof Error ? error.message : 'Unable to download PDF scorecard'))
                      .finally(() => setDownloadingFormat(null));
                  }}
                >
                  {downloadingFormat === 'pdf' ? 'Preparing PDF…' : 'Download PDF'}
                </Button>
                <Button variant="ghost" onClick={() => window.print()}>
                  Print
                </Button>
                <Button
                  variant="outline"
                  onClick={() => {
                    setReevalNotice(null);
                    setReevalOpen((open) => !open);
                  }}
                >
                  Request re-evaluation
                </Button>
              </div>
              {reevalNotice && (
                <p className="rounded-lg border border-success/30 bg-success/10 px-3 py-2 text-xs text-success">
                  {reevalNotice}
                </p>
              )}
              {reevalOpen && (
                <div className="space-y-3 rounded-xl border border-line bg-surface-2/60 p-4">
                  <label className="block space-y-1 text-xs font-medium text-ink" htmlFor="reeval-reason">
                    Reason for re-evaluation request
                    <textarea
                      id="reeval-reason"
                      className="input mt-1 w-full"
                      rows={3}
                      value={reevalReason}
                      onChange={(event) => setReevalReason(event.target.value)}
                      placeholder="Explain which question(s) or evaluation you would like reviewed (minimum 10 characters)."
                    />
                  </label>
                  {requestReeval.isError && (
                    <p className="text-xs text-danger">
                      {requestReeval.error instanceof Error ? requestReeval.error.message : 'Could not submit re-evaluation request.'}
                    </p>
                  )}
                  <div className="flex flex-wrap gap-2">
                    <Button
                      loading={requestReeval.isPending}
                      disabled={reevalReason.trim().length < 10 || requestReeval.isPending}
                      onClick={() => requestReeval.mutate()}
                    >
                      Submit request
                    </Button>
                    <Button variant="ghost" onClick={() => setReevalOpen(false)}>Cancel</Button>
                  </div>
                </div>
              )}
              {downloadError && (
                <p className="rounded-lg border border-danger/20 bg-danger/[0.06] px-3 py-2 text-xs text-danger">
                  {downloadError}
                </p>
              )}
              <CandidateResultCard result={result.data} />
            </div>
          ) : resultPending ? (
            <EmptyState message="Result has not been published yet or is awaiting evaluation." />
          ) : result.isError ? (
            <ErrorBanner error={result.error} onRetry={() => void result.refetch()} />
          ) : (
            <EmptyState message="Result has not been published yet." />
          )}
        </Card>
      )}
    </div>
  );
}
