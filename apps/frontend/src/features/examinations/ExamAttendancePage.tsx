import { useState, type ChangeEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CheckCircle2,
  ClipboardList,
  Download,
  FileUp,
  UserPlus,
} from 'lucide-react';
import {
  EXAM_ATTENDANCE_STATUS_LABELS,
  type EnrollFromAttendanceResult,
  type ExamAttendanceSheetView,
  type ExamAttendanceUploadResult,
  type ExamView,
} from '@examnexus/shared';
import { apiDownloadFile, apiGet, apiPost, saveBlobAsFile } from '../../lib/api-client';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { EmptyState, ErrorBanner, LoadingRows, PageHeader } from '../../components/ui/DataState';

const PUBLISHED_STATUSES = new Set(['SCHEDULED', 'LIVE', 'PAUSED', 'COMPLETED']);

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result ?? '');
      const idx = result.indexOf(',');
      resolve(idx >= 0 ? result.slice(idx + 1) : result);
    };
    reader.onerror = () => reject(new Error('Could not read file'));
    reader.readAsDataURL(file);
  });
}

function statusBadgeTone(status: string): 'success' | 'warning' | 'danger' | 'neutral' {
  if (status === 'EXAM_FINISHED') return 'success';
  if (status === 'PENDING') return 'warning';
  if (status === 'ABSENT' || status === 'NOT_DONE') return 'danger';
  return 'neutral';
}

