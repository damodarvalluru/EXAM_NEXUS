import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import {
  Copy,
  Download,
  ExternalLink,
  Link2,
  Pencil,
  RefreshCw,
  Share2,
  ShieldOff,
} from 'lucide-react';
import {
  PERMISSIONS,
  RESULT_IDENTIFIER_LABELS,
  ResultStatus,
  type ExamView,
  type ResultAccessIdentifierType,
  type ResultLinkView,
} from '@examnexus/shared';
import { apiDownloadFile, apiGet, apiPatch, apiPost, saveBlobAsFile } from '../../lib/api-client';
import { hasPermission } from '../../components/auth/PermissionGate';
import { useAuth } from '../auth/AuthProvider';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { EmptyState, LoadingRows, PageHeader, statusTone } from '../../components/ui/DataState';
import { AdvancedErrorBanner, formatDate, Notice, resultTone, useInvalidateAdvanced } from './common';

export interface OrganisationResultRow {
  id: string;
  attemptId: string;
  examinationId: string;
  examinationTitle: string;
  candidateId: string;
  candidateName: string;
  candidateCode: string;
  studentId: string | null;
  rollNumber: string | null;
  registrationNumber: string | null;
  username: string | null;
  customIdentifier: string | null;
  candidateEmail: string;
  departmentName: string | null;
  score: number;
  maxScore: number;
  passingMarks: number | null;
  percentage: number;
  grade: string | null;
  rank: number | null;
  passed: boolean;
  status: string;
  version: number;
  publishedAt: string | null;
  approvedBy: string | null;
  certificateId: string | null;
  certificateVerificationCode: string | null;
  createdAt: string;
  updatedAt: string;
}

const IDENTIFIER_OPTIONS = Object.entries(RESULT_IDENTIFIER_LABELS) as Array<
  [ResultAccessIdentifierType, string]
>;

