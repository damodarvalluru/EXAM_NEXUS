import { useEffect, useState, type FormEvent } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { BookOpen, Clock, FileSpreadsheet, ShieldCheck, UserPlus } from 'lucide-react';
import type {
  CandidateImportResult,
  PublicCandidateIdentity,
  PublicExamAccessReadiness,
  PublicExaminationLinkInfo,
  PublicExaminationVerificationResponse,
  PublicInstantEnrolmentResult,
  PublicOrganisationOption,
} from '@examnexus/shared';
import { ApiError, publicGet, publicPost, setAccessToken } from '../../lib/api-client';
import { useAuth } from '../auth/AuthProvider';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { LoadingRows, PageHeader } from '../../components/ui/DataState';

type EnrolmentRequired = Extract<
  PublicExaminationVerificationResponse,
  { status: 'ENROLMENT_REQUIRED' }
>;
type ReadyVerification = Extract<PublicExaminationVerificationResponse, { status: 'READY' }>;

interface ManualCandidateForm {
  firstName: string;
  lastName: string;
  email: string;
  candidateCode: string;
  studentId: string;
  rollNumber: string;
  registrationNumber: string;
  username: string;
  phone: string;
}

const EMPTY_CANDIDATE: ManualCandidateForm = {
  firstName: '',
  lastName: '',
  email: '',
  candidateCode: '',
  studentId: '',
  rollNumber: '',
  registrationNumber: '',
  username: '',
  phone: '',
};

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const value = String(reader.result ?? '');
      const comma = value.indexOf(',');
      resolve(comma >= 0 ? value.slice(comma + 1) : value);
    };
    reader.onerror = () => reject(new Error('Unable to read the selected file'));
    reader.readAsDataURL(file);
  });
}

function ReadinessPanel({
  exam,
  candidate,
  onEnter,
}: {
  exam: PublicExamAccessReadiness;
  candidate: PublicCandidateIdentity;
  onEnter: () => void;
}) {
  return (
    <Card
      title="Identity verified"
      subtitle={`${candidate.name} · ${candidate.matchedIdentifierLabel}: ${candidate.matchedIdentifierValue}`}
    >
      <div className="space-y-4">
        <div className="grid gap-3 text-xs sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-lg border border-line bg-surface-2 p-3">
            <p className="text-muted">Duration</p>
            <p className="mt-1 font-semibold text-ink">{exam.durationMinutes} minutes</p>
          </div>
          <div className="rounded-lg border border-line bg-surface-2 p-3">
            <p className="text-muted">Total marks</p>
            <p className="mt-1 font-semibold text-ink">{exam.totalMarks}</p>
          </div>
          <div className="rounded-lg border border-line bg-surface-2 p-3">
            <p className="text-muted">Attempts allowed</p>
            <p className="mt-1 font-semibold text-ink">{exam.maxAttempts}</p>
          </div>
          <div className="rounded-lg border border-line bg-surface-2 p-3">
            <p className="text-muted">Passing marks</p>
            <p className="mt-1 font-semibold text-ink">
              {exam.passingMarks === null ? 'Not set' : exam.passingMarks}
            </p>
          </div>
        </div>

        {exam.startsAt || exam.endsAt ? (
          <p className="text-xs text-muted">
            Window: {exam.startsAt ? new Date(exam.startsAt).toLocaleString() : 'now'} —{' '}
            {exam.endsAt ? new Date(exam.endsAt).toLocaleString() : 'open'}
          </p>
        ) : (
          <p className="text-xs text-muted">This examination is available immediately.</p>
        )}

        <div>
          <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted">Instructions</p>
          <div className="whitespace-pre-line rounded-lg border border-line bg-surface-2 p-3 text-sm text-ink">
            {exam.instructions?.trim() || 'No additional instructions were provided for this examination.'}
          </div>
        </div>

        <Button onClick={onEnter}>
          <BookOpen size={16} /> Enter Candidate Portal
        </Button>
      </div>
    </Card>
  );
}