export function ExamAttendancePage() {
  const queryClient = useQueryClient();
  const [selectedExamId, setSelectedExamId] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [uploadResult, setUploadResult] = useState<ExamAttendanceUploadResult | null>(null);
  const [enrollResult, setEnrollResult] = useState<EnrollFromAttendanceResult | null>(null);

  const examsQuery = useQuery({
    queryKey: ['org', 'attendance', 'exams'],
    queryFn: ({ signal }) => apiGet<ExamView[]>('/examinations', { signal }),
  });

  const publishedExams = (examsQuery.data ?? []).filter((exam) => PUBLISHED_STATUSES.has(exam.status));

  const sheetQuery = useQuery({
    queryKey: ['org', 'attendance', 'sheet', selectedExamId],
    queryFn: ({ signal }) =>
      apiGet<ExamAttendanceSheetView>(`/examinations/${encodeURIComponent(selectedExamId)}/attendance`, { signal }),
    enabled: Boolean(selectedExamId),
  });

  const uploadMutation = useMutation({
    mutationFn: async (file: File) => {
      const contentBase64 = await readFileAsBase64(file);
      return apiPost<ExamAttendanceUploadResult>(
        `/examinations/${encodeURIComponent(selectedExamId)}/attendance/upload`,
        { fileName: file.name, contentBase64 },
      );
    },
    onSuccess: async (res) => {
      setUploadResult(res);
      setEnrollResult(null);
      setErrorMsg(null);
      setNotice(
        `Attendance sheet uploaded: ${res.importedCount} added, ${res.updatedCount} updated, ${res.matchedCount} matched to enrolled/org students, ${res.rejectedCount} rejected.`,
      );
      await queryClient.invalidateQueries({ queryKey: ['org', 'attendance', 'sheet', selectedExamId] });
    },
    onError: (err) => {
      setErrorMsg(err instanceof Error ? err.message : 'Attendance upload failed.');
      setNotice(null);
    },
  });

  const enrollMutation = useMutation({
    mutationFn: () =>
      apiPost<EnrollFromAttendanceResult>(
        `/examinations/${encodeURIComponent(selectedExamId)}/attendance/enroll-students`,
        {},
      ),
    onSuccess: async (res) => {
      setEnrollResult(res);
      setErrorMsg(null);
      setNotice(
        `Enrolment completed: ${res.enrolledCount} newly enrolled, ${res.alreadyEnrolledCount} already enrolled, ${res.skippedCount} unmatched.`,
      );
      await queryClient.invalidateQueries({ queryKey: ['org', 'attendance', 'sheet', selectedExamId] });
    },
    onError: (err) => {
      setErrorMsg(err instanceof Error ? err.message : 'Could not enroll students from attendance sheet.');
      setNotice(null);
    },
  });

  const downloadTemplate = async () => {
    if (!selectedExamId) return;
    setErrorMsg(null);
    try {
      const file = await apiDownloadFile(
        `/examinations/${encodeURIComponent(selectedExamId)}/attendance/template`,
        { defaultFileName: 'attendance-template.xlsx' },
      );
      saveBlobAsFile(file.blob, file.fileName);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not download attendance template.');
    }
  };

  const sheet = sheetQuery.data;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Exam Attendance"
        subtitle="Select a published examination to upload and manage its digital attendance sheet (Exam Finished, Not Done, Pending, Absent). Students see and mark only their own record after half the exam duration elapses."
      />

      {notice && (
        <p className="rounded-xl border border-success/30 bg-success/10 px-4 py-3 text-sm text-success">
          {notice}
        </p>
      )}
      {errorMsg && (
        <p className="rounded-xl border border-danger/30 bg-danger/10 px-4 py-3 text-sm text-danger">
          {errorMsg}
        </p>
      )}

      <Card
        title="1. Select published examination"
        subtitle="You must select the target published examination before uploading or managing an attendance sheet."
      >
        {examsQuery.isLoading ? (
          <LoadingRows count={2} />
        ) : examsQuery.isError ? (
          <ErrorBanner error={examsQuery.error} onRetry={() => void examsQuery.refetch()} />
        ) : publishedExams.length === 0 ? (
          <EmptyState message="No published examinations found. Publish an examination first before managing attendance." />
        ) : (
          <div className="flex flex-wrap items-end gap-3">
            <label className="min-w-[260px] flex-1 space-y-1 text-xs font-medium text-ink">
              Published Examination
              <select
                className="input w-full"
                value={selectedExamId}
                onChange={(event) => {
                  setSelectedExamId(event.target.value);
                  setUploadResult(null);
                  setEnrollResult(null);
                  setNotice(null);
                  setErrorMsg(null);
                }}
              >
                <option value="">-- Select a published examination --</option>
                {publishedExams.map((exam) => (
                  <option key={exam.id} value={exam.id}>
                    {exam.title} ({exam.status} · {exam.durationMinutes} min)
                  </option>
                ))}
              </select>
            </label>
            <Button
              variant="secondary"
              disabled={!selectedExamId}
              onClick={() => void downloadTemplate()}
            >
              <Download size={15} className="mr-1.5" />
              Download template (.xlsx)
            </Button>
          </div>
        )}
      </Card>

      {selectedExamId && (
        <>
          <Card
            title="2. Upload attendance sheet & enroll matched students"
            subtitle="Supported formats: .xlsx, .xls, or .csv. Required columns: Student Name, Roll Number. Optional column: Exam Status (Exam Finished, Not Done, Pending, Absent)."
          >
            <div className="flex flex-wrap items-center gap-3">
              <label className="flex min-w-[240px] flex-1 cursor-pointer items-center gap-2 rounded-xl border border-dashed border-line bg-surface-2/60 p-3.5 text-sm text-muted transition hover:border-brand/50 hover:bg-surface-2">
                <FileUp size={18} className="shrink-0 text-brand" />
                <span>
                  {uploadMutation.isPending
                    ? 'Uploading and validating…'
                    : sheet?.hasSheet
                      ? `Replace / update sheet (current: ${sheet.fileName})`
                      : 'Upload .xlsx, .xls, or .csv attendance sheet'}
                </span>
                <input
                  type="file"
                  accept=".xlsx,.xls,.csv"
                  className="hidden"
                  disabled={uploadMutation.isPending}
                  onChange={(event: ChangeEvent<HTMLInputElement>) => {
                    const file = event.target.files?.[0];
                    if (file) uploadMutation.mutate(file);
                    event.target.value = '';
                  }}
                />
              </label>

              <Button
                variant="secondary"
                disabled={!sheet?.hasSheet || enrollMutation.isPending}
                onClick={() => enrollMutation.mutate()}
              >
                <UserPlus size={15} className="mr-1.5" />
                {enrollMutation.isPending ? 'Enrolling…' : 'Enroll students from sheet'}
              </Button>
            </div>

            {uploadResult && uploadResult.rejectedRows.length > 0 && (
              <div className="mt-4 rounded-xl border border-danger/30 bg-danger/5 p-3 text-xs text-danger">
                <p className="font-semibold">Rejected rows ({uploadResult.rejectedRows.length}):</p>
                <ul className="mt-1.5 max-h-36 list-disc space-y-1 overflow-y-auto pl-5">
                  {uploadResult.rejectedRows.map((row, idx) => (
                    <li key={`${row.row}-${idx}`}>
                      Row {row.row} ({row.identifier}): {row.reason}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {enrollResult && enrollResult.rejectedRows.length > 0 && (
              <div className="mt-4 rounded-xl border border-warning/30 bg-warning/10 p-3 text-xs text-ink">
                <p className="font-semibold">
                  Unmatched students not yet in organisation ({enrollResult.rejectedRows.length}):
                </p>
                <ul className="mt-1.5 max-h-36 list-disc space-y-1 overflow-y-auto pl-5">
                  {enrollResult.rejectedRows.map((row, idx) => (
                    <li key={`${row.rollNumber}-${idx}`}>
                      {row.studentName} ({row.rollNumber}): {row.reason}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </Card>

          {sheetQuery.isLoading ? (
            <LoadingRows count={5} />
          ) : sheetQuery.isError ? (
            <ErrorBanner error={sheetQuery.error} onRetry={() => void sheetQuery.refetch()} />
          ) : !sheet || !sheet.hasSheet ? (
            <Card title="Attendance records">
              <EmptyState message="No attendance sheet has been uploaded for this examination yet." />
            </Card>
          ) : (
            <>
              <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
                <Card title="Total">
                  <p className="font-display text-2xl font-bold tabular-nums">{sheet.totalRows}</p>
                </Card>
                <Card title="Exam Finished">
                  <p className="font-display text-2xl font-bold tabular-nums text-success">
                    {sheet.counts.examFinished}
                  </p>
                </Card>
                <Card title="Not Done">
                  <p className="font-display text-2xl font-bold tabular-nums text-danger">
                    {sheet.counts.notDone}
                  </p>
                </Card>
                <Card title="Pending">
                  <p className="font-display text-2xl font-bold tabular-nums text-warning">
                    {sheet.counts.pending}
                  </p>
                </Card>
                <Card title="Absent">
                  <p className="font-display text-2xl font-bold tabular-nums text-danger">
                    {sheet.counts.absent}
                  </p>
                </Card>
                <Card title="Marked by students">
                  <p className="font-display text-2xl font-bold tabular-nums text-brand">
                    {sheet.counts.markedByStudents}
                  </p>
                </Card>
              </div>

              <Card
                title={`Attendance sheet — ${sheet.examinationTitle}`}
                subtitle={`File: ${sheet.fileName ?? '—'} · ${sheet.counts.matchedCandidates}/${sheet.totalRows} matched to organisation students`}
              >
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead>
                      <tr className="border-b border-line text-xs uppercase tracking-wide text-muted">
                        <th className="py-2 pr-3">Student Name</th>
                        <th className="py-2 pr-3">Roll Number</th>
                        <th className="py-2 pr-3">Exam Status</th>
                        <th className="py-2 pr-3">Enrolled</th>
                        <th className="py-2">Student Marked At</th>
                      </tr>
                    </thead>
                    <tbody>
                      {sheet.records.map((rec) => (
                        <tr key={rec.id} className="border-b border-line/60 last:border-0">
                          <td className="py-2.5 pr-3 font-medium text-ink">
                            <span className="inline-flex items-center gap-1.5">
                              <ClipboardList size={14} className="text-brand" />
                              {rec.studentName}
                            </span>
                          </td>
                          <td className="py-2.5 pr-3 font-mono text-xs">{rec.rollNumber}</td>
                          <td className="py-2.5 pr-3">
                            <Badge tone={statusBadgeTone(rec.status)}>
                              {EXAM_ATTENDANCE_STATUS_LABELS[rec.status]}
                            </Badge>
                          </td>
                          <td className="py-2.5 pr-3">
                            {rec.enrolled ? (
                              <span className="inline-flex items-center gap-1 text-xs font-medium text-success">
                                <CheckCircle2 size={13} /> Enrolled
                              </span>
                            ) : (
                              <span className="text-xs text-muted">
                                {rec.candidateId ? 'Not enrolled' : 'Unmatched'}
                              </span>
                            )}
                          </td>
                          <td className="py-2.5 text-xs text-muted">
                            {rec.markedByCandidateAt
                              ? new Date(rec.markedByCandidateAt).toLocaleString()
                              : 'Not yet marked'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Card>
            </>
          )}
        </>
      )}
    </div>
  );
}
