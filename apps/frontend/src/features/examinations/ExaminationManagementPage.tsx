import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { Copy, ExternalLink, GraduationCap } from 'lucide-react';
import {
  ExamStatus,
  ExamType,
  PASSWORD_REQUIREMENTS,
  SecurityProfile,
  isStrongPassword,
  type CandidateCredentialsResult,
  type CandidateView,
  type EligibilityView,
  type ExamView,
  type ExaminationStudentLoginConfig,
  type ExaminationAccessLinkView,
  type QuestionBankItemView,
  type QuestionBankView,
  type ResultDisplayConfig,
  type ResultLinkView,
} from '@examnexus/shared';
import { apiGet, apiPatch, apiPost } from '../../lib/api-client';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { EmptyState, ErrorBanner, LoadingRows, PageHeader, statusTone } from '../../components/ui/DataState';
import { PasswordInput } from '../../components/ui/PasswordInput';

const EXAM_TYPES = Object.values(ExamType);
const SECURITY_PROFILES = Object.values(SecurityProfile);
const DEFAULT_EXAM_LOGIN_CONFIG: ExaminationStudentLoginConfig = {
  identifierType: 'ROLL_NUMBER',
  identifierLabel: null,
  passwordMode: 'EXISTING',
  passwordPrefix: '',
  passwordSuffix: '',
  passwordPattern: '{ROLL_NUMBER}',
  passwordRule: {
    minLength: 8,
    requireUppercase: true,
    requireLowercase: true,
    requireNumber: true,
    requireSymbol: true,
  },
  requirePasswordChangeOnFirstLogin: true,
};

const ALLOWED_STATUS_TRANSITIONS: Record<string, string[]> = {
  DRAFT: ['SCHEDULED', 'CANCELLED', 'ARCHIVED'],
  SCHEDULED: ['LIVE', 'PAUSED', 'COMPLETED', 'CANCELLED'],
  LIVE: ['PAUSED', 'COMPLETED', 'CANCELLED'],
  PAUSED: ['LIVE', 'COMPLETED', 'CANCELLED'],
  COMPLETED: ['ARCHIVED'],
  CANCELLED: ['ARCHIVED'],
  ARCHIVED: [],
};

function QuestionPicker({
  banks,
  questions,
  selectedIds,
  onChange,
}: {
  banks: QuestionBankView[];
  questions: QuestionBankItemView[];
  selectedIds: string[];
  onChange: (nextIds: string[]) => void;
}) {
  const [bankFilter, setBankFilter] = useState('');
  const [search, setSearch] = useState('');

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    return questions.filter((q) => {
      if (bankFilter && q.bankId !== bankFilter) return false;
      if (term && !q.prompt.toLowerCase().includes(term) && !(q.tags ?? []).some((t) => t.toLowerCase().includes(term))) {
        return false;
      }
      return true;
    });
  }, [questions, bankFilter, search]);

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const selectedMarks = useMemo(
    () => questions.filter((q) => selectedSet.has(q.id)).reduce((sum, q) => sum + q.marks, 0),
    [questions, selectedSet],
  );

  const toggle = (id: string, checked: boolean) => {
    if (checked) {
      onChange(selectedSet.has(id) ? selectedIds : [...selectedIds, id]);
    } else {
      onChange(selectedIds.filter((item) => item !== id));
    }
  };

  return (
    <div className="space-y-2 rounded-xl border border-line bg-surface-2/40 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs font-medium text-ink">
          Select questions ({selectedIds.length} selected · {selectedMarks} total question marks)
        </p>
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="ghost"
            onClick={() => onChange([...new Set([...selectedIds, ...filtered.map((q) => q.id)])])}
            disabled={filtered.length === 0}
          >
            Select visible ({filtered.length})
          </Button>
          <Button
            type="button"
            variant="ghost"
            onClick={() => onChange([])}
            disabled={selectedIds.length === 0}
          >
            Clear
          </Button>
        </div>
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        <select className="input text-xs" value={bankFilter} onChange={(e) => setBankFilter(e.target.value)}>
          <option value="">All question banks</option>
          {banks.map((bank) => (
            <option key={bank.id} value={bank.id}>
              {bank.name} ({bank.questionCount})
            </option>
          ))}
        </select>
        <input
          className="input text-xs"
          placeholder="Search question prompt or subject tag..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>
      {filtered.length === 0 ? (
        <p className="py-3 text-xs text-muted">No matching questions available. Add or import questions in Question Bank Management.</p>
      ) : (
        <div className="max-h-56 space-y-1.5 overflow-y-auto rounded-lg border border-line bg-surface p-2">
          {filtered.map((q) => (
            <label key={q.id} className="flex cursor-pointer items-start gap-2 rounded-lg p-1.5 text-xs hover:bg-surface-2">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={selectedSet.has(q.id)}
                onChange={(event) => toggle(q.id, event.target.checked)}
              />
              <div className="min-w-0 flex-1">
                <p className="font-medium text-ink">{q.prompt}</p>
                <p className="text-[11px] text-muted">
                  {q.type} · {q.marks} marks · {q.difficulty}
                  {q.tags?.length ? ` · ${q.tags.join(', ')}` : ''}
                </p>
              </div>
            </label>
          ))}
        </div>
      )}
    </div>
  );
}