export function ExaminationAccessPage() {
  const { token = '' } = useParams<{ token: string }>();
  const navigate = useNavigate();
  const { refreshUser } = useAuth();

  const [organisationId, setOrganisationId] = useState('');
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [enrolment, setEnrolment] = useState<EnrolmentRequired | null>(null);
  const [ready, setReady] = useState<ReadyVerification | null>(null);
  const [mode, setMode] = useState<'manual' | 'bulk'>('manual');
  const [manual, setManual] = useState<ManualCandidateForm>(EMPTY_CANDIDATE);
  const [adminEmail, setAdminEmail] = useState('');
  const [adminPassword, setAdminPassword] = useState('');
  const [bulkManualPassword, setBulkManualPassword] = useState('');
  const [bulkFile, setBulkFile] = useState<File | null>(null);
  const [bulkResult, setBulkResult] = useState<CandidateImportResult | null>(null);
  const [enrolmentNotice, setEnrolmentNotice] = useState<string | null>(null);

  const linkQuery = useQuery({
    queryKey: ['public', 'exam-access-link', token],
    enabled: Boolean(token),
    retry: false,
    queryFn: ({ signal }) =>
      publicGet<PublicExaminationLinkInfo>(`/public/exam-access/links/${encodeURIComponent(token)}`, {
        signal,
      }),
  });

  const organisationsQuery = useQuery({
    queryKey: ['public', 'approved-organisations'],
    retry: false,
    queryFn: ({ signal }) =>
      publicGet<PublicOrganisationOption[]>('/public/organisations/approved', { signal }),
  });

  useEffect(() => {
    if (!organisationId && linkQuery.data?.organisationId) {
      setOrganisationId(linkQuery.data.organisationId);
    }
  }, [linkQuery.data, organisationId]);

  const completeVerification = async (response: PublicExaminationVerificationResponse) => {
    if (response.status === 'READY') {
      setAccessToken(response.session.accessToken);
      await refreshUser();
      setReady(response);
      setEnrolment(null);
      setEnrolmentNotice(null);
      return;
    }
    setReady(null);
    setEnrolment(response);
  };

  const verifyMutation = useMutation({
    mutationFn: () =>
      publicPost<PublicExaminationVerificationResponse>(
        `/public/exam-access/links/${encodeURIComponent(token)}/verify`,
        {
          organisationId,
          identifier: identifier.trim(),
          password,
        },
      ),
    onSuccess: (response) => {
      void completeVerification(response);
    },
  });

  const retryVerification = async () => {
    const response = await publicPost<PublicExaminationVerificationResponse>(
      `/public/exam-access/links/${encodeURIComponent(token)}/verify`,
      {
        organisationId,
        identifier: identifier.trim(),
        password,
      },
    );
    await completeVerification(response);
  };

  const manualEnrolment = useMutation({
    mutationFn: () => {
      const identifierType = linkQuery.data?.identifierType;
      return publicPost<PublicInstantEnrolmentResult>(
        `/public/exam-access/links/${encodeURIComponent(token)}/enrol`,
        {
          organisationId,
          identifier: identifier.trim(),
          password,
          adminEmail: adminEmail.trim(),
          adminPassword,
          candidate: {
            firstName: manual.firstName.trim(),
            lastName: manual.lastName.trim(),
            ...(identifierType !== 'EMAIL' && manual.email.trim()
              ? { email: manual.email.trim() }
              : {}),
            ...(identifierType !== 'CANDIDATE_CODE' && manual.candidateCode.trim()
              ? { candidateCode: manual.candidateCode.trim() }
              : {}),
            ...(identifierType !== 'STUDENT_ID' && manual.studentId.trim()
              ? { studentId: manual.studentId.trim() }
              : {}),
            ...(identifierType !== 'ROLL_NUMBER' && manual.rollNumber.trim()
              ? { rollNumber: manual.rollNumber.trim() }
              : {}),
            ...(identifierType !== 'REGISTRATION_NUMBER' && manual.registrationNumber.trim()
              ? { registrationNumber: manual.registrationNumber.trim() }
              : {}),
            ...(identifierType !== 'USERNAME' && manual.username.trim()
              ? { username: manual.username.trim() }
              : {}),
            ...(manual.phone.trim() ? { phone: manual.phone.trim() } : {}),
          },
        },
      );
    },
    onSuccess: async (result) => {
      setEnrolmentNotice(
        `Student ${result.candidateCode} was enrolled successfully. Verifying access…`,
      );
      try {
        await retryVerification();
      } catch {
        setEnrolmentNotice(
          'Student enrolled. Enter the same identifier and password above to continue.',
        );
      }
    },
  });

  const bulkEnrolment = useMutation({
    mutationFn: async () => {
      if (!bulkFile) throw new Error('Choose a candidate spreadsheet first');
      const contentBase64 = await readFileAsBase64(bulkFile);
      return publicPost<CandidateImportResult>(
        `/public/exam-access/links/${encodeURIComponent(token)}/enrol/import`,
        {
          organisationId,
          adminEmail: adminEmail.trim(),
          adminPassword,
          fileName: bulkFile.name,
          contentBase64,
          duplicateStrategy: 'SKIP',
          sendEmail: false,
          ...(bulkManualPassword.trim() ? { manualPassword: bulkManualPassword.trim() } : {}),
        },
      );
    },
    onSuccess: (result) => {
      setBulkResult(result);
      setEnrolmentNotice(
        `Bulk import finished: ${result.importedCount} imported, ${result.updatedCount} updated, ${result.skippedCount} skipped, ${result.failedCount} failed.`,
      );
    },
  });

  const handleVerify = (event: FormEvent) => {
    event.preventDefault();
    if (!organisationId || !identifier.trim() || !password) return;
    verifyMutation.mutate();
  };

  const handleManualEnrol = (event: FormEvent) => {
    event.preventDefault();
    manualEnrolment.mutate();
  };

  const handleBulkEnrol = (event: FormEvent) => {
    event.preventDefault();
    bulkEnrolment.mutate();
  };

  if (linkQuery.isLoading) {
    return (
      <div className="mx-auto max-w-3xl py-8">
        <LoadingRows count={4} />
      </div>
    );
  }

  if (linkQuery.isError) {
    const err = linkQuery.error;
    const isGoneOrExpired =
      err instanceof ApiError &&
      (err.status === 410 || err.code === 'EXAMINATION_LINK_EXPIRED' || err.code === 'EXAMINATION_LINK_CLOSED');
    return (
      <div className="mx-auto max-w-xl py-10">
        <Card
          title={isGoneOrExpired ? 'Examination link unavailable' : 'Examination link not found'}
          subtitle="Every access link is verified against its activation window and organisation status."
        >
          <p className="text-sm text-danger">
            {err instanceof Error ? err.message : 'This examination link is invalid, closed, or expired.'}
          </p>
          <div className="mt-4 flex flex-wrap gap-3 text-xs">
            <Link to="/login" className="font-medium text-brand no-underline hover:underline">
              Sign in to Student Portal
            </Link>
            <Link to="/" className="text-muted no-underline hover:underline">
              Back to home
            </Link>
          </div>
        </Card>
      </div>
    );
  }

  const linkInfo = linkQuery.data!;
  const organisations = organisationsQuery.data ?? [];
  const actionError = verifyMutation.error ?? manualEnrolment.error ?? bulkEnrolment.error;

  return (
    <div className="mx-auto max-w-4xl space-y-6 py-8">
      <PageHeader
        title={linkInfo.examinationTitle}
        subtitle={`${linkInfo.organisationName} · Secure examination access`}
        action={
          <span className="inline-flex items-center gap-1.5 rounded-full border border-success/30 bg-success/10 px-3 py-1 text-xs font-medium text-success">
            <ShieldCheck size={14} /> Active · {linkInfo.remainingDays} day(s) remaining
          </span>
        }
      />

      {!ready && (
        <Card
          title="Verify your identity"
          subtitle={`Select your organisation and enter your ${linkInfo.identifierLabel} and portal password.`}
        >
          <form onSubmit={handleVerify} className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="space-y-1 text-xs text-muted">
                Organisation
                <select
                  className="input w-full"
                  value={organisationId}
                  onChange={(event) => setOrganisationId(event.target.value)}
                  required
                >
                  <option value="">Select an approved organisation</option>
                  {organisations.map((org) => (
                    <option key={org.id} value={org.id}>
                      {org.name}
                    </option>
                  ))}
                  {!organisations.some((org) => org.id === linkInfo.organisationId) && (
                    <option value={linkInfo.organisationId}>{linkInfo.organisationName}</option>
                  )}
                </select>
                {organisationsQuery.isError && (
                  <span className="block text-[11px] text-danger">
                    Could not load the organisation list. The link's organisation is preselected.
                  </span>
                )}
              </label>
              <label className="space-y-1 text-xs text-muted">
                {linkInfo.identifierLabel}
                <input
                  className="input w-full"
                  value={identifier}
                  onChange={(event) => setIdentifier(event.target.value)}
                  placeholder={`Enter your ${linkInfo.identifierLabel}`}
                  autoComplete="username"
                  required
                />
              </label>
              <label className="space-y-1 text-xs text-muted sm:col-span-2">
                Password
                <input
                  className="input w-full"
                  type="password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  placeholder="Enter your student portal password"
                  autoComplete="current-password"
                  required
                />
              </label>
            </div>

            {actionError && (
              <p className="rounded-lg border border-danger/20 bg-danger/[0.06] px-3 py-2 text-xs text-danger">
                {actionError instanceof Error ? actionError.message : 'Verification failed'}
              </p>
            )}

            <div className="flex flex-wrap items-center gap-3">
              <Button
                type="submit"
                disabled={
                  verifyMutation.isPending || !organisationId || !identifier.trim() || !password
                }
              >
                {verifyMutation.isPending ? 'Verifying…' : 'Verify & Continue'}
              </Button>
              <p className="text-xs text-muted">
                Link valid until {new Date(linkInfo.expiresAt).toLocaleString()}.
              </p>
            </div>
          </form>
        </Card>
      )}

      {ready && (
        <ReadinessPanel
          exam={ready.exam}
          candidate={ready.candidate}
          onEnter={() => navigate('/candidate/exams')}
        />
      )}

      {enrolment && !ready && (
        <Card
          title="Enrolment required"
          subtitle="An organisation administrator must enrol this student before the examination can be opened."
        >
          <div className="space-y-5">
            <div className="rounded-lg border border-warning/30 bg-warning/10 p-3 text-xs text-warning">
              {enrolment.candidate
                ? `${enrolment.candidate.name} (${enrolment.candidate.candidateCode}) exists but is not enrolled in this examination.`
                : 'No student record matched the entered identifier for this organisation.'}{' '}
              Enrolment associates the student with this examination and enables immediate access.
            </div>

            <div className="flex flex-wrap gap-2">
              <Button
                variant={mode === 'manual' ? 'secondary' : 'ghost'}
                type="button"
                onClick={() => setMode('manual')}
              >
                <UserPlus size={15} /> Manual entry
              </Button>
              <Button
                variant={mode === 'bulk' ? 'secondary' : 'ghost'}
                type="button"
                onClick={() => setMode('bulk')}
              >
                <FileSpreadsheet size={15} /> Bulk upload
              </Button>
            </div>

            {enrolmentNotice && (
              <p className="rounded-lg border border-success/30 bg-success/10 px-3 py-2 text-xs text-success">
                {enrolmentNotice}
              </p>
            )}

            <div className="grid gap-3 sm:grid-cols-2">
              <label className="space-y-1 text-xs text-muted">
                Organisation administrator email
                <input
                  className="input w-full"
                  type="email"
                  value={adminEmail}
                  onChange={(event) => setAdminEmail(event.target.value)}
                  autoComplete="username"
                  required
                />
              </label>
              <label className="space-y-1 text-xs text-muted">
                Administrator password
                <input
                  className="input w-full"
                  type="password"
                  value={adminPassword}
                  onChange={(event) => setAdminPassword(event.target.value)}
                  autoComplete="current-password"
                  required
                />
              </label>
            </div>

            {mode === 'manual' ? (
              <form onSubmit={handleManualEnrol} className="space-y-4">
                <p className="text-xs text-muted">
                  The identifier and password above are reused: the student's chosen password becomes
                  their portal password (minimum 12 characters with upper, lower and numeric characters).
                </p>
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="space-y-1 text-xs text-muted">
                    First name
                    <input
                      className="input w-full"
                      value={manual.firstName}
                      onChange={(event) => setManual({ ...manual, firstName: event.target.value })}
                      required
                    />
                  </label>
                  <label className="space-y-1 text-xs text-muted">
                    Last name
                    <input
                      className="input w-full"
                      value={manual.lastName}
                      onChange={(event) => setManual({ ...manual, lastName: event.target.value })}
                      required
                    />
                  </label>
                  {linkInfo.identifierType !== 'EMAIL' && (
                    <label className="space-y-1 text-xs text-muted">
                      Email address
                      <input
                        className="input w-full"
                        type="email"
                        value={manual.email}
                        onChange={(event) => setManual({ ...manual, email: event.target.value })}
                        required
                      />
                    </label>
                  )}
                  {linkInfo.identifierType !== 'CANDIDATE_CODE' && (
                    <label className="space-y-1 text-xs text-muted">
                      Candidate code
                      <input
                        className="input w-full"
                        value={manual.candidateCode}
                        onChange={(event) => setManual({ ...manual, candidateCode: event.target.value })}
                        required
                      />
                    </label>
                  )}
                  {linkInfo.identifierType !== 'STUDENT_ID' && (
                    <label className="space-y-1 text-xs text-muted">
                      Student ID (optional)
                      <input
                        className="input w-full"
                        value={manual.studentId}
                        onChange={(event) => setManual({ ...manual, studentId: event.target.value })}
                      />
                    </label>
                  )}
                  {linkInfo.identifierType !== 'ROLL_NUMBER' && (
                    <label className="space-y-1 text-xs text-muted">
                      Roll number (optional)
                      <input
                        className="input w-full"
                        value={manual.rollNumber}
                        onChange={(event) => setManual({ ...manual, rollNumber: event.target.value })}
                      />
                    </label>
                  )}
                  {linkInfo.identifierType !== 'REGISTRATION_NUMBER' && (
                    <label className="space-y-1 text-xs text-muted">
                      Registration number (optional)
                      <input
                        className="input w-full"
                        value={manual.registrationNumber}
                        onChange={(event) =>
                          setManual({ ...manual, registrationNumber: event.target.value })
                        }
                      />
                    </label>
                  )}
                  {linkInfo.identifierType !== 'USERNAME' && (
                    <label className="space-y-1 text-xs text-muted">
                      Username (optional)
                      <input
                        className="input w-full"
                        value={manual.username}
                        onChange={(event) => setManual({ ...manual, username: event.target.value })}
                      />
                    </label>
                  )}
                  <label className="space-y-1 text-xs text-muted">
                    Phone (optional)
                    <input
                      className="input w-full"
                      value={manual.phone}
                      onChange={(event) => setManual({ ...manual, phone: event.target.value })}
                    />
                  </label>
                </div>
                <Button type="submit" disabled={manualEnrolment.isPending || !adminEmail || !adminPassword}>
                  {manualEnrolment.isPending ? 'Enrolling…' : 'Enrol & Enable Access'}
                </Button>
              </form>
            ) : (
              <form onSubmit={handleBulkEnrol} className="space-y-4">
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="space-y-1 text-xs text-muted">
                    Candidate spreadsheet (.xlsx, .csv)
                    <input
                      className="input w-full"
                      type="file"
                      accept=".xlsx,.xls,.csv"
                      onChange={(event) => setBulkFile(event.target.files?.[0] ?? null)}
                      required
                    />
                  </label>
                  <label className="space-y-1 text-xs text-muted">
                    Optional default password for all rows
                    <input
                      className="input w-full"
                      type="password"
                      value={bulkManualPassword}
                      onChange={(event) => setBulkManualPassword(event.target.value)}
                      placeholder="Leave blank to auto-generate"
                    />
                  </label>
                </div>
                <p className="text-xs text-muted">
                  The existing bulk importer validates the file, links every row to this examination, and
                  generates portal credentials. Generated passwords are shown below; email delivery is
                  disabled for this public flow.
                </p>
                <Button
                  type="submit"
                  disabled={bulkEnrolment.isPending || !bulkFile || !adminEmail || !adminPassword}
                >
                  {bulkEnrolment.isPending ? 'Importing…' : 'Import & Enrol'}
                </Button>
              </form>
            )}

            {bulkResult && (
              <div className="space-y-3 rounded-lg border border-line bg-surface-2 p-3 text-xs">
                <p className="font-semibold text-ink">Import summary</p>
                <p className="text-muted">
                  {bulkResult.importedCount} imported · {bulkResult.updatedCount} updated ·{' '}
                  {bulkResult.skippedCount} skipped · {bulkResult.failedCount} failed
                </p>
                {bulkResult.credentials.length > 0 && (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left">
                      <thead>
                        <tr className="border-b border-line text-[11px] uppercase tracking-wide text-muted">
                          <th className="py-1">Candidate</th>
                          <th className="py-1">Login email</th>
                          <th className="py-1">Temporary password</th>
                        </tr>
                      </thead>
                      <tbody>
                        {bulkResult.credentials.map((credential) => (
                          <tr key={credential.candidateId} className="border-b border-line/60 last:border-0">
                            <td className="py-1 font-mono">{credential.candidateCode || '—'}</td>
                            <td className="py-1">{credential.email}</td>
                            <td className="py-1 font-mono">{credential.temporaryPassword}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
                {bulkResult.errors.length > 0 && (
                  <ul className="list-disc space-y-1 pl-4 text-danger">
                    {bulkResult.errors.slice(0, 10).map((error, index) => (
                      <li key={`${error.row}-${index}`}>
                        Row {error.row}: {error.reason}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>
        </Card>
      )}

      <p className="flex items-center gap-1.5 text-xs text-muted">
        <Clock size={13} /> Examination access is verified against the organisation, student record,
        portal password, enrolment and eligibility before any content is shown.
      </p>
    </div>
  );
}
