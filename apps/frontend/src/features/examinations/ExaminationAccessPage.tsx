import { useEffect, useState, type FormEvent } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { BookOpen, Clock, ShieldCheck } from 'lucide-react';
import { PASSWORD_REQUIREMENTS, isStrongPassword } from '@examnexus/shared';
import type {
  PublicCandidateIdentity,
  PublicExamAccessReadiness,
  PublicExaminationLinkInfo,
  PublicExaminationVerificationResponse,
  PublicOrganisationOption,
  StudentEnrolmentRequestInput,
  StudentIssueNotificationInput,
} from '@examnexus/shared';
import { ApiError, apiPost, publicGet, publicPost, setAccessToken } from '../../lib/api-client';
import { useAuth } from '../auth/AuthProvider';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { LoadingRows, PageHeader } from '../../components/ui/DataState';
import { PasswordInput } from '../../components/ui/PasswordInput';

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
  customIdentifier: string;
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
  customIdentifier: '',
  phone: '',
};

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
  const [assistanceForm, setAssistanceForm] = useState<'enrolment' | 'notification' | null>(null);
  const [manual, setManual] = useState<ManualCandidateForm>(EMPTY_CANDIDATE);
  const [enrolmentNotice, setEnrolmentNotice] = useState<string | null>(null);
  const [issueForm, setIssueForm] = useState({ name: '', rollNumber: '', query: '' });
  const [newStudentPassword, setNewStudentPassword] = useState('');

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

  const requestEnrolment = useMutation({
    mutationFn: () => {
      const identifierType = linkQuery.data?.identifierType;
      return publicPost<{ id: string; status: 'OPEN' }>(
        `/public/exam-access/links/${encodeURIComponent(token)}/enrolment-requests`,
        {
          organisationId,
          identifier: identifier.trim(),
          candidate: {
            firstName: manual.firstName.trim(),
            lastName: manual.lastName.trim(),
            email: manual.email.trim() || (identifierType === 'EMAIL' ? identifier.trim() : ''),
            candidateCode:
              manual.candidateCode.trim() ||
              (identifierType === 'CANDIDATE_CODE' ? identifier.trim() : ''),
            ...(manual.studentId.trim() ? { studentId: manual.studentId.trim() } : {}),
            ...(manual.rollNumber.trim() ? { rollNumber: manual.rollNumber.trim() } : {}),
            ...(manual.registrationNumber.trim()
              ? { registrationNumber: manual.registrationNumber.trim() }
              : {}),
            ...(manual.username.trim() ? { username: manual.username.trim() } : {}),
            ...(manual.customIdentifier.trim()
              ? { customIdentifier: manual.customIdentifier.trim() }
              : {}),
            ...(manual.phone.trim() ? { phone: manual.phone.trim() } : {}),
          },
        } satisfies StudentEnrolmentRequestInput,
      );
    },
    onSuccess: (result) => {
      setEnrolmentNotice(`Your enrolment request was sent to your organisation (reference ${result.id}).`);
    },
  });

  const notifyOrganisation = useMutation({
    mutationFn: () =>
      publicPost<{ id: string; status: 'OPEN' }>(
        `/public/exam-access/links/${encodeURIComponent(token)}/notifications`,
        { organisationId, ...issueForm } satisfies StudentIssueNotificationInput,
      ),
    onSuccess: (result) => {
      setEnrolmentNotice(`Your notification was sent to your organisation (reference ${result.id}).`);
      setIssueForm({ name: '', rollNumber: '', query: '' });
    },
  });

  const changeExamPassword = useMutation({
    mutationFn: () => {
      if (!ready) throw new Error('Student examination session is unavailable.');
      return apiPost<{ success: true }>(`/examinations/${ready.exam.examinationId}/student-password`, {
        password: newStudentPassword,
      });
    },
    onSuccess: async () => {
      setReady((current) =>
        current ? { ...current, exam: { ...current.exam, passwordChangeRequired: false } } : current,
      );
      setNewStudentPassword('');
      await refreshUser();
    },
  });

  const handleVerify = (event: FormEvent) => {
    event.preventDefault();
    if (!organisationId || !identifier.trim() || !password) return;
    verifyMutation.mutate();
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
  const actionError = verifyMutation.error;

  return (
    <div className="mx-auto max-w-4xl space-y-6 py-8">
      <PageHeader
        title={ready ? ready.exam.examinationTitle : 'Examination access'}
        subtitle={
          ready
            ? `${linkInfo.organisationName} · Secure examination access`
            : 'Verify your student identity to continue.'
        }
        action={!ready ? undefined : (
          <span className="inline-flex items-center gap-1.5 rounded-full border border-success/30 bg-success/10 px-3 py-1 text-xs font-medium text-success">
            <ShieldCheck size={14} /> Active · {linkInfo.remainingDays} day(s) remaining
          </span>
        )}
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
                <PasswordInput
                  className="input w-full"
                  toggleLabel="password"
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
        ready.exam.passwordChangeRequired ? (
          <Card
            title="Set your examination password"
            subtitle="Your organisation requires a password change before you continue."
          >
            <form
              className="max-w-lg space-y-3"
              onSubmit={(event) => {
                event.preventDefault();
                changeExamPassword.mutate();
              }}
            >
              <PasswordInput
                className="input w-full"
                toggleLabel="new password"
                autoComplete="new-password"
                placeholder="New password"
                value={newStudentPassword}
                onChange={(event) => setNewStudentPassword(event.target.value)}
                required
              />
              <p className="text-xs text-muted">{PASSWORD_REQUIREMENTS.join(' · ')}</p>
              {changeExamPassword.error && (
                <p className="text-xs text-danger">
                  {changeExamPassword.error instanceof Error
                    ? changeExamPassword.error.message
                    : 'Password update failed.'}
                </p>
              )}
              <Button type="submit" disabled={changeExamPassword.isPending || !isStrongPassword(newStudentPassword)}>
                {changeExamPassword.isPending ? 'Saving…' : 'Set password & continue'}
              </Button>
            </form>
          </Card>
        ) : (
          <ReadinessPanel
            exam={ready.exam}
            candidate={ready.candidate}
            onEnter={() => navigate('/candidate/exams')}
          />
        )
      )}

      {enrolment && !ready && (
        <div className="space-y-4">
          <Card
            title="Your organisation has not enrolled you for this exam."
            subtitle="Please contact your organisation administrator for further queries."
          >
            <p className="text-sm text-ink">
              Your organisation has not enrolled you for this exam. Please contact your organisation administrator for further queries.
            </p>
          </Card>
          <section aria-labelledby="login-assistance-title" className="space-y-3">
            <h2 id="login-assistance-title" className="text-sm font-semibold text-ink">
              Solution to Issue Regarding Login for Exam
            </h2>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant={assistanceForm === 'enrolment' ? 'secondary' : 'ghost'}
                onClick={() => setAssistanceForm((current) => current === 'enrolment' ? null : 'enrolment')}
              >
                Send Data to Organisation for Enrollment
              </Button>
              <Button
                type="button"
                variant={assistanceForm === 'notification' ? 'secondary' : 'ghost'}
                onClick={() => setAssistanceForm((current) => current === 'notification' ? null : 'notification')}
              >
                Send Notification to Organisation Directly
              </Button>
              <Link to="/student-help" className="inline-flex items-center rounded-lg border border-line px-3 py-2 text-sm text-brand no-underline hover:bg-surface-2">
                Student Help Centre
              </Link>
            </div>
          </section>
          {assistanceForm === 'enrolment' && <Card
            title="Option 1 – Send Details to Your Organisation for Enrolment"
            subtitle={`Your details will be sent only to ${linkInfo.organisationName} for review.`}
          >
            <form
              onSubmit={(event) => {
                event.preventDefault();
                requestEnrolment.mutate();
              }}
              className="grid gap-3 sm:grid-cols-2"
            >
              <input
                className="input"
                placeholder="First name *"
                value={manual.firstName}
                onChange={(event) => setManual({ ...manual, firstName: event.target.value })}
                required
              />
              <input
                className="input"
                placeholder="Last name *"
                value={manual.lastName}
                onChange={(event) => setManual({ ...manual, lastName: event.target.value })}
                required
              />
              {linkInfo.identifierType !== 'EMAIL' && (
                <input
                  className="input"
                  type="email"
                  placeholder="Email address *"
                  value={manual.email}
                  onChange={(event) => setManual({ ...manual, email: event.target.value })}
                  required
                />
              )}
              {linkInfo.identifierType !== 'CANDIDATE_CODE' && (
                <input
                  className="input"
                  placeholder="Candidate code *"
                  value={manual.candidateCode}
                  onChange={(event) => setManual({ ...manual, candidateCode: event.target.value })}
                  required
                />
              )}
              {linkInfo.identifierType !== 'STUDENT_ID' && (
                <input
                  className="input"
                  placeholder="Student ID"
                  value={manual.studentId}
                  onChange={(event) => setManual({ ...manual, studentId: event.target.value })}
                />
              )}
              {linkInfo.identifierType !== 'ROLL_NUMBER' && (
                <input
                  className="input"
                  placeholder="Roll Number"
                  value={manual.rollNumber}
                  onChange={(event) => setManual({ ...manual, rollNumber: event.target.value })}
                />
              )}
              {linkInfo.identifierType !== 'REGISTRATION_NUMBER' && (
                <input
                  className="input"
                  placeholder="Registration Number"
                  value={manual.registrationNumber}
                  onChange={(event) => setManual({ ...manual, registrationNumber: event.target.value })}
                />
              )}
              {linkInfo.identifierType !== 'USERNAME' && (
                <input
                  className="input"
                  placeholder="Username"
                  value={manual.username}
                  onChange={(event) => setManual({ ...manual, username: event.target.value })}
                />
              )}
              <input
                className="input"
                placeholder="Other unique identifier"
                value={manual.customIdentifier}
                onChange={(event) => setManual({ ...manual, customIdentifier: event.target.value })}
              />
              <input
                className="input"
                placeholder="Phone"
                value={manual.phone}
                onChange={(event) => setManual({ ...manual, phone: event.target.value })}
              />
              {requestEnrolment.isError && (
                <p className="text-xs text-danger sm:col-span-2">{requestEnrolment.error.message}</p>
              )}
              <div className="sm:col-span-2">
                <Button type="submit" disabled={requestEnrolment.isPending || !organisationId}>
                  {requestEnrolment.isPending ? 'Sending…' : 'Send enrolment request'}
                </Button>
              </div>
            </form>
          </Card>}
          {assistanceForm === 'notification' && <Card
            title="Option 2 – Notify Your Organisation"
            subtitle="Send your name, Roll Number, and a description of the query or issue."
          >
            <form
              onSubmit={(event) => {
                event.preventDefault();
                notifyOrganisation.mutate();
              }}
              className="space-y-3"
            >
              <input
                className="input w-full"
                placeholder="Your name"
                maxLength={241}
                value={issueForm.name}
                onChange={(event) => setIssueForm({ ...issueForm, name: event.target.value })}
                required
              />
              <input
                className="input w-full"
                placeholder="Roll Number"
                maxLength={80}
                value={issueForm.rollNumber}
                onChange={(event) => setIssueForm({ ...issueForm, rollNumber: event.target.value })}
                required
              />
              <textarea
                className="input min-h-24 w-full"
                placeholder="Query or issue"
                maxLength={2000}
                value={issueForm.query}
                onChange={(event) => setIssueForm({ ...issueForm, query: event.target.value })}
                required
              />
              {notifyOrganisation.isError && (
                <p className="text-xs text-danger">{notifyOrganisation.error.message}</p>
              )}
              <Button type="submit" disabled={notifyOrganisation.isPending || !organisationId}>
                {notifyOrganisation.isPending ? 'Sending…' : 'Send notification'}
              </Button>
            </form>
          </Card>}
          {enrolmentNotice && (
            <p className="rounded-lg border border-success/30 bg-success/10 px-3 py-2 text-xs text-success">
              {enrolmentNotice}
            </p>
          )}
        </div>
      )}

      <p className="flex items-center gap-1.5 text-xs text-muted">
        <Clock size={13} /> Examination access is verified against the organisation, student record,
        portal password, enrolment and eligibility before any content is shown.
      </p>
    </div>
  );
}