export function ExaminationManagementPage() {
  const queryClient = useQueryClient();
  const [examForm, setExamForm] = useState({
    title: '',
    type: ExamType.IMMEDIATE as (typeof EXAM_TYPES)[number],
    durationMinutes: 60,
    totalMarks: 100,
    passingMarks: 40,
    negativeMarking: 0,
    maxAttempts: 1,
    category: '',
    timezone: 'UTC',
    instructions: '',
    startsAt: '',
    endsAt: '',
    randomiseQuestions: false,
    randomiseOptions: false,
    securityProfile: 'STANDARD_BROWSER',
    requireFullscreen: false,
    tabSwitchEvents: true,
    reconnectionLimit: 3,
    questionIds: [] as string[],
  });
  const [editingDraftId, setEditingDraftId] = useState<string | null>(null);
  const [draftForm, setDraftForm] = useState({
    title: '',
    durationMinutes: 60,
    totalMarks: 100,
    passingMarks: 40,
    negativeMarking: 0,
    maxAttempts: 1,
    category: '',
    timezone: 'UTC',
    instructions: '',
    securityProfile: 'STANDARD_BROWSER',
    requireFullscreen: false,
    tabSwitchEvents: true,
    reconnectionLimit: 3,
    questionIds: [] as string[],
  });
  const [selectedExamId, setSelectedExamId] = useState('');
  const [loginConfigExamId, setLoginConfigExamId] = useState<string | null>(null);
  const [loginConfigDraft, setLoginConfigDraft] = useState<ExaminationStudentLoginConfig>(DEFAULT_EXAM_LOGIN_CONFIG);
  const [selectedCandidateIds, setSelectedCandidateIds] = useState<string[]>([]);
  const [credentials, setCredentials] = useState({
    candidateId: '',
    email: '',
    password: '',
    mustChangePassword: true,
    sendEmail: true,
  });
  const [issuedCredential, setIssuedCredential] = useState<CandidateCredentialsResult | null>(null);
  const [publishedResultLink, setPublishedResultLink] = useState<ResultLinkView | null>(null);
  const [publishedAccessLink, setPublishedAccessLink] = useState<ExaminationAccessLinkView | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const exams = useQuery({
    queryKey: ['examinations'],
    queryFn: ({ signal }) => apiGet<{ items: ExamView[]; total: number }>('/examinations?pageSize=100', { signal }),
  });
  const banks = useQuery({
    queryKey: ['examinations', 'banks'],
    queryFn: ({ signal }) => apiGet<QuestionBankView[]>('/examinations/question-banks', { signal }),
  });
  const questions = useQuery({
    queryKey: ['examinations', 'questions'],
    queryFn: ({ signal }) => apiGet<QuestionBankItemView[]>('/examinations/questions', { signal }),
  });
  const candidates = useQuery({
    queryKey: ['examinations', 'candidates'],
    queryFn: ({ signal }) => apiGet<{ items: CandidateView[]; total: number }>('/organisations/me/candidates?pageSize=200', { signal }),
  });
  const resultSettings = useQuery({
    queryKey: ['tenant', 'result-settings'],
    queryFn: ({ signal }) => apiGet<ResultDisplayConfig>('/organisations/me/result-settings', { signal }),
  });
  const eligibility = useQuery({
    queryKey: ['examinations', 'eligibility', selectedExamId],
    enabled: Boolean(selectedExamId),
    queryFn: ({ signal }) => apiGet<EligibilityView[]>(`/examinations/${selectedExamId}/eligibility`, { signal }),
  });

  useEffect(() => {
    if (!eligibility.data) return;
    setSelectedCandidateIds(eligibility.data.filter((row) => row.eligible).map((row) => row.candidateId));
  }, [eligibility.data]);

  const refreshExams = () => queryClient.invalidateQueries({ queryKey: ['examinations'] });

  const createExam = useMutation({
    mutationFn: () =>
      apiPost<ExamView>('/examinations', {
        title: examForm.title,
        type: examForm.type,
        durationMinutes: Number(examForm.durationMinutes),
        totalMarks: Number(examForm.totalMarks),
        passingMarks: Number(examForm.passingMarks),
        negativeMarking: Number(examForm.negativeMarking),
        maxAttempts: Number(examForm.maxAttempts),
        category: examForm.category.trim() || undefined,
        timezone: examForm.timezone.trim() || 'UTC',
        instructions: examForm.instructions.trim() || undefined,
        startsAt: examForm.startsAt ? new Date(examForm.startsAt).toISOString() : undefined,
        endsAt: examForm.endsAt ? new Date(examForm.endsAt).toISOString() : undefined,
        randomiseQuestions: examForm.randomiseQuestions,
        randomiseOptions: examForm.randomiseOptions,
        securityPolicy: {
          profile: examForm.securityProfile,
          requireFullscreen: examForm.requireFullscreen,
          tabSwitchEvents: examForm.tabSwitchEvents,
          reconnectionLimit: Number(examForm.reconnectionLimit),
        },
        sections: examForm.questionIds.length
          ? [{ name: 'Main', marks: Number(examForm.totalMarks), questionIds: examForm.questionIds }]
          : [],
      }),
    onSuccess: async () => {
      setNotice('Examination draft created with selected questions.');
      setExamForm({
        title: '',
        type: ExamType.IMMEDIATE,
        durationMinutes: 60,
        totalMarks: 100,
        passingMarks: 40,
        negativeMarking: 0,
        maxAttempts: 1,
        category: '',
        timezone: 'UTC',
        instructions: '',
        startsAt: '',
        endsAt: '',
        randomiseQuestions: false,
        randomiseOptions: false,
        securityProfile: 'STANDARD_BROWSER',
        requireFullscreen: false,
        tabSwitchEvents: true,
        reconnectionLimit: 3,
        questionIds: [],
      });
      await refreshExams();
    },
  });

  const updateDraft = useMutation({
    mutationFn: () =>
      apiPatch<ExamView>(`/examinations/${editingDraftId}`, {
        title: draftForm.title,
        durationMinutes: Number(draftForm.durationMinutes),
        totalMarks: Number(draftForm.totalMarks),
        passingMarks: Number(draftForm.passingMarks),
        negativeMarking: Number(draftForm.negativeMarking),
        maxAttempts: Number(draftForm.maxAttempts),
        category: draftForm.category.trim() || undefined,
        timezone: draftForm.timezone.trim() || 'UTC',
        instructions: draftForm.instructions.trim() || undefined,
        securityPolicy: {
          profile: draftForm.securityProfile,
          requireFullscreen: draftForm.requireFullscreen,
          tabSwitchEvents: draftForm.tabSwitchEvents,
          reconnectionLimit: Number(draftForm.reconnectionLimit),
        },
        sections: draftForm.questionIds.length
          ? [{ name: 'Main', marks: Number(draftForm.totalMarks), questionIds: draftForm.questionIds }]
          : [],
      }),
    onSuccess: async () => {
      setNotice('Draft examination and question associations saved.');
      setEditingDraftId(null);
      await refreshExams();
    },
  });

  const saveLoginConfig = useMutation({
    mutationFn: () =>
      apiPatch<ExamView>(`/examinations/${loginConfigExamId}/student-login-config`, loginConfigDraft),
    onSuccess: async (updated) => {
      setNotice(`Student login configuration saved for "${updated.title}".`);
      await refreshExams();
    },
  });

  const saveResultDisplayMode = useMutation({
    mutationFn: (showResultImmediately: boolean) =>
      apiPatch<ResultDisplayConfig>('/organisations/me/result-settings', {
        ...(resultSettings.data ?? {}),
        showResultImmediately,
      }),
    onSuccess: async (updated) => {
      setNotice(
        updated.showResultImmediately
          ? 'Result display configured: scores will be shown immediately after examination submission.'
          : 'Result display configured: scores will NOT be shown immediately after submission.',
      );
      await queryClient.invalidateQueries({ queryKey: ['tenant', 'result-settings'] });
    },
  });

  const publishExam = useMutation({
    mutationFn: (id: string) => apiPost<ExamView>(`/examinations/${id}/publish`),
    onSuccess: async (publishedExam) => {
      setPublishedResultLink(publishedExam.activeResultLink ?? null);
      setPublishedAccessLink(publishedExam.activeExaminationLink ?? null);
      setNotice(
        publishedExam.activeExaminationLink && publishedExam.activeResultLink
          ? `Examination "${publishedExam.title}" published. Its examination-access and result links are now active.`
          : publishedExam.activeExaminationLink
            ? `Examination "${publishedExam.title}" published. Its examination-access link is now active.`
            : publishedExam.activeResultLink
              ? `Examination "${publishedExam.title}" published. A 27-day student result link was automatically activated.`
              : 'Examination published; questions are now frozen in a version snapshot.',
      );
      await refreshExams();
    },
  });

  const regenerateAccessLink = useMutation({
    mutationFn: (id: string) => apiPost<ExaminationAccessLinkView>(`/examinations/${id}/access-link`),
    onSuccess: async (link) => {
      setPublishedAccessLink(link);
      setPublishedResultLink(null);
      setNotice(`New examination-access link generated: ${window.location.origin}${link.accessPath}`);
      await refreshExams();
    },
  });

  const setStatus = useMutation({
    mutationFn: ({ id, status }: { id: string; status: string }) => apiPost(`/examinations/${id}/status`, { status }),
    onSuccess: async () => {
      setNotice('Examination status updated.');
      await refreshExams();
    },
  });

  const saveEligibility = useMutation({
    mutationFn: () =>
      apiPost(`/examinations/${selectedExamId}/eligibility`, {
        candidateIds: selectedCandidateIds,
        replace: true,
      }),
    onSuccess: async () => {
      setNotice('Eligibility list updated.');
      await queryClient.invalidateQueries({ queryKey: ['examinations', 'eligibility', selectedExamId] });
    },
  });

  const createCredentials = useMutation({
    mutationFn: (reset: boolean) => {
      const path = reset
        ? `/examinations/candidates/${credentials.candidateId}/credentials/reset`
        : `/examinations/candidates/${credentials.candidateId}/credentials`;
      return apiPost<CandidateCredentialsResult>(path, {
        email: credentials.email,
        password: credentials.password,
        mustChangePassword: credentials.mustChangePassword,
        sendEmail: credentials.sendEmail,
      });
    },
    onSuccess: (result) => {
      setIssuedCredential(result);
      setNotice(`Candidate portal credentials ${result.emailNotificationStatus === 'SENT' ? 'enabled and emailed' : 'enabled'}.`);
      setCredentials({ ...credentials, password: '' });
      void queryClient.invalidateQueries({ queryKey: ['examinations', 'candidates'] });
    },
  });

  if (exams.isError || banks.isError || questions.isError || candidates.isError) {
    return (
      <ErrorBanner
        error={exams.error ?? banks.error ?? questions.error ?? candidates.error}
        onRetry={() => {
          void exams.refetch();
          void banks.refetch();
          void questions.refetch();
          void candidates.refetch();
        }}
      />
    );
  }

  const items = exams.data?.items ?? [];
  const allQuestions = questions.data ?? [];
  const allBanks = banks.data ?? [];
  const actionError =
    createExam.error ??
    updateDraft.error ??
    publishExam.error ??
    regenerateAccessLink.error ??
    setStatus.error ??
    saveEligibility.error ??
    saveLoginConfig.error ??
    saveResultDisplayMode.error ??
    createCredentials.error;
  const resultDisplayConfigured = typeof resultSettings.data?.showResultImmediately === 'boolean';

  const selectedCandidate = (candidates.data?.items ?? []).find((c) => c.id === credentials.candidateId);
  const selectedCreateMarks = allQuestions
    .filter((q) => examForm.questionIds.includes(q.id))
    .reduce((sum, q) => sum + q.marks, 0);
  const selectedDraftMarks = allQuestions
    .filter((q) => draftForm.questionIds.includes(q.id))
    .reduce((sum, q) => sum + q.marks, 0);

  const openDraftEditor = (exam: ExamView) => {
    const existingIds = exam.sections.flatMap((section) => section.questionIds);
    setEditingDraftId(exam.id);
    const policy = exam.securityPolicy;
    setDraftForm({
      title: exam.title,
      durationMinutes: exam.durationMinutes,
      totalMarks: exam.totalMarks,
      passingMarks: exam.passingMarks ?? 0,
      negativeMarking: exam.negativeMarking ?? 0,
      maxAttempts: exam.maxAttempts ?? 1,
      category: exam.category ?? '',
      timezone: exam.timezone ?? 'UTC',
      instructions: exam.instructions ?? '',
      securityProfile: policy?.profile ?? 'STANDARD_BROWSER',
      requireFullscreen: policy?.requireFullscreen ?? false,
      tabSwitchEvents: policy?.tabSwitchEvents ?? true,
      reconnectionLimit: policy?.reconnectionLimit ?? 3,
      questionIds: existingIds,
    });
  };

  return (
    <div className="space-y-5">
      <div className="exam-hero-3d">
        <span className="exam-3d-orbit hidden sm:block" aria-hidden="true" />
        <div className="relative z-10 flex flex-wrap items-center gap-4">
          <span className="exam-3d-badge shrink-0" aria-hidden="true">
            <GraduationCap size={26} />
          </span>
          <div className="min-w-0 flex-1">
            <PageHeader title="Examination management" subtitle="Create, associate questions, publish and schedule examinations from live question-bank data." />
          </div>
        </div>
      </div>
      {notice && <p className="rounded-lg border border-success/30 bg-success/10 p-3 text-sm text-success">{notice}</p>}
      {(publishedAccessLink || publishedResultLink) && (
        <div className="space-y-3 rounded-xl border border-brand/30 bg-brand/5 p-3 text-xs">
          <p className="font-semibold text-ink">Public student links</p>
          {publishedAccessLink && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-brand/20 pt-2">
              <div>
                <p className="font-medium text-ink">Examination access link</p>
                <p className="mt-0.5 break-all font-mono text-[11px] text-muted">
                  {`${window.location.origin}${publishedAccessLink.accessPath}`}
                </p>
                <p className="mt-0.5 text-[11px] text-muted">
                  Student ID: {publishedAccessLink.identifierLabel} · Password required · Expires{' '}
                  {new Date(publishedAccessLink.expiresAt).toLocaleDateString()}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="secondary"
                  onClick={() => {
                    const url = `${window.location.origin}${publishedAccessLink.accessPath}`;
                    void navigator.clipboard?.writeText(url);
                    setNotice(`Copied examination access link: ${url}`);
                  }}
                >
                  <Copy size={13} /> Copy link
                </Button>
                <Link
                  to={publishedAccessLink.accessPath}
                  className="inline-flex items-center gap-1 rounded border border-line px-2.5 py-1.5 text-xs text-brand no-underline hover:bg-surface-2"
                >
                  <ExternalLink size={13} /> Open portal
                </Link>
              </div>
            </div>
          )}
          {publishedResultLink && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-brand/20 pt-2">
              <div>
                <p className="font-medium text-ink">Student result link</p>
                <p className="mt-0.5 break-all font-mono text-[11px] text-muted">
                  {`${window.location.origin}${publishedResultLink.accessPath}`}
                </p>
                <p className="mt-0.5 text-[11px] text-muted">
                  Required ID: {publishedResultLink.identifierLabel} · Expires{' '}
                  {new Date(publishedResultLink.expiresAt).toLocaleDateString()}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="secondary"
                  onClick={() => {
                    const url = `${window.location.origin}${publishedResultLink.accessPath}`;
                    void navigator.clipboard?.writeText(url);
                    setNotice(`Copied result link: ${url}`);
                  }}
                >
                  <Copy size={13} /> Copy link
                </Button>
                <Link
                  to={publishedResultLink.accessPath}
                  className="inline-flex items-center gap-1 rounded border border-line px-2.5 py-1.5 text-xs text-brand no-underline hover:bg-surface-2"
                >
                  <ExternalLink size={13} /> Open portal
                </Link>
                <Link
                  to="/org/results"
                  className="inline-flex items-center gap-1 rounded border border-line px-2.5 py-1.5 text-xs text-brand no-underline hover:bg-surface-2"
                >
                  Manage links ↗
                </Link>
              </div>
            </div>
          )}
        </div>
      )}
      {actionError && (
        <div className="rounded-xl border border-danger/30 bg-danger/10 p-3 text-sm text-danger">
          <p className="font-semibold">Action could not be completed</p>
          <p className="mt-1 text-xs">{actionError instanceof Error ? actionError.message : 'Request failed'}</p>
        </div>
      )}
      {(exams.isLoading || banks.isLoading || questions.isLoading || candidates.isLoading) ? <LoadingRows count={8} /> : (
        <>
          <Card
            title="Mandatory pre-publication result display setting"
            subtitle="Configure whether student scores are displayed immediately upon submission before publishing any examination."
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  variant={resultSettings.data?.showResultImmediately === true ? 'primary' : 'secondary'}
                  disabled={saveResultDisplayMode.isPending}
                  onClick={() => saveResultDisplayMode.mutate(true)}
                >
                  Display scores immediately after submission
                </Button>
                <Button
                  type="button"
                  variant={resultSettings.data?.showResultImmediately === false ? 'primary' : 'secondary'}
                  disabled={saveResultDisplayMode.isPending}
                  onClick={() => saveResultDisplayMode.mutate(false)}
                >
                  Do not display scores immediately after submission
                </Button>
              </div>
              <div className="flex items-center gap-3 text-xs">
                <Badge tone={resultDisplayConfigured ? 'success' : 'warning'}>
                  {resultDisplayConfigured
                    ? resultSettings.data?.showResultImmediately
                      ? 'Immediate scores: ON'
                      : 'Immediate scores: HELD'
                    : 'Not configured'}
                </Badge>
                <Link to="/org/results/settings" className="text-brand underline">All result visibility settings ↗</Link>
              </div>
            </div>
          </Card>

          <Card title="Create examination draft">
            <div className="space-y-4">
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                <label className="space-y-1 text-xs text-muted">Title
                  <input className="input w-full" value={examForm.title} onChange={(event) => setExamForm({ ...examForm, title: event.target.value })} />
                </label>
                <label className="space-y-1 text-xs text-muted">Type
                  <select className="input w-full" value={examForm.type} onChange={(event) => setExamForm({ ...examForm, type: event.target.value as typeof examForm.type })}>
                    {EXAM_TYPES.map((type) => <option key={type} value={type}>{type}</option>)}
                  </select>
                </label>
                <label className="space-y-1 text-xs text-muted">Duration (minutes)
                  <input className="input w-full" type="number" min={1} value={examForm.durationMinutes} onChange={(event) => setExamForm({ ...examForm, durationMinutes: Number(event.target.value) })} />
                </label>
                <label className="space-y-1 text-xs text-muted">Total marks
                  <input className="input w-full" type="number" min={0} value={examForm.totalMarks} onChange={(event) => setExamForm({ ...examForm, totalMarks: Number(event.target.value) })} />
                </label>
                <label className="space-y-1 text-xs text-muted">Passing marks
                  <input className="input w-full" type="number" min={0} value={examForm.passingMarks} onChange={(event) => setExamForm({ ...examForm, passingMarks: Number(event.target.value) })} />
                </label>
                <label className="space-y-1 text-xs text-muted">Negative marking (marks per wrong answer)
                  <input className="input w-full" type="number" min={0} step="0.5" value={examForm.negativeMarking} onChange={(event) => setExamForm({ ...examForm, negativeMarking: Number(event.target.value) })} />
                </label>
                <label className="space-y-1 text-xs text-muted">Maximum attempts
                  <input className="input w-full" type="number" min={1} max={50} value={examForm.maxAttempts} onChange={(event) => setExamForm({ ...examForm, maxAttempts: Number(event.target.value) })} />
                </label>
                <label className="space-y-1 text-xs text-muted">Category (optional)
                  <input className="input w-full" value={examForm.category} onChange={(event) => setExamForm({ ...examForm, category: event.target.value })} />
                </label>
                <label className="space-y-1 text-xs text-muted">Timezone
                  <input className="input w-full" value={examForm.timezone} onChange={(event) => setExamForm({ ...examForm, timezone: event.target.value })} />
                </label>
                <label className="space-y-1 text-xs text-muted">Instructions (optional)
                  <input className="input w-full" value={examForm.instructions} onChange={(event) => setExamForm({ ...examForm, instructions: event.target.value })} />
                </label>
                <label className="space-y-1 text-xs text-muted">Window start (optional)
                  <input className="input w-full" type="datetime-local" value={examForm.startsAt} onChange={(event) => setExamForm({ ...examForm, startsAt: event.target.value })} />
                </label>
                <label className="space-y-1 text-xs text-muted">Window end (optional)
                  <input className="input w-full" type="datetime-local" value={examForm.endsAt} onChange={(event) => setExamForm({ ...examForm, endsAt: event.target.value })} />
                </label>
                <div className="flex flex-wrap items-center gap-4 pt-4 text-xs text-muted">
                  <label className="flex items-center gap-1.5">
                    <input type="checkbox" checked={examForm.randomiseQuestions} onChange={(e) => setExamForm({ ...examForm, randomiseQuestions: e.target.checked })} />
                    Randomise questions
                  </label>
                  <label className="flex items-center gap-1.5">
                    <input type="checkbox" checked={examForm.randomiseOptions} onChange={(e) => setExamForm({ ...examForm, randomiseOptions: e.target.checked })} />
                    Randomise options
                  </label>
                </div>
                <div className="grid gap-3 border-t border-line pt-3 sm:grid-cols-2 lg:grid-cols-4">
                  <label className="space-y-1 text-xs text-muted">Security profile
                    <select className="input w-full" value={examForm.securityProfile} onChange={(event) => setExamForm({ ...examForm, securityProfile: event.target.value })}>
                      {SECURITY_PROFILES.map((profile) => <option key={profile} value={profile}>{profile}</option>)}
                    </select>
                  </label>
                  <label className="space-y-1 text-xs text-muted">Reconnection limit
                    <input className="input w-full" type="number" min={0} max={20} value={examForm.reconnectionLimit} onChange={(event) => setExamForm({ ...examForm, reconnectionLimit: Number(event.target.value) })} />
                  </label>
                  <div className="flex flex-wrap items-center gap-4 self-end pb-2 text-xs text-muted">
                    <label className="flex items-center gap-1.5">
                      <input type="checkbox" checked={examForm.requireFullscreen} onChange={(e) => setExamForm({ ...examForm, requireFullscreen: e.target.checked })} />
                      Require fullscreen
                    </label>
                    <label className="flex items-center gap-1.5">
                      <input type="checkbox" checked={examForm.tabSwitchEvents} onChange={(e) => setExamForm({ ...examForm, tabSwitchEvents: e.target.checked })} />
                      Record tab switches
                    </label>
                  </div>
                </div>
              </div>

              <QuestionPicker
                banks={allBanks}
                questions={allQuestions}
                selectedIds={examForm.questionIds}
                onChange={(questionIds) => setExamForm({ ...examForm, questionIds })}
              />

              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
                <span>
                  {allBanks.length} question banks · {allQuestions.length} questions available · Selected marks: {selectedCreateMarks} / {examForm.totalMarks}
                </span>
                {selectedCreateMarks > 0 && selectedCreateMarks !== examForm.totalMarks && (
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => setExamForm({ ...examForm, totalMarks: selectedCreateMarks })}
                  >
                    Match total marks to selected ({selectedCreateMarks})
                  </Button>
                )}
              </div>
              {selectedCreateMarks > examForm.totalMarks && (
                <p className="text-xs text-danger">Selected questions ({selectedCreateMarks} marks) exceed total marks ({examForm.totalMarks}). Adjust total marks before publishing.</p>
              )}
              <Button disabled={createExam.isPending || !examForm.title} onClick={() => createExam.mutate()}>
                Create draft
              </Button>
            </div>
          </Card>

          {editingDraftId && (
            <Card title="Edit draft & manage questions" subtitle="Associate questions before publishing the examination.">
              <div className="space-y-4">
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  <label className="space-y-1 text-xs text-muted">Title
                    <input className="input w-full" value={draftForm.title} onChange={(e) => setDraftForm({ ...draftForm, title: e.target.value })} />
                  </label>
                  <label className="space-y-1 text-xs text-muted">Duration (min)
                    <input className="input w-full" type="number" min={1} value={draftForm.durationMinutes} onChange={(e) => setDraftForm({ ...draftForm, durationMinutes: Number(e.target.value) })} />
                  </label>
                  <label className="space-y-1 text-xs text-muted">Total marks
                    <input className="input w-full" type="number" min={0} value={draftForm.totalMarks} onChange={(e) => setDraftForm({ ...draftForm, totalMarks: Number(e.target.value) })} />
                  </label>
                  <label className="space-y-1 text-xs text-muted">Passing marks
                    <input className="input w-full" type="number" min={0} value={draftForm.passingMarks} onChange={(e) => setDraftForm({ ...draftForm, passingMarks: Number(e.target.value) })} />
                  </label>
                  <label className="space-y-1 text-xs text-muted">Negative marking
                    <input className="input w-full" type="number" min={0} step="0.5" value={draftForm.negativeMarking} onChange={(e) => setDraftForm({ ...draftForm, negativeMarking: Number(e.target.value) })} />
                  </label>
                  <label className="space-y-1 text-xs text-muted">Maximum attempts
                    <input className="input w-full" type="number" min={1} max={50} value={draftForm.maxAttempts} onChange={(e) => setDraftForm({ ...draftForm, maxAttempts: Number(e.target.value) })} />
                  </label>
                  <label className="space-y-1 text-xs text-muted">Category
                    <input className="input w-full" value={draftForm.category} onChange={(e) => setDraftForm({ ...draftForm, category: e.target.value })} />
                  </label>
                  <label className="space-y-1 text-xs text-muted">Timezone
                    <input className="input w-full" value={draftForm.timezone} onChange={(e) => setDraftForm({ ...draftForm, timezone: e.target.value })} />
                  </label>
                  <label className="space-y-1 text-xs text-muted">Security profile
                    <select className="input w-full" value={draftForm.securityProfile} onChange={(e) => setDraftForm({ ...draftForm, securityProfile: e.target.value })}>
                      {SECURITY_PROFILES.map((profile) => <option key={profile} value={profile}>{profile}</option>)}
                    </select>
                  </label>
                  <label className="space-y-1 text-xs text-muted">Reconnection limit
                    <input className="input w-full" type="number" min={0} max={20} value={draftForm.reconnectionLimit} onChange={(e) => setDraftForm({ ...draftForm, reconnectionLimit: Number(e.target.value) })} />
                  </label>
                  <div className="flex flex-wrap items-center gap-4 self-end pb-2 text-xs text-muted">
                    <label className="flex items-center gap-1.5">
                      <input type="checkbox" checked={draftForm.requireFullscreen} onChange={(e) => setDraftForm({ ...draftForm, requireFullscreen: e.target.checked })} />
                      Require fullscreen
                    </label>
                    <label className="flex items-center gap-1.5">
                      <input type="checkbox" checked={draftForm.tabSwitchEvents} onChange={(e) => setDraftForm({ ...draftForm, tabSwitchEvents: e.target.checked })} />
                      Record tab switches
                    </label>
                  </div>
                </div>
                <QuestionPicker
                  banks={allBanks}
                  questions={allQuestions}
                  selectedIds={draftForm.questionIds}
                  onChange={(questionIds) => setDraftForm({ ...draftForm, questionIds })}
                />
                {selectedDraftMarks > draftForm.totalMarks && (
                  <p className="text-xs text-danger">Selected question marks ({selectedDraftMarks}) exceed total marks ({draftForm.totalMarks}).</p>
                )}
                <div className="flex flex-wrap gap-2">
                  <Button disabled={updateDraft.isPending || !draftForm.title} onClick={() => updateDraft.mutate()}>
                    Save draft changes
                  </Button>
                  {selectedDraftMarks > 0 && selectedDraftMarks !== draftForm.totalMarks && (
                    <Button variant="secondary" onClick={() => setDraftForm({ ...draftForm, totalMarks: selectedDraftMarks })}>
                      Match total marks ({selectedDraftMarks})
                    </Button>
                  )}
                  <Button variant="ghost" onClick={() => setEditingDraftId(null)}>Cancel</Button>
                </div>
              </div>
            </Card>
          )}

          {loginConfigExamId && (
            <Card
              title={`Student login configuration — ${items.find((exam) => exam.id === loginConfigExamId)?.title ?? ''}`}
              subtitle="Both the identifier and password mechanism are required before publication. Passwords are hashed per student."
            >
              <div className="space-y-4">
                <p className="text-xs text-muted">
                  An individually assigned candidate password takes priority when present. Prefix/pattern
                  passwords are defaults only for candidates without an individual password; first-login
                  changes replace that examination's default. Existing-password modes require a candidate
                  portal password.
                </p>
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="space-y-1 text-xs text-muted">
                    Default student identifier
                    <select
                      className="input w-full"
                      value={loginConfigDraft.identifierType}
                      onChange={(event) => setLoginConfigDraft({
                        ...loginConfigDraft,
                        identifierType: event.target.value as ExaminationStudentLoginConfig['identifierType'],
                      })}
                    >
                      <option value="ROLL_NUMBER">Roll Number</option>
                      <option value="STUDENT_ID">Student ID</option>
                      <option value="REGISTRATION_NUMBER">Registration Number</option>
                      <option value="CANDIDATE_CODE">Candidate Code</option>
                      <option value="USERNAME">Username</option>
                      <option value="EMAIL">Email address</option>
                      <option value="CUSTOM_IDENTIFIER">Custom identifier</option>
                    </select>
                  </label>
                  {loginConfigDraft.identifierType === 'CUSTOM_IDENTIFIER' && (
                    <label className="space-y-1 text-xs text-muted">
                      Custom identifier field name
                      <input
                        className="input w-full"
                        maxLength={120}
                        value={loginConfigDraft.identifierLabel ?? ''}
                        onChange={(event) => setLoginConfigDraft({ ...loginConfigDraft, identifierLabel: event.target.value })}
                      />
                    </label>
                  )}
                  <label className="space-y-1 text-xs text-muted">
                    Student password mechanism
                    <select
                      className="input w-full"
                      value={loginConfigDraft.passwordMode}
                      onChange={(event) => setLoginConfigDraft({
                        ...loginConfigDraft,
                        passwordMode: event.target.value as ExaminationStudentLoginConfig['passwordMode'],
                      })}
                    >
                      <option value="EXISTING">Student's individual portal password</option>
                      <option value="PREFIX_IDENTIFIER">Prefix/suffix + unique identifier</option>
                      <option value="CUSTOM_PATTERN">Custom pattern with identifier token</option>
                      <option value="CUSTOM_RULE">Existing individual password with custom rules</option>
                    </select>
                  </label>
                </div>
                {loginConfigDraft.passwordMode === 'PREFIX_IDENTIFIER' && (
                  <div className="grid gap-3 sm:grid-cols-2">
                    <label className="space-y-1 text-xs text-muted">
                      Password prefix
                      <input className="input w-full" maxLength={64} value={loginConfigDraft.passwordPrefix} onChange={(event) => setLoginConfigDraft({ ...loginConfigDraft, passwordPrefix: event.target.value })} />
                    </label>
                    <label className="space-y-1 text-xs text-muted">
                      Password suffix
                      <input className="input w-full" maxLength={64} value={loginConfigDraft.passwordSuffix} onChange={(event) => setLoginConfigDraft({ ...loginConfigDraft, passwordSuffix: event.target.value })} />
                    </label>
                    <p className="text-xs text-muted sm:col-span-2">Each student receives a unique password derived from their selected identifier; each stored password is hashed.</p>
                  </div>
                )}
                {loginConfigDraft.passwordMode === 'CUSTOM_PATTERN' && (
                  <label className="block space-y-1 text-xs text-muted">
                    Password pattern
                    <input className="input w-full" maxLength={200} value={loginConfigDraft.passwordPattern} onChange={(event) => setLoginConfigDraft({ ...loginConfigDraft, passwordPattern: event.target.value })} />
                    <span className="block text-[11px]">Use tokens such as {'{ROLL_NUMBER}'}, {'{STUDENT_ID}'}, {'{REGISTRATION_NUMBER}'}, {'{CANDIDATE_CODE}'}, {'{USERNAME}'}, {'{EMAIL}'}, or {'{CUSTOM_IDENTIFIER}'}.</span>
                  </label>
                )}
                {loginConfigDraft.passwordMode === 'CUSTOM_RULE' && (
                  <div className="space-y-2 rounded-lg border border-line p-3">
                    <label className="flex items-center gap-2 text-xs">
                      Minimum password length
                      <input className="input w-20" type="number" min={8} max={128} value={loginConfigDraft.passwordRule.minLength} onChange={(event) => setLoginConfigDraft({
                        ...loginConfigDraft,
                        passwordRule: { ...loginConfigDraft.passwordRule, minLength: Number(event.target.value) },
                      })} />
                    </label>
                    {([
                      ['requireUppercase', 'Require uppercase letter'],
                      ['requireLowercase', 'Require lowercase letter'],
                      ['requireNumber', 'Require number'],
                      ['requireSymbol', 'Require symbol'],
                    ] as const).map(([field, label]) => (
                      <label key={field} className="mr-4 inline-flex items-center gap-2 text-xs">
                        <input
                          type="checkbox"
                          checked={loginConfigDraft.passwordRule[field]}
                          onChange={(event) => setLoginConfigDraft({
                            ...loginConfigDraft,
                            passwordRule: { ...loginConfigDraft.passwordRule, [field]: event.target.checked },
                          })}
                        />
                        {label}
                      </label>
                    ))}
                  </div>
                )}
                <label className="flex items-center gap-2 text-xs text-muted">
                  <input
                    type="checkbox"
                    checked={loginConfigDraft.requirePasswordChangeOnFirstLogin}
                    onChange={(event) => setLoginConfigDraft({
                      ...loginConfigDraft,
                      requirePasswordChangeOnFirstLogin: event.target.checked,
                    })}
                  />
                  Require students to change the configured password on first login
                </label>
                <div className="flex gap-2">
                  <Button disabled={saveLoginConfig.isPending} onClick={() => saveLoginConfig.mutate()}>
                    Save login configuration
                  </Button>
                  <Button variant="ghost" onClick={() => setLoginConfigExamId(null)}>Close</Button>
                </div>
              </div>
            </Card>
          )}

          <Card title="Examinations">
            {items.length === 0 ? <EmptyState message="No examinations yet. Create a draft above." /> : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead><tr className="border-b border-line text-xs uppercase tracking-wide text-muted"><th className="py-2">Title</th><th className="py-2">Status</th><th className="py-2">Version</th><th className="py-2">Questions</th><th className="py-2">Public links</th><th className="py-2">Actions</th></tr></thead>
                  <tbody>
                    {items.map((exam) => {
                      const validTargets = ALLOWED_STATUS_TRANSITIONS[exam.status] ?? [];
                      return (
                        <tr key={exam.id} className="border-b border-line/60 last:border-0">
                          <td className="py-3"><p className="font-medium">{exam.title}</p><p className="text-xs text-muted">{exam.type} · {exam.durationMinutes} min · {exam.totalMarks} marks</p></td>
                          <td className="py-3"><Badge tone={statusTone(exam.status)}>{exam.status}</Badge></td>
                          <td className="py-3">v{exam.version}</td>
                          <td className="py-3">
                            {exam.questionCount}
                            {exam.status === ExamStatus.DRAFT && exam.questionCount === 0 && (
                              <span className="ml-2 text-xs text-warning">Assign questions to publish</span>
                            )}
                          </td>
                          <td className="py-3 text-xs">
                            <div className="space-y-2">
                              {exam.activeExaminationLink ? (
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="rounded bg-brand/10 px-1.5 py-0.5 text-[11px] font-medium text-brand">
                                    Exam · {exam.activeExaminationLink.remainingDays}d left
                                  </span>
                                  <button
                                    type="button"
                                    className="text-brand underline"
                                    onClick={() => {
                                      const url = `${window.location.origin}${exam.activeExaminationLink!.accessPath}`;
                                      void navigator.clipboard?.writeText(url);
                                      setNotice(`Copied examination access link: ${url}`);
                                    }}
                                  >
                                    Copy
                                  </button>
                                  <Link className="text-brand underline" to={exam.activeExaminationLink.accessPath}>
                                    Open
                                  </Link>
                                </div>
                              ) : (
                                <span className="text-muted">Exam link: auto on publish</span>
                              )}
                              {exam.activeResultLink ? (
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="rounded bg-success/10 px-1.5 py-0.5 text-[11px] font-medium text-success">
                                    Result · {exam.activeResultLink.remainingDays}d left
                                  </span>
                                  <button
                                    type="button"
                                    className="text-brand underline"
                                    onClick={() => {
                                      const url = `${window.location.origin}${exam.activeResultLink!.accessPath}`;
                                      void navigator.clipboard?.writeText(url);
                                      setNotice(`Copied result link: ${url}`);
                                    }}
                                  >
                                    Copy
                                  </button>
                                  <Link className="text-brand underline" to={exam.activeResultLink.accessPath}>
                                    Open
                                  </Link>
                                </div>
                              ) : (
                                <Link className="text-xs text-brand underline" to="/org/results">
                                  {exam.publishedAt ? 'Manage result links' : 'Results: auto on publish'}
                                </Link>
                              )}
                            </div>
                          </td>
                          <td className="py-3">
                            <div className="flex flex-wrap items-center gap-2">
                              {exam.status === ExamStatus.DRAFT && (
                                <Button variant="ghost" onClick={() => openDraftEditor(exam)}>
                                  Manage questions
                                </Button>
                              )}
                              <Button
                                variant="ghost"
                                onClick={() => {
                                  setLoginConfigExamId(exam.id);
                                  setLoginConfigDraft(exam.studentLoginConfig ?? {
                                    ...DEFAULT_EXAM_LOGIN_CONFIG,
                                    passwordRule: { ...DEFAULT_EXAM_LOGIN_CONFIG.passwordRule },
                                  });
                                }}
                              >
                                {exam.studentLoginConfig ? 'Edit login' : 'Configure login'}
                              </Button>
                              <Button
                                variant="secondary"
                                disabled={
                                  publishExam.isPending ||
                                  exam.status !== ExamStatus.DRAFT ||
                                  exam.questionCount === 0 ||
                                  !exam.studentLoginConfig ||
                                  !resultDisplayConfigured
                                }
                                title={
                                  !resultDisplayConfigured
                                    ? 'Configure the mandatory score-display setting above before publishing'
                                    : !exam.studentLoginConfig
                                      ? 'Configure the student identifier and password first'
                                      : exam.questionCount === 0
                                        ? 'Add at least one question before publishing'
                                        : undefined
                                }
                                onClick={() => publishExam.mutate(exam.id)}
                              >
                                Publish
                              </Button>
                              {exam.publishedAt && (
                                <Button
                                  variant="ghost"
                                  disabled={regenerateAccessLink.isPending}
                                  title="Close the current access link and generate a new one with the organisation's current student identifier"
                                  onClick={() => regenerateAccessLink.mutate(exam.id)}
                                >
                                  New access link
                                </Button>
                              )}
                              <select
                                className="input max-w-[150px] py-1 text-xs"
                                value={exam.status}
                                onChange={(event) => {
                                  if (event.target.value !== exam.status) {
                                    setStatus.mutate({ id: exam.id, status: event.target.value });
                                  }
                                }}
                              >
                                <option value={exam.status}>{exam.status}</option>
                                {validTargets.map((status) => (
                                  <option key={status} value={status}>→ {status}</option>
                                ))}
                              </select>
                              <Button
                                variant="ghost"
                                disabled={exam.status === ExamStatus.DRAFT}
                                onClick={() => setSelectedExamId(exam.id)}
                              >
                                Eligibility
                              </Button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          <div className="grid gap-4 lg:grid-cols-2">
            <Card title="Candidate eligibility">
              {!selectedExamId ? <EmptyState message="Select a published examination using the Eligibility action." /> : eligibility.isLoading ? <LoadingRows count={4} /> : (
                <div className="space-y-3">
                  <div className="flex items-center justify-between text-xs text-muted">
                    <span>Select candidates eligible for this examination.</span>
                    <button
                      type="button"
                      className="text-brand underline"
                      onClick={() => setSelectedCandidateIds((candidates.data?.items ?? []).map((c) => c.id))}
                    >
                      Select all
                    </button>
                  </div>
                  <div className="max-h-64 space-y-1 overflow-y-auto rounded-lg border border-line p-2">
                    {(candidates.data?.items ?? []).map((candidate) => (
                      <label key={candidate.id} className="flex items-center gap-2 text-sm">
                        <input
                          type="checkbox"
                          checked={selectedCandidateIds.includes(candidate.id)}
                          onChange={(event) => setSelectedCandidateIds((current) => event.target.checked ? [...current, candidate.id] : current.filter((id) => id !== candidate.id))}
                        />
                        {candidate.firstName} {candidate.lastName} <span className="text-xs text-muted">({candidate.candidateCode})</span>
                      </label>
                    ))}
                  </div>
                  <p className="text-xs text-muted">{eligibility.data?.filter((row) => row.eligible).length ?? 0} currently eligible</p>
                  <Button disabled={saveEligibility.isPending} onClick={() => saveEligibility.mutate()}>Save eligibility</Button>
                </div>
              )}
            </Card>

            <Card title="Candidate portal credentials">
              <div className="space-y-3">
                <label className="block space-y-1 text-xs text-muted">Candidate
                  <select
                    className="input w-full"
                    value={credentials.candidateId}
                    onChange={(event) => {
                      const cand = (candidates.data?.items ?? []).find((c) => c.id === event.target.value);
                      setCredentials({
                        ...credentials,
                        candidateId: event.target.value,
                        email: cand?.email ?? credentials.email,
                      });
                    }}
                  >
                    <option value="">Select candidate</option>
                    {(candidates.data?.items ?? []).map((candidate) => (
                      <option key={candidate.id} value={candidate.id}>
                        {candidate.firstName} {candidate.lastName} ({candidate.candidateCode}) {candidate.portalEnabled ? '· Portal Active' : ''}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block space-y-1 text-xs text-muted">Portal email
                  <input className="input w-full" type="email" value={credentials.email} onChange={(event) => setCredentials({ ...credentials, email: event.target.value })} />
                </label>
                <div className="space-y-2 rounded-lg border border-line bg-surface-2/50 p-2.5 text-xs">
                  <label className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={credentials.mustChangePassword}
                      onChange={(e) => setCredentials({ ...credentials, mustChangePassword: e.target.checked })}
                    />
                    Require password change on first login
                  </label>
                  <label className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={credentials.sendEmail}
                      onChange={(e) => setCredentials({ ...credentials, sendEmail: e.target.checked })}
                    />
                    Queue/send credential notification email
                  </label>
                </div>
                <label className="block space-y-1 text-xs text-muted">Unique candidate password
                  <PasswordInput className="input w-full" toggleLabel="candidate password" autoComplete="new-password" value={credentials.password} onChange={(event) => setCredentials({ ...credentials, password: event.target.value })} />
                </label>
                <p className="text-xs text-muted">{PASSWORD_REQUIREMENTS.join(' · ')}</p>
                <Button
                  disabled={
                    createCredentials.isPending ||
                    !credentials.candidateId ||
                    !credentials.email ||
                    !isStrongPassword(credentials.password)
                  }
                  onClick={() => createCredentials.mutate(Boolean(selectedCandidate?.portalEnabled))}
                >
                  {selectedCandidate?.portalEnabled ? 'Update student password' : 'Enable portal access'}
                </Button>
                {issuedCredential && (
                  <div className="rounded-lg border border-brand/30 bg-brand/5 p-3 text-xs">
                    <p className="font-semibold text-brand">Candidate account updated</p>
                    <p className="mt-1">Email: <code className="font-mono">{issuedCredential.email}</code></p>
                    <p className="mt-1 text-muted">Email status: {issuedCredential.emailNotificationStatus ?? 'QUEUED'} · Password excluded from notifications.</p>
                  </div>
                )}
              </div>
            </Card>
          </div>
        </>
      )}
    </div>
  );
}