export function OrganisationResultsPage() {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const invalidateAdvanced = useInvalidateAdvanced();
  const canManage = hasPermission(user?.permissions ?? [], PERMISSIONS.ORG_EVALUATION_MANAGE);

  const [examinationId, setExaminationId] = useState('');
  const [status, setStatus] = useState('');
  const [outcome, setOutcome] = useState('');
  const [search, setSearch] = useState('');
  const [exporting, setExporting] = useState(false);

  const [editingRow, setEditingRow] = useState<OrganisationResultRow | null>(null);
  const [editForm, setEditForm] = useState({ score: '', passed: true, grade: '', note: '' });

  const [newLinkExamId, setNewLinkExamId] = useState('');
  const [newLinkIdentifierType, setNewLinkIdentifierType] = useState<ResultAccessIdentifierType | ''>('');
  const [newLinkCustomLabel, setNewLinkCustomLabel] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const params = new URLSearchParams();
  if (examinationId) params.set('examinationId', examinationId);
  if (status) params.set('status', status);
  if (outcome) params.set('outcome', outcome);
  if (search.trim()) params.set('search', search.trim());
  const qs = params.toString();

  const results = useQuery({
    queryKey: ['advanced', 'results', 'org-hub', examinationId, status, outcome, search],
    queryFn: ({ signal }) =>
      apiGet<OrganisationResultRow[]>(`/advanced/results${qs ? `?${qs}` : ''}`, { signal }),
  });

  const allResultsSummary = useQuery({
    queryKey: ['advanced', 'results', 'org-hub-summary'],
    queryFn: ({ signal }) => apiGet<OrganisationResultRow[]>('/advanced/results', { signal }),
  });

  const exams = useQuery({
    queryKey: ['examinations', 'results-hub'],
    queryFn: ({ signal }) => apiGet<{ items: ExamView[] }>('/examinations?pageSize=100', { signal }),
  });

  const links = useQuery({
    queryKey: ['advanced', 'result-links', examinationId],
    queryFn: ({ signal }) =>
      apiGet<ResultLinkView[]>(
        `/advanced/results/links${examinationId ? `?examinationId=${encodeURIComponent(examinationId)}` : ''}`,
        { signal },
      ),
  });

  const refreshAll = async () => {
    invalidateAdvanced();
    await queryClient.invalidateQueries({ queryKey: ['advanced', 'result-links'] });
    await queryClient.invalidateQueries({ queryKey: ['examinations'] });
  };

  const updateResult = useMutation({
    mutationFn: () => {
      if (!editingRow) throw new Error('No result selected');
      return apiPatch<OrganisationResultRow>(`/advanced/results/${encodeURIComponent(editingRow.id)}`, {
        score: editForm.score === '' ? undefined : Number(editForm.score),
        passed: editForm.passed,
        grade: editForm.grade.trim() || undefined,
        note: editForm.note.trim() || undefined,
      });
    },
    onSuccess: async () => {
      setError(null);
      setNotice('Result record updated and audited.');
      setEditingRow(null);
      await refreshAll();
    },
    onError: (cause) => {
      setNotice(null);
      setError(cause instanceof Error ? cause.message : 'Failed to update result');
    },
  });

  const createLink = useMutation({
    mutationFn: () => {
      const targetExamId = newLinkExamId || examinationId;
      if (!targetExamId) throw new Error('Select a published examination first');
      return apiPost<ResultLinkView>('/advanced/results/links', {
        examinationId: targetExamId,
        ...(newLinkIdentifierType ? { identifierType: newLinkIdentifierType } : {}),
        ...(newLinkCustomLabel.trim() ? { identifierLabel: newLinkCustomLabel.trim() } : {}),
      });
    },
    onSuccess: async (created) => {
      setError(null);
      setNotice(`27-day result link generated for "${created.examinationTitle ?? 'examination'}".`);
      setNewLinkCustomLabel('');
      await refreshAll();
    },
    onError: (cause) => {
      setNotice(null);
      setError(cause instanceof Error ? cause.message : 'Could not create result link');
    },
  });

  const updateLinkIdentifier = useMutation({
    mutationFn: ({ linkId, identifierType }: { linkId: string; identifierType: ResultAccessIdentifierType }) =>
      apiPatch<ResultLinkView>(`/advanced/results/links/${encodeURIComponent(linkId)}`, {
        identifierType,
      }),
    onSuccess: async () => {
      setError(null);
      setNotice('Result link identification parameter updated.');
      await refreshAll();
    },
    onError: (cause) => {
      setNotice(null);
      setError(cause instanceof Error ? cause.message : 'Could not update link settings');
    },
  });

  const closeLink = useMutation({
    mutationFn: (linkId: string) =>
      apiPost<ResultLinkView>(`/advanced/results/links/${encodeURIComponent(linkId)}/close`, {}),
    onSuccess: async () => {
      setError(null);
      setNotice('Result link closed immediately. Students can no longer open that URL.');
      await refreshAll();
    },
    onError: (cause) => {
      setNotice(null);
      setError(cause instanceof Error ? cause.message : 'Failed to close result link');
    },
  });

  const handleExportExcel = async () => {
    setExporting(true);
    setError(null);
    try {
      const { blob, fileName } = await apiDownloadFile(
        `/advanced/results/export${qs ? `?${qs}` : ''}`,
        { defaultFileName: 'examination-results.xlsx' },
      );
      saveBlobAsFile(blob, fileName);
      setNotice(`Downloaded ${fileName}`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Excel export failed');
    } finally {
      setExporting(false);
    }
  };

  const handleCopy = async (link: ResultLinkView) => {
    const fullUrl = `${window.location.origin}${link.accessPath}`;
    await navigator.clipboard?.writeText(fullUrl);
    setCopiedId(link.id);
    setNotice(`Copied result link: ${fullUrl}`);
    setTimeout(() => setCopiedId((prev) => (prev === link.id ? null : prev)), 2500);
  };

  const handleShare = async (link: ResultLinkView) => {
    const fullUrl = `${window.location.origin}${link.accessPath}`;
    const title = `${link.examinationTitle ?? 'Examination'} Student Results`;
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share({ title, url: fullUrl });
        setNotice(`Shared result link for "${link.examinationTitle ?? 'examination'}".`);
        return;
      } catch {
        // Fall through to clipboard copy if user dismissed or platform rejected share sheet.
      }
    }
    await handleCopy(link);
  };

  const handleDownloadFailureReport = () => {
    const failedRows = rows.filter((r) => !r.passed);
    if (!failedRows.length) {
      setNotice('No failed student records match the current filter.');
      return;
    }
    const escapeCell = (value: string | number | null | undefined) => {
      const text = value === null || value === undefined ? '' : String(value);
      return `"${text.replace(/"/g, '""')}"`;
    };
    const headers = [
      'Student Name',
      'Email',
      'Candidate Code',
      'Roll Number',
      'Student ID',
      'Registration Number',
      'Department',
      'Examination',
      'Score',
      'Max Score',
      'Passing Marks',
      'Percentage',
      'Grade',
      'Result Status',
    ];
    const lines = [
      headers.map(escapeCell).join(','),
      ...failedRows.map((row) =>
        [
          row.candidateName,
          row.candidateEmail,
          row.candidateCode,
          row.rollNumber,
          row.studentId,
          row.registrationNumber,
          row.departmentName,
          row.examinationTitle,
          row.score,
          row.maxScore,
          row.passingMarks,
          `${row.percentage}%`,
          row.grade,
          row.status,
        ]
          .map(escapeCell)
          .join(','),
      ),
    ];
    const blob = new Blob([lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
    saveBlobAsFile(blob, `examnexus-failure-report${examinationId ? `-${examinationId}` : ''}.csv`);
    setNotice(`Downloaded failure report (${failedRows.length} student record${failedRows.length === 1 ? '' : 's'}).`);
  };

  const openEditor = (row: OrganisationResultRow) => {
    setEditingRow(row);
    setEditForm({
      score: String(row.score),
      passed: row.passed,
      grade: row.grade ?? '',
      note: '',
    });
  };

  if (results.isError) {
    return <AdvancedErrorBanner error={results.error} onRetry={() => void results.refetch()} />;
  }

  const rows = results.data ?? [];
  const allExams = exams.data?.items ?? [];
  const publishedExams = allExams.filter((exam) => Boolean(exam.publishedAt) || exam.status !== 'DRAFT');
  const linkRows = links.data ?? [];
  const activeLinksCount = linkRows.filter((l) => l.status === 'ACTIVE').length;
  const publishedRowsCount = rows.filter((r) => r.status === 'PUBLISHED').length;
  const passedCount = rows.filter((r) => r.passed).length;
  const failedCount = rows.length - passedCount;
  const passRate = rows.length ? Math.round((passedCount / rows.length) * 100) : 0;

  const summaryRows = allResultsSummary.data ?? rows;
  const examSummaries = allExams.map((exam) => {
    const examRows = summaryRows.filter((r) => r.examinationId === exam.id);
    const examPassed = examRows.filter((r) => r.passed).length;
    return {
      id: exam.id,
      title: exam.title,
      status: exam.status,
      studentCount: examRows.length,
      passedCount: examPassed,
      failedCount: examRows.length - examPassed,
      passPercentage: examRows.length ? Math.round((examPassed / examRows.length) * 100) : 0,
    };
  });

  const scoreBands = [
    { label: '0–39%', count: rows.filter((r) => r.percentage < 40).length },
    { label: '40–59%', count: rows.filter((r) => r.percentage >= 40 && r.percentage < 60).length },
    { label: '60–79%', count: rows.filter((r) => r.percentage >= 60 && r.percentage < 80).length },
    { label: '80–100%', count: rows.filter((r) => r.percentage >= 80).length },
  ];
  const maxBandCount = Math.max(...scoreBands.map((b) => b.count), 1);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Results & Student Result Links"
        subtitle="Select an examination first to view student counts, pass percentages, graphical reports, failure downloads, Excel exports, and 27-day links."
        action={
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="secondary" disabled={exporting} onClick={() => void handleExportExcel()}>
              <Download size={15} /> {exporting ? 'Exporting Excel…' : 'Export Excel (.xlsx)'}
            </Button>
            <Button variant="secondary" disabled={failedCount === 0} onClick={handleDownloadFailureReport}>
              <Download size={15} /> Failure report (.csv)
            </Button>
            <Link to="/org/results/approval" className="text-sm text-brand no-underline">Result Approval ↗</Link>
            <Link to="/org/results/settings" className="text-sm text-brand no-underline">Result Settings ↗</Link>
          </div>
        }
      />

      <Notice message={notice} />
      <Notice message={error} tone="danger" />

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
        <Card><p className="text-xs uppercase tracking-wide text-muted">Total results</p><p className="mt-1 text-2xl font-semibold">{rows.length}</p></Card>
        <Card><p className="text-xs uppercase tracking-wide text-muted">Published</p><p className="mt-1 text-2xl font-semibold">{publishedRowsCount}</p></Card>
        <Card><p className="text-xs uppercase tracking-wide text-muted">Passed</p><p className="mt-1 text-2xl font-semibold">{passedCount}</p></Card>
        <Card><p className="text-xs uppercase tracking-wide text-muted">Pass rate</p><p className="mt-1 text-2xl font-semibold">{passRate}%</p></Card>
        <Card><p className="text-xs uppercase tracking-wide text-muted">Active result links</p><p className="mt-1 text-2xl font-semibold">{activeLinksCount}</p></Card>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card
          title="Examinations overview"
          subtitle="Click an examination first to view its student results, failure list, and result links."
        >
          {examSummaries.length === 0 ? (
            <EmptyState message="No examinations found in this organisation." />
          ) : (
            <div className="max-h-60 space-y-2 overflow-y-auto pr-1">
              <button
                type="button"
                onClick={() => setExaminationId('')}
                className={`w-full rounded-lg border px-3 py-2 text-left text-xs transition ${
                  examinationId === '' ? 'border-brand bg-brand/5 font-medium' : 'border-line hover:bg-surface-2'
                }`}
              >
                All examinations ({allExams.length})
              </button>
              {examSummaries.map((exam) => (
                <button
                  key={exam.id}
                  type="button"
                  onClick={() => setExaminationId(exam.id)}
                  className={`flex w-full items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left text-xs transition ${
                    examinationId === exam.id ? 'border-brand bg-brand/5' : 'border-line hover:bg-surface-2'
                  }`}
                >
                  <div>
                    <p className="font-medium text-ink">{exam.title}</p>
                    <p className="text-[11px] text-muted">
                      {exam.studentCount} students · {exam.passedCount} passed · {exam.failedCount} failed
                    </p>
                  </div>
                  <Badge tone={exam.passPercentage >= 50 ? 'success' : 'neutral'}>
                    {exam.passPercentage}% pass
                  </Badge>
                </button>
              ))}
            </div>
          )}
        </Card>

        <Card title="Graphical performance report" subtitle="Score distribution and pass/fail summary for the current scope.">
          {rows.length === 0 ? (
            <EmptyState message="No scored results to chart." />
          ) : (
            <svg
              viewBox="0 0 420 180"
              className="h-44 w-full"
              role="img"
              aria-label="Graphical score band distribution for current examination results"
            >
              <line x1="28" y1="145" x2="392" y2="145" stroke="currentColor" opacity="0.2" />
              {scoreBands.map((band, idx) => {
                const barHeight = (110 * band.count) / maxBandCount;
                const x = 44 + idx * 88;
                return (
                  <g key={band.label}>
                    <rect x={x} y={145 - barHeight} width="48" height={barHeight} rx="5" fill="var(--color-brand)" />
                    <text x={x + 24} y={Math.max(14, 145 - barHeight - 6)} textAnchor="middle" fontSize="11" fill="var(--color-ink)">
                      {band.count}
                    </text>
                    <text x={x + 24} y="164" textAnchor="middle" fontSize="10" fill="var(--color-muted)">
                      {band.label}
                    </text>
                  </g>
                );
              })}
            </svg>
          )}
        </Card>
      </div>

      <Card title="Filter & Export" subtitle="Filters apply to both the live table below and the downloaded Excel (.xlsx) workbook.">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <label className="space-y-1 text-xs text-muted">Examination
            <select
              className="input w-full"
              value={examinationId}
              onChange={(event) => setExaminationId(event.target.value)}
            >
              <option value="">All examinations</option>
              {allExams.map((exam) => (
                <option key={exam.id} value={exam.id}>{exam.title}</option>
              ))}
            </select>
          </label>
          <label className="space-y-1 text-xs text-muted">Result status
            <select
              className="input w-full"
              value={status}
              onChange={(event) => setStatus(event.target.value)}
            >
              <option value="">All statuses</option>
              {Object.values(ResultStatus).map((st) => (
                <option key={st} value={st}>{st}</option>
              ))}
            </select>
          </label>
          <label className="space-y-1 text-xs text-muted">Pass / Fail
            <select
              className="input w-full"
              value={outcome}
              onChange={(event) => setOutcome(event.target.value)}
            >
              <option value="">All outcomes</option>
              <option value="PASSED">Passed only</option>
              <option value="FAILED">Failed only</option>
            </select>
          </label>
          <label className="space-y-1 text-xs text-muted">Search student / identifier
            <input
              className="input w-full"
              placeholder="Name, Roll No., Student ID, Email..."
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          </label>
        </div>
      </Card>

      {editingRow && canManage && (
        <Card
          title={`Edit result: ${editingRow.candidateName}`}
          subtitle={`${editingRow.examinationTitle} · Max marks: ${editingRow.maxScore}`}
        >
          <div className="grid gap-3 sm:grid-cols-4">
            <label className="space-y-1 text-xs text-muted">Marks obtained (0–{editingRow.maxScore})
              <input
                className="input w-full"
                type="number"
                step="0.01"
                min={0}
                max={editingRow.maxScore}
                value={editForm.score}
                onChange={(e) => setEditForm({ ...editForm, score: e.target.value })}
              />
            </label>
            <label className="space-y-1 text-xs text-muted">Grade
              <input
                className="input w-full"
                placeholder="Auto from bands if empty"
                value={editForm.grade}
                onChange={(e) => setEditForm({ ...editForm, grade: e.target.value })}
              />
            </label>
            <label className="space-y-1 text-xs text-muted">Pass / Fail outcome
              <select
                className="input w-full"
                value={editForm.passed ? 'PASS' : 'FAIL'}
                onChange={(e) => setEditForm({ ...editForm, passed: e.target.value === 'PASS' })}
              >
                <option value="PASS">PASSED</option>
                <option value="FAIL">FAILED</option>
              </select>
            </label>
            <label className="space-y-1 text-xs text-muted">Audit reason (optional)
              <input
                className="input w-full"
                placeholder="e.g. Grace mark adjustment"
                value={editForm.note}
                onChange={(e) => setEditForm({ ...editForm, note: e.target.value })}
              />
            </label>
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button disabled={updateResult.isPending} onClick={() => updateResult.mutate()}>
              {updateResult.isPending ? 'Saving…' : 'Save changes'}
            </Button>
            <Button variant="ghost" onClick={() => setEditingRow(null)}>Cancel</Button>
          </div>
        </Card>
      )}

      <Card
        title="Examination results"
        subtitle="Complete student identification, examination scores, percentages, grades, ranks, and publication status."
      >
        {results.isLoading ? (
          <LoadingRows count={6} />
        ) : rows.length === 0 ? (
          <EmptyState message="No examination results match the selected filters." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-line text-[11px] uppercase tracking-wide text-muted">
                  <th className="py-2 pr-3">Student</th>
                  <th className="py-2 pr-3">Identifiers</th>
                  <th className="py-2 pr-3">Examination</th>
                  <th className="py-2 pr-3">Score</th>
                  <th className="py-2 pr-3">% / Grade / Rank</th>
                  <th className="py-2 pr-3">Outcome</th>
                  <th className="py-2 pr-3">Status</th>
                  <th className="py-2">Actions</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.id} className="border-b border-line/60 align-top last:border-0">
                    <td className="py-2.5 pr-3">
                      <p className="font-medium text-ink">{row.candidateName}</p>
                      <p className="text-[11px] text-muted">{row.candidateEmail}</p>
                      {row.departmentName && (
                        <p className="text-[11px] text-muted">Dept: {row.departmentName}</p>
                      )}
                    </td>
                    <td className="py-2.5 pr-3 text-[11px] text-muted">
                      <p>Code: <span className="font-mono text-ink">{row.candidateCode}</span></p>
                      {row.rollNumber && <p>Roll: <span className="font-mono text-ink">{row.rollNumber}</span></p>}
                      {row.studentId && <p>SID: <span className="font-mono text-ink">{row.studentId}</span></p>}
                      {row.registrationNumber && <p>Reg: <span className="font-mono text-ink">{row.registrationNumber}</span></p>}
                      {row.customIdentifier && <p>Other: <span className="font-mono text-ink">{row.customIdentifier}</span></p>}
                    </td>
                    <td className="py-2.5 pr-3">
                      <p className="font-medium text-ink">{row.examinationTitle}</p>
                      <p className="text-[11px] text-muted">Updated {formatDate(row.updatedAt)}</p>
                    </td>
                    <td className="py-2.5 pr-3 font-medium">
                      {row.score} / {row.maxScore}
                      {row.passingMarks !== null && (
                        <p className="text-[11px] font-normal text-muted">Pass ≥ {row.passingMarks}</p>
                      )}
                    </td>
                    <td className="py-2.5 pr-3">
                      <p className="font-medium">{row.percentage}%{row.grade ? ` · ${row.grade}` : ''}</p>
                      <p className="text-[11px] text-muted">{row.rank ? `Rank #${row.rank}` : 'Unranked'}</p>
                    </td>
                    <td className="py-2.5 pr-3">
                      <Badge tone={row.passed ? 'success' : 'danger'}>
                        {row.passed ? 'PASSED' : 'FAILED'}
                      </Badge>
                    </td>
                    <td className="py-2.5 pr-3">
                      <Badge tone={resultTone(row.status)}>{row.status}</Badge>
                      {row.publishedAt && (
                        <p className="mt-1 text-[11px] text-muted">{formatDate(row.publishedAt)}</p>
                      )}
                    </td>
                    <td className="py-2.5">
                      <div className="flex flex-wrap gap-1.5">
                        {canManage && (
                          <Button variant="ghost" onClick={() => openEditor(row)}>
                            <Pencil size={13} /> Edit
                          </Button>
                        )}
                        <Link
                          to="/org/results/approval"
                          className="inline-flex items-center rounded border border-line px-2 py-1 text-[11px] text-brand no-underline hover:bg-surface-2"
                        >
                          Review
                        </Link>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Card
        title="Student result-access links (27-day activation)"
        subtitle="Automatically created when an examination is published. Backend enforces the 27-day expiry and manual closure."
      >
        {canManage && (
          <div className="mb-4 grid gap-2 rounded-xl border border-line bg-surface-2/40 p-3 sm:grid-cols-4">
            <select
              className="input text-xs"
              value={newLinkExamId || examinationId}
              onChange={(e) => setNewLinkExamId(e.target.value)}
            >
              <option value="">Select published examination...</option>
              {publishedExams.map((exam) => (
                <option key={exam.id} value={exam.id}>{exam.title}</option>
              ))}
            </select>
            <select
              className="input text-xs"
              value={newLinkIdentifierType}
              onChange={(e) => setNewLinkIdentifierType(e.target.value as ResultAccessIdentifierType | '')}
            >
              <option value="">Use organisation default identifier</option>
              {IDENTIFIER_OPTIONS.map(([val, label]) => (
                <option key={val} value={val}>{label}</option>
              ))}
            </select>
            <input
              className="input text-xs"
              placeholder="Custom identifier prompt (optional)"
              value={newLinkCustomLabel}
              onChange={(e) => setNewLinkCustomLabel(e.target.value)}
            />
            <Button
              variant="secondary"
              disabled={createLink.isPending || !(newLinkExamId || examinationId)}
              onClick={() => createLink.mutate()}
            >
              <RefreshCw size={14} /> {createLink.isPending ? 'Generating…' : 'Generate new 27-day link'}
            </Button>
          </div>
        )}

        {links.isLoading ? (
          <LoadingRows count={3} />
        ) : linkRows.length === 0 ? (
          <EmptyState message="No result links yet. Publish an examination or generate a link above." />
        ) : (
          <div className="space-y-3">
            {linkRows.map((link) => {
              const fullUrl = `${window.location.origin}${link.accessPath}`;
              return (
                <div
                  key={link.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-surface p-3 text-xs"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <Link2 size={14} className="text-brand" />
                      <span className="font-semibold text-ink">{link.examinationTitle ?? link.examinationId}</span>
                      <Badge tone={statusTone(link.status)}>{link.status}</Badge>
                      {link.status === 'ACTIVE' && (
                        <span className="text-[11px] font-medium text-success">
                          {link.remainingDays} day(s) left
                        </span>
                      )}
                    </div>
                    <p className="break-all font-mono text-[11px] text-muted">{fullUrl}</p>
                    <p className="text-[11px] text-muted">
                      Activated: {new Date(link.activatedAt).toLocaleDateString()} · Expires:{' '}
                      {new Date(link.expiresAt).toLocaleDateString()} · Lookups: {link.accessCount}
                      {link.closedAt ? ` · Closed: ${new Date(link.closedAt).toLocaleString()}` : ''}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {canManage && link.status === 'ACTIVE' ? (
                      <select
                        aria-label={`Identifier type for ${link.examinationTitle ?? link.examinationId}`}
                        className="input max-w-[180px] py-1 text-xs"
                        value={link.identifierType}
                        onChange={(e) =>
                          updateLinkIdentifier.mutate({
                            linkId: link.id,
                            identifierType: e.target.value as ResultAccessIdentifierType,
                          })
                        }
                      >
                        {IDENTIFIER_OPTIONS.map(([val, label]) => (
                          <option key={val} value={val}>{label}</option>
                        ))}
                      </select>
                    ) : (
                      <span className="rounded border border-line px-2 py-1 text-[11px] text-muted">
                        ID: {link.identifierLabel}
                      </span>
                    )}

                    <Button variant="secondary" onClick={() => void handleCopy(link)}>
                      <Copy size={13} /> {copiedId === link.id ? 'Copied' : 'Copy link'}
                    </Button>
                    <Button variant="ghost" onClick={() => void handleShare(link)}>
                      <Share2 size={13} /> Share
                    </Button>
                    <Link
                      to={link.accessPath}
                      className="inline-flex items-center gap-1 rounded border border-line px-2.5 py-1.5 text-xs text-brand no-underline hover:bg-surface-2"
                    >
                      <ExternalLink size={13} /> Open
                    </Link>
                    {canManage && link.status === 'ACTIVE' && (
                      <Button
                        variant="ghost"
                        disabled={closeLink.isPending}
                        onClick={() => closeLink.mutate(link.id)}
                      >
                        <ShieldOff size={13} /> Close link
                      </Button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Card>
    </div>
  );
}
