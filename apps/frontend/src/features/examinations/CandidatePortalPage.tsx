import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  AttemptSummaryView,
  AttemptView,
  CandidateExamView,
  CandidateResultView,
  QuestionView,
  SubmitReceipt,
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
  const [now, setNow] = useState(() => Date.now());
  const [receipt, setReceipt] = useState<SubmitReceipt | null>(null);
  const expiredSettledRef = useRef<string | null>(null);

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
  const result = useQuery({
    queryKey: ['candidate', 'result', attemptId],
    enabled: Boolean(attemptId) && (attempt.data?.status === 'SUBMITTED' || attempt.data?.status === 'AUTO_SUBMITTED' || Boolean(receipt)),
    retry: false,
    queryFn: ({ signal }) => apiGet<CandidateResultView>(`/candidate/attempts/${attemptId}/result`, { signal }),
  });
  useCandidateProctoring(attemptId, attempt.data?.status === 'IN_PROGRESS');

  useEffect(() => {
    if (!attempt.data) return;
    setAnswers(attempt.data.answers);
    setDirty({});
  }, [attempt.data?.id]);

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
      setReceipt(value);
      void attempt.refetch();
      void result.refetch();
      void queryClient.invalidateQueries({ queryKey: ['candidate', 'attempts'] });
      void queryClient.invalidateQueries({ queryKey: ['candidate', 'exams'] });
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
    return (
      <div className="space-y-5">
        <PageHeader title="Candidate portal" subtitle="Examinations assigned to your account, active attempts, and published results." />
        {exams.isLoading ? <LoadingRows count={5} /> : (exams.data?.length ?? 0) === 0 ? <EmptyState message="No examinations have been assigned to you." /> : (
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {exams.data?.map((exam) => (
              <Card key={exam.id} title={exam.title}>
                <p className="text-sm text-muted">{exam.description ?? exam.instructions ?? 'No instructions supplied.'}</p>
                <div className="mt-3 space-y-1 text-xs text-muted">
                  <p>{exam.durationMinutes} minutes · {exam.totalMarks} marks</p>
                  <p>Attempts used: {exam.attemptsUsed} / {exam.maxAttempts}</p>
                  {!exam.available && <p className="text-danger">{exam.reason}</p>}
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

  return (
    <div className="space-y-5">
      <PageHeader
        title={view.title}
        subtitle={`Attempt ${view.attemptNumber} · server-controlled timer · status ${view.status}`}
        action={
          <div className="flex items-center gap-2">
            <Badge tone={statusTone(view.status)}>{view.status}</Badge>
            <Button variant="secondary" onClick={() => { setAttemptId(null); setReceipt(null); }}>
              Back to examinations
            </Button>
          </div>
        }
      />
      {view.instructions && <Card title="Instructions"><p className="whitespace-pre-wrap text-sm text-muted">{view.instructions}</p></Card>}
      <Card title="Attempt clock">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-3xl font-semibold tabular-nums">{formatDuration(remaining)}</p>
          <p className="text-xs text-muted">The server end time is authoritative: {view.serverEndAt ? new Date(view.serverEndAt).toLocaleString() : 'not set'}</p>
        </div>
      </Card>
      {isSuspended && (
        <Card title="Temporary examination suspension">
          <p className="text-sm text-muted">
            An authorised monitor has temporarily suspended this attempt. You can continue in {formatDuration(Math.ceil(suspensionRemaining / 1000))}.
          </p>
        </Card>
      )}
      {save.error && <ErrorBanner error={save.error} />}
      {submit.error && <ErrorBanner error={submit.error} />}

      {view.questions.map((question, index) => (
        <Card key={question.id} title={`${index + 1}. ${question.prompt}`}>
          <p className="mb-3 text-xs text-muted">{question.type} · {question.marks} marks{question.negativeMarks ? ` · -${question.negativeMarks} for wrong answer` : ''}</p>
          <AnswerInput
            question={question}
            value={answers[question.id]}
            disabled={!isActive || isSuspended}
            onChange={(value) => updateAnswer(question.id, value)}
          />
          {isActive && (
            <div className="mt-3 flex items-center gap-2">
              <Button
                variant="secondary"
                disabled={isSuspended || save.isPending || !dirty[question.id]}
                onClick={() => save.mutate({ questionId: question.id, value: answers[question.id] })}
              >
                Save answer
              </Button>
              {dirty[question.id] && <span className="text-xs text-muted">Saving shortly…</span>}
            </div>
          )}
        </Card>
      ))}

      {isActive && (
        <div className="flex flex-wrap items-center gap-3">
          <Button disabled={isSuspended || submit.isPending} onClick={() => submit.mutate()}>
            {submit.isPending ? 'Submitting…' : 'Submit examination'}
          </Button>
          <Button variant="secondary" onClick={() => { setAttemptId(null); setReceipt(null); }}>Back to my examinations</Button>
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
                  onClick={() => {
                    if (!attemptId) return;
                    void apiDownloadFile(`/candidate/attempts/${encodeURIComponent(attemptId)}/result/download`, {
                      defaultFileName: 'my-exam-result.xlsx',
                    }).then(({ blob, fileName }) => saveBlobAsFile(blob, fileName));
                  }}
                >
                  Download scorecard (.xlsx)
                </Button>
                <Button variant="ghost" onClick={() => window.print()}>
                  Print / Save PDF
                </Button>
              </div>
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
