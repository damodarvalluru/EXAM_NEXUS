import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import {
  ArrowRight,
  BookOpenText,
  CheckCircle2,
  ClipboardList,
  KeyRound,
  LockKeyhole,
  Settings2,
  Sparkles,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { PERMISSIONS, type AttemptSummaryView, type CandidateExamView } from '@examnexus/shared';
import { apiGet } from '../../lib/api-client';
import { hasPermission } from '../../components/auth/PermissionGate';
import { useAuth } from '../auth/AuthProvider';

interface OrganisationRank {
  id: string;
  name: string;
  examsConducted: number;
}

function LoginPrompt({ title = 'Your account, ready when you are.' }: { title?: string }) {
  return (
    <section className="home-panel mx-auto max-w-xl text-center">
      <LockKeyhole className="mx-auto text-brand" size={28} />
      <h1 className="mt-4 text-2xl font-semibold tracking-tight">{title}</h1>
      <p className="mx-auto mt-2 max-w-md text-sm leading-6 text-muted">
        Sign in to continue with your ExamNexus account, or create an organisation account to get
        started.
      </p>
      <div className="mt-6 flex justify-center gap-3">
        <Link to="/login" className="home-primary-action">
          Log in <ArrowRight size={16} />
        </Link>
        <Link to="/org/sign-in" className="home-secondary-action">
          Organisation Sign In
        </Link>
        <Link to="/register" className="home-secondary-action">
          Sign up
        </Link>
      </div>
    </section>
  );
}

export function HomePage() {
  const { status, user } = useAuth();
  const organisations = useQuery({
    queryKey: ['home', 'top-organisations'],
    queryFn: ({ signal }) =>
      apiGet<OrganisationRank[]>('/organisations/top-exam-providers', { signal }),
  });

  return (
    <div className="mx-auto max-w-6xl space-y-8 home-enter">
      <section className="home-hero overflow-hidden rounded-3xl px-6 py-10 sm:px-10 sm:py-14">
        <div aria-hidden="true" className="hero-grid" />
        <div aria-hidden="true" className="hero-shine" />
        <div className="relative z-10 flex flex-col gap-8 lg:flex-row lg:items-end lg:justify-between">
          <div className="max-w-2xl">
            <p className="home-eyebrow">
              <span className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-brand/10">
                <Sparkles size={13} />
              </span>
              ExamNexus Platform
            </p>
            <h1 className="mt-5 text-4xl font-extrabold tracking-tight text-ink sm:text-5xl lg:text-[3.4rem] lg:leading-[1.08]">
              Exams, connected with{' '}
              <span className="text-gradient-brand">confidence.</span>
            </h1>
            <p className="mt-5 max-w-xl text-base leading-7 text-muted sm:text-lg">
              A focused place for organisations, teams, and candidates to manage secure examinations
              with clarity and control.
            </p>
            {status === 'authenticated' && user ? (
              <div className="mt-7 flex flex-wrap items-center gap-3">
                <p className="inline-flex items-center gap-2 rounded-full border border-brand/20 bg-brand/[0.08] px-4 py-2 text-sm font-medium text-brand shadow-sm">
                  <span className="h-2 w-2 rounded-full bg-success shadow-[0_0_0_4px_rgba(5,150,105,0.12)]" />
                  Welcome back, {user.profile?.firstName ?? user.email}
                </p>
              </div>
            ) : (
              <div className="mt-8 flex flex-wrap gap-3">
                <Link to="/login" className="home-primary-action">
                  Log in <ArrowRight size={16} />
                </Link>
                <Link to="/register" className="home-secondary-action">
                  Create an account
                </Link>
              </div>
            )}
            <div className="mt-8 flex flex-wrap gap-x-6 gap-y-2 text-xs text-muted">
              <span className="inline-flex items-center gap-2">
                <span className="h-1.5 w-1.5 rounded-full bg-success" />
                Secure by design
              </span>
              <span className="inline-flex items-center gap-2">
                <span className="h-1.5 w-1.5 rounded-full bg-brand" />
                Role-based access
              </span>
              <span className="inline-flex items-center gap-2">
                <span className="h-1.5 w-1.5 rounded-full bg-warning" />
                Real-time monitoring
              </span>
            </div>
          </div>

          <div className="relative mx-auto w-full max-w-sm lg:mx-0 lg:mb-2">
            <div className="absolute -inset-4 rounded-[2rem] bg-gradient-to-br from-brand/20 via-indigo-400/10 to-cyan-400/10 blur-2xl" aria-hidden="true" />
            <div className="relative rounded-2xl border border-white/40 bg-surface/80 p-5 shadow-[0_20px_50px_rgba(15,23,42,0.14)] backdrop-blur-xl dark:border-white/10">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-muted">Live overview</p>
                  <p className="mt-1 text-sm font-semibold text-ink">Examination control</p>
                </div>
                <span className="inline-flex items-center gap-1.5 rounded-full bg-success/10 px-2.5 py-1 text-[10px] font-semibold text-success">
                  <span className="h-1.5 w-1.5 rounded-full bg-success" />
                  Active
                </span>
              </div>
              <div className="mt-4 grid grid-cols-2 gap-3">
                <div className="rounded-xl border border-line/70 bg-surface-2/80 p-3">
                  <p className="text-[10px] font-medium uppercase tracking-wide text-muted">Integrity</p>
                  <p className="mt-1 text-lg font-bold text-ink">99.9%</p>
                  <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-line">
                    <div className="h-full w-[92%] rounded-full bg-[linear-gradient(90deg,#2563eb,#6366f1)]" />
                  </div>
                </div>
                <div className="rounded-xl border border-line/70 bg-surface-2/80 p-3">
                  <p className="text-[10px] font-medium uppercase tracking-wide text-muted">Monitoring</p>
                  <p className="mt-1 text-lg font-bold text-ink">Live</p>
                  <div className="mt-2 flex gap-1">
                    {[40, 65, 45, 80, 55, 70].map((h, i) => (
                      <div key={i} className="flex-1 rounded-full bg-brand/15" style={{ height: 22 }}>
                        <div className="mt-auto w-full rounded-full bg-[linear-gradient(180deg,#60a5fa,#2563eb)]" style={{ height: `${h}%`, marginTop: `${100 - h}%` }} />
                      </div>
                    ))}
                  </div>
                </div>
              </div>
              <div className="mt-3 space-y-2">
                {[
                  { label: 'Identity verified', tone: 'bg-success' },
                  { label: 'Session encrypted', tone: 'bg-brand' },
                  { label: 'Audit trail recorded', tone: 'bg-indigo-400' },
                ].map((row) => (
                  <div key={row.label} className="flex items-center gap-2.5 rounded-lg border border-line/60 bg-surface/70 px-3 py-2">
                    <span className={`h-1.5 w-1.5 rounded-full ${row.tone}`} />
                    <span className="text-[11px] font-medium text-muted">{row.label}</span>
                    <CheckCircle2 size={13} className="ml-auto text-success/80" />
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
        <div aria-hidden="true" className="home-orb home-orb-one" />
        <div aria-hidden="true" className="home-orb home-orb-two" />
        <div aria-hidden="true" className="home-orb home-orb-three" />
      </section>

      <section className="home-panel" aria-labelledby="home-procedures-heading">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div>
            <p className="home-eyebrow">App procedures</p>
            <h2 id="home-procedures-heading" className="mt-1 text-xl font-semibold tracking-tight">
              Start with the right process
            </h2>
          </div>
          <p className="text-xs text-muted">Steps follow the current ExamNexus workflow</p>
        </div>
        <div className="mt-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          <ProcedureCard
            icon={<KeyRound size={18} />}
            title="Register"
            text="Create an organisation account and submit verification evidence."
            steps={[
              'Enter organisation and primary administrator details.',
              'Add registration documents where available.',
              'Confirm the administrator email from the verification message.',
            ]}
            link={{ to: '/register', label: 'Open registration' }}
          />
          <ProcedureCard
            icon={<CheckCircle2 size={18} />}
            title="Verify"
            text="Review the recorded evidence and the human decision."
            steps={[
              'Decision support records criteria and a risk level.',
              'An authorised reviewer records approve, request info, reject or suspend.',
              'The reason and reviewer remain in the verification history.',
            ]}
            link={{ to: '/guidelines', label: 'Read verification procedure' }}
          />
          <ProcedureCard
            icon={<ClipboardList size={18} />}
            title="Take an exam"
            text="Find an assigned examination and follow its published instructions."
            steps={[
              'Open My Examinations and check availability.',
              'Start the attempt and use the server-controlled timer.',
              'Save answers, then submit the examination.',
            ]}
            link={{ to: '/candidate/exams', label: 'Open my examinations' }}
          />
          <ProcedureCard
            icon={<LockKeyhole size={18} />}
            title="Exam restrictions"
            text="Understand the controls configured for an examination."
            steps={[
              'Duration, attempts and availability come from the examination record.',
              'Security policy fields define browser, camera, URL and reconnection controls.',
              'Proctoring signals are advisory and never auto-disqualify a candidate.',
            ]}
            link={{ to: '/guidelines', label: 'Read restriction guidance' }}
          />
          <ProcedureCard
            icon={<BookOpenText size={18} />}
            title="Guideline Book"
            text="Open the complete Instruction Center."
            steps={[
              'Review registration and verification procedures.',
              'Check examination rules, restrictions and advisory review.',
              'See where no platform-wide fine schedule is configured.',
            ]}
            link={{ to: '/guidelines', label: 'Open Guideline Book' }}
          />
          <ProcedureCard
            icon={<Sparkles size={18} />}
            title="Platform status"
            text="Inspect live activity and account settings."
            steps={[
              'Activity shows recent examination attempts when available.',
              'Settings links to permitted platform administration screens.',
              'Access is governed by the account permissions in your session.',
            ]}
            link={{ to: '/activity', label: 'View activity' }}
          />
        </div>
      </section>

      <section className="home-panel">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div>
            <p className="home-eyebrow">Trusted examination partners</p>
            <h2 className="mt-1 text-xl font-semibold tracking-tight">
              Top organisations by completed exams
            </h2>
          </div>
          <p className="text-xs text-muted">Live database data</p>
        </div>
        {organisations.isLoading ? (
          <div className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {[1, 2, 3].map((item) => (
              <div key={item} className="h-20 animate-pulse rounded-2xl bg-surface-2" />
            ))}
          </div>
        ) : null}
        {organisations.isError ? (
          <p className="mt-5 rounded-xl border border-warning/30 bg-warning/10 p-4 text-sm text-warning">
            Organisation data is temporarily unavailable. Please try again shortly.
          </p>
        ) : null}
        {!organisations.isLoading && !organisations.isError && !organisations.data?.length ? (
          <p className="mt-5 rounded-xl border border-line bg-surface-2 p-5 text-sm text-muted">
            No approved organisations with completed exams are available yet.
          </p>
        ) : null}
        {organisations.data?.length ? (
          <div className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {organisations.data.map((organisation, index) => (
              <article key={organisation.id} className="home-rank-card">
                <span className="grid h-9 w-9 place-items-center rounded-xl bg-brand/10 text-sm font-bold text-brand">
                  {index + 1}
                </span>
                <div>
                  <h3 className="font-medium">{organisation.name}</h3>
                  <p className="mt-1 text-xs text-muted">
                    {organisation.examsConducted} completed{' '}
                    {organisation.examsConducted === 1 ? 'exam' : 'exams'}
                  </p>
                </div>
              </article>
            ))}
          </div>
        ) : null}
      </section>
    </div>
  );
}

function ProcedureCard({
  icon,
  title,
  text,
  steps,
  link,
}: {
  icon: ReactNode;
  title: string;
  text: string;
  steps: string[];
  link: { to: string; label: string };
}) {
  return (
    <article className="home-procedure-card">
      <div className="flex items-center gap-2">
        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-brand/10 text-brand">
          {icon}
        </span>
        <h3 className="text-sm font-semibold tracking-tight">{title}</h3>
      </div>
      <p className="mt-3 text-sm leading-6 text-muted">{text}</p>
      <ol className="mt-3 space-y-1.5 text-xs leading-5 text-muted">
        {steps.map((step, index) => (
          <li key={step} className="flex gap-2">
            <span className="font-semibold text-brand">{index + 1}.</span>
            <span>{step}</span>
          </li>
        ))}
      </ol>
      <Link to={link.to} className="mt-auto pt-4 text-xs font-semibold text-brand underline">
        {link.label}
      </Link>
    </article>
  );
}

export function SettingsPage() {
  const { status, user } = useAuth();
  if (status !== 'authenticated') return <LoginPrompt title="Sign in to view your settings." />;
  const canManage = hasPermission(
    user?.permissions ?? [],
    PERMISSIONS.PLATFORM_CONFIGURATION_MANAGE,
  );
  const isSuperAdmin = user?.globalRole === 'SUPER_ADMIN';
  return (
    <section className="home-panel mx-auto max-w-2xl home-enter">
      <Settings2 className="text-brand" size={28} />
      <h1 className="mt-4 text-2xl font-semibold tracking-tight">Settings</h1>
      <p className="mt-2 text-sm leading-6 text-muted">
        Settings are protected by your account permissions.
      </p>
      {canManage ? (
        <div className="mt-6 rounded-2xl border border-brand/20 bg-brand/10 p-5">
          <p className="font-medium text-brand">Platform administrator access</p>
          <p className="mt-1 text-sm text-muted">
            You can review and change platform configuration settings.
          </p>
          <div className="mt-4 flex flex-wrap gap-3">
            <Link to="/admin/configuration" className="home-primary-action">
              Open platform settings <ArrowRight size={16} />
            </Link>
            {isSuperAdmin && (
              <Link to="/admin/credentials" className="home-secondary-action">
                Change admin credentials <KeyRound size={16} />
              </Link>
            )}
          </div>
        </div>
      ) : (
        <div className="mt-6 rounded-2xl border border-line bg-surface-2 p-5">
          <p className="font-medium">Read-only access</p>
          <p className="mt-1 text-sm text-muted">
            There are no platform settings available for your role. Only authenticated Super Admins
            can change platform settings.
          </p>
        </div>
      )}
    </section>
  );
}

export function ActivityPage() {
  const { status, user } = useAuth();
  const isCandidate = Boolean(user?.tenantRoles?.includes('CANDIDATE'));
  const attempts = useQuery({
    queryKey: ['home', 'activity'],
    queryFn: ({ signal }) => apiGet<AttemptSummaryView[]>('/candidate/attempts', { signal }),
    enabled: status === 'authenticated' && isCandidate,
  });
  const staffActivity = useQuery({
    queryKey: ['home', 'staff-activity'],
    queryFn: ({ signal }) =>
      apiGet<Array<{
        id: string;
        action: string;
        resourceType: string;
        resourceId: string | null;
        examTitle: string | null;
        studentName: string | null;
        studentCode: string | null;
        createdAt: string;
      }>>('/auth/activity', { signal }),
    enabled: status === 'authenticated' && !isCandidate,
  });
  if (status !== 'authenticated') return <LoginPrompt title="Log in to view your activity." />;
  return (
    <section className="home-panel mx-auto max-w-3xl home-enter">
      <ClipboardList className="text-brand" size={28} />
      <h1 className="mt-4 text-2xl font-semibold tracking-tight">Activity</h1>
      <p className="mt-2 text-sm text-muted">Your recent examination activity, when available.</p>
      {!isCandidate ? (
        staffActivity.isLoading ? (
          <div className="mt-6 space-y-3">
            {[1, 2, 3].map((item) => <div key={item} className="h-16 animate-pulse rounded-xl bg-surface-2" />)}
          </div>
        ) : staffActivity.isError ? (
          <p className="mt-6 rounded-xl border border-danger/30 bg-danger/10 p-4 text-sm text-danger">
            Your activity could not be loaded. Please try again.
          </p>
        ) : !staffActivity.data?.length ? (
          <p className="mt-6 rounded-2xl border border-line bg-surface-2 p-5 text-sm text-muted">
            You have no recorded activity yet.
          </p>
        ) : (
          <div className="mt-6 space-y-3">
            {staffActivity.data.map((item) => (
              <article key={item.id} className="rounded-2xl border border-line p-4">
                <p className="font-medium">{item.action.replaceAll('.', ' ')}</p>
                <p className="mt-1 text-xs text-muted">
                  {item.examTitle ?? `${item.resourceType} ${item.resourceId ?? ''}`}
                  {item.studentName ? ` · ${item.studentName}` : ''}
                  {item.studentCode ? ` (${item.studentCode})` : ''}
                </p>
                <time className="mt-2 block text-[11px] text-muted">{new Date(item.createdAt).toLocaleString()}</time>
              </article>
            ))}
          </div>
        )
      ) : attempts.isLoading ? (
        <div className="mt-6 space-y-3">
          {[1, 2, 3].map((item) => (
            <div key={item} className="h-16 animate-pulse rounded-xl bg-surface-2" />
          ))}
        </div>
      ) : attempts.isError ? (
        <p className="mt-6 rounded-xl border border-danger/30 bg-danger/10 p-4 text-sm text-danger">
          Your activity could not be loaded. Please try again.
        </p>
      ) : !attempts.data?.length ? (
        <p className="mt-6 rounded-2xl border border-line bg-surface-2 p-5 text-sm text-muted">
          You have no examination activity yet.
        </p>
      ) : (
        <div className="mt-6 space-y-3">
          {attempts.data.slice(0, 10).map((attempt) => (
            <div
              key={attempt.id}
              className="flex items-center justify-between gap-3 rounded-2xl border border-line p-4"
            >
              <div>
                <p className="font-medium">{attempt.examinationTitle}</p>
                <p className="mt-1 text-xs text-muted">
                  Attempt {attempt.attemptNumber} ·{' '}
                  {attempt.submittedAt
                    ? new Date(attempt.submittedAt).toLocaleDateString()
                    : 'Not submitted'}
                </p>
              </div>
              <span className="rounded-full bg-brand/10 px-3 py-1 text-xs font-medium text-brand">
                {attempt.status.replaceAll('_', ' ')}
              </span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

export function InstructionsPage() {
  const { status, user } = useAuth();
  const isCandidate = Boolean(user?.tenantRoles?.includes('CANDIDATE'));
  const exams = useQuery({
    queryKey: ['home', 'instructions'],
    queryFn: ({ signal }) => apiGet<CandidateExamView[]>('/candidate/exams', { signal }),
    enabled: status === 'authenticated' && isCandidate,
  });

  return (
    <div className="mx-auto max-w-4xl space-y-6 home-enter">
      <section className="home-panel">
        <BookOpenText className="text-brand" size={28} />
        <h1 className="mt-4 text-2xl font-semibold tracking-tight">Guidelines & instructions</h1>
        <p className="mt-2 max-w-2xl text-sm leading-6 text-muted">
          A concise overview of the instructions and guidelines that apply in ExamNexus. The
          complete, source-backed guidance is available in the Instruction Center.
        </p>
        <div className="mt-6 grid gap-3 sm:grid-cols-3">
          <InstructionOverview
            icon={<BookOpenText size={17} />}
            title="Exam instructions"
            text="Published by the organisation that created the examination and repeated inside the attempt."
          />
          <InstructionOverview
            icon={<CheckCircle2 size={17} />}
            title="Verification"
            text="Evidence is checked, a risk level is recorded, and an authorised reviewer decides the outcome."
          />
          <InstructionOverview
            icon={<LockKeyhole size={17} />}
            title="Attempt controls"
            text="Server-controlled timing, configured security policies, and advisory proctoring review."
          />
        </div>
      </section>

      {status !== 'authenticated' ? (
        <LoginPrompt title="Log in to view your examination instructions." />
      ) : (
        <section className="home-panel">
          <h2 className="text-lg font-semibold tracking-tight">Your examination instructions</h2>
          <p className="mt-1 text-sm text-muted">
            Published by the organisation that created your examination.
          </p>
          {!isCandidate ? (
            <p className="mt-6 rounded-2xl border border-line bg-surface-2 p-5 text-sm text-muted">
              No examination instructions are available for this account.
            </p>
          ) : exams.isLoading ? (
            <div className="mt-6 h-28 animate-pulse rounded-xl bg-surface-2" />
          ) : exams.isError ? (
            <p className="mt-6 rounded-xl border border-danger/30 bg-danger/10 p-4 text-sm text-danger">
              Instructions could not be loaded. Please try again.
            </p>
          ) : !exams.data?.some((exam) => exam.instructions) ? (
            <p className="mt-6 rounded-2xl border border-line bg-surface-2 p-5 text-sm text-muted">
              No published examination instructions are available yet.
            </p>
          ) : (
            <div className="mt-6 space-y-4">
              {exams.data
                .filter((exam) => exam.instructions)
                .map((exam) => (
                  <article key={exam.id} className="rounded-2xl border border-line p-5">
                    <h3 className="font-medium">{exam.title}</h3>
                    <p className="mt-3 whitespace-pre-wrap text-sm leading-6 text-muted">
                      {exam.instructions}
                    </p>
                    {exam.available && (
                      <p className="mt-3 flex items-center gap-1.5 text-xs font-medium text-success">
                        <CheckCircle2 size={14} /> Available to take
                      </p>
                    )}
                  </article>
                ))}
            </div>
          )}
        </section>
      )}

      <div className="flex justify-center">
        <Link to="/guidelines" className="home-primary-action">
          View the Guideline Book / Instruction Center <ArrowRight size={16} />
        </Link>
      </div>
    </div>
  );
}

function InstructionOverview({
  icon,
  title,
  text,
}: {
  icon: ReactNode;
  title: string;
  text: string;
}) {
  return (
    <article className="rounded-2xl border border-line bg-surface-2 p-4">
      <span className="flex items-center gap-2 text-sm font-semibold text-brand">
        {icon} {title}
      </span>
      <p className="mt-2 text-sm leading-6 text-muted">{text}</p>
    </article>
  );
}
