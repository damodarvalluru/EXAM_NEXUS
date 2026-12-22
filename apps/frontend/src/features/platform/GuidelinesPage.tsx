import {
  ArrowLeft,
  BadgeCheck,
  BookOpenText,
  ClipboardCheck,
  FileCheck2,
  ShieldCheck,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import type { ReactNode } from 'react';

/**
 * Source-backed guidance only. This page describes behaviour that is already
 * implemented in ExamNexus; it does not introduce a policy, fine or sanction.
 */
export function GuidelinesPage() {
  return (
    <div className="guidelines-page mx-auto max-w-5xl space-y-6 home-enter">
      <header className="home-panel guidelines-hero">
        <div className="flex items-start gap-4">
          <span className="grid h-12 w-12 shrink-0 place-items-center rounded-2xl bg-brand/10 text-brand">
            <BookOpenText size={24} />
          </span>
          <div>
            <p className="home-eyebrow">Instruction Center</p>
            <h1 className="mt-2 text-2xl font-semibold tracking-tight sm:text-3xl">Guideline Book</h1>
            <p className="mt-3 max-w-3xl text-sm leading-7 text-muted">
              Exams, connected with confidence. This book explains the procedures and controls that
              ExamNexus already applies. Examination-specific instructions published by an
              organisation remain the authoritative instructions for that examination.
            </p>
          </div>
        </div>
        <div className="mt-6 flex flex-wrap gap-3">
          <Link to="/instructions" className="home-secondary-action">
            <ArrowLeft size={16} /> Back to instructions
          </Link>
          <Link to="/candidate/exams" className="home-primary-action">
            My examinations
          </Link>
        </div>
      </header>

      <Section
        icon={<FileCheck2 size={19} />}
        title="Purpose and scope"
        subtitle="What the platform is designed to do"
      >
        <Item title="Platform purpose">
          ExamNexus is a multi-tenant platform for organisations, teams and candidates to host and
          manage secure examinations. Each organisation manages its own users, candidates,
          examinations and results.
        </Item>
        <Item title="Published instructions">
          Instructions are supplied by the organisation that created the examination. They are shown
          on the Instructions page and again inside the examination attempt.
        </Item>
        <Item title="Scope of this book">
          This page records platform behaviour and review procedures only. It does not add new
          rules, fines or sanctions beyond what the platform already records.
        </Item>
      </Section>

      <Section
        icon={<BadgeCheck size={19} />}
        title="Registration and verification"
        subtitle="The actual onboarding workflow"
      >
        <Item title="1. Submit registration">
          The public registration form records the organisation details, primary administrator and
          any verification documents. The submission is stored with a verification record and a
          trial subscription.
        </Item>
        <Item title="2. Check verification evidence">
          The platform records deterministic decision support for the registration number, official
          email domain, website, website/email match, contact phone, registration documents,
          administrator name and legal name. It records a LOW, MODERATE or HIGH risk level and flags
          submissions that need manual review.
        </Item>
        <Item title="3. Human review decides the outcome">
          Decision support never approves or rejects an organisation by itself. An authorised reviewer
          records APPROVE, REQUEST_INFO, REJECT, SUSPEND or REACTIVATE. A reason is required before
          approving or reactivating a submission that was flagged for manual review.
        </Item>
        <Item title="4. Review history is retained">
          The organisation detail screen shows the verification history, criteria, reviewer, decision,
          reason and review time. Audit records are retained separately for the decision.
        </Item>
      </Section>

      <Section
        icon={<ClipboardCheck size={19} />}
        title="Examination procedures"
        subtitle="How an attempt moves from assignment to submission"
      >
        <Item title="Find an assigned examination">
          Candidates open My Examinations to see assigned examinations, availability windows,
          duration, total marks and attempts used. The portal explains when an examination is not
          available.
        </Item>
        <Item title="Review instructions before starting">
          The examination card and attempt screen display the instructions supplied by the
          organisation. Questions display their marks and any negative marking configured for that
          question.
        </Item>
        <Item title="Use the server-controlled clock">
          An attempt starts with a server end time. That end time is authoritative; the candidate
          portal displays the remaining time from it.
        </Item>
        <Item title="Save and submit">
          Answers are saved explicitly with Save answer, and the attempt is finished with Submit
          examination. The attempt status and submission time are recorded in the candidate's
          activity.
        </Item>
      </Section>

      <Section
        icon={<ShieldCheck size={19} />}
        title="Assessment controls and restrictions"
        subtitle="Controls configured on the examination record"
      >
        <Item title="Attempt limits and availability">
          Each examination defines its duration, marks, maximum attempts and availability window.
          The candidate portal applies these values when it determines whether an examination can be
          started.
        </Item>
        <Item title="Security policy settings">
          An examination can carry an organisation-configured security policy covering browser and
          device requirements, screen capture, camera, permitted URLs, application restrictions,
          disconnection handling, reconnection limits, fullscreen and tab-switch event recording.
          Candidates should follow the instructions published for their specific examination.
        </Item>
        <Item title="Proctoring signals are advisory">
          Browser, device and connection events are indicators, not proof of misconduct. Risk scores
          never automatically disqualify a candidate. A reviewer inspects the recorded evidence and
          may record a human review note and appeal status; the review screen does not create a
          finding or sanction.
        </Item>
      </Section>

      <Section
        icon={<BookOpenText size={19} />}
        title="Fines and penalties"
        subtitle="No platform-wide schedule is configured"
      >
        <Item title="No global fine schedule">
          ExamNexus does not define a platform-wide fine or penalty schedule. This book does not add
          one. Any organisation-published examination instructions should be read for that
          examination's own rules.
        </Item>
        <Item title="Negative marking is examination-specific">
          Negative marking is shown only when a question defines it. The attempt screen displays the
          deduction for a wrong answer next to that question.
        </Item>
        <Item title="No automatic disqualification">
          Proctoring and risk signals do not create a fine, sanction or automatic disqualification.
          Human review records context only.
        </Item>
      </Section>

      <Section
        icon={<ShieldCheck size={19} />}
        title="Organisation lifecycle & user access governance"
        subtitle="How organisation-level decisions differ from individual-user restrictions"
      >
        <Item title="Organisation lifecycle decisions">
          Platform administrators review organisations using Approve, Request Information, Reject,
          Suspend, Reactivate, Re-register, Disable, Blacklist, and Delete. Every decision is
          stored in the organisation status history and triggers notifications across Email, SMS,
          and WhatsApp (where configured) with the organisation name, decision, reason, next steps,
          and application link.
        </Item>
        <Item title="Organisation disablement, blacklisting & re-registration">
          When an organisation is disabled, blacklisted, suspended, rejected, or marked for
          re-registration, all associated organisation admin and staff accounts lose access
          immediately and active sessions are revoked. Organisation data is preserved until an
          authorised permanent deletion workflow is completed with backup verification and step-up
          authentication.
        </Item>
        <Item title="Individual user restriction (non-removable duration)">
          When the platform admin restricts an individual user, the specified duration must be
          confirmed before applying. Once active, neither the user nor the application admin can
          remove or shorten the restriction; both must wait until the expiry time passes. Access
          is restored automatically upon expiry provided no other restriction or organisation block
          applies.
        </Item>
        <Item title="Six-month user disablement & early re-enablement">
          Disabling an individual user revokes access for exactly six (6) months from the effective
          date and may notify the user via Email and SMS. Unlike a restriction, the platform admin
          can re-enable a disabled user at any time before the six-month period ends; otherwise
          access restores automatically on expiry if no other restriction applies.
        </Item>
        <Item title="User blacklisting & removal">
          A blacklisted user loses ExamNexus access indefinitely until the platform admin explicitly
          removes them from the blacklist. Upon removal, access is restored only if no active
          restriction, disablement, or organisation-level block remains in effect.
        </Item>
        <Item title="Strict separation of scope">
          Individual-user restrictions, disablements, and blacklists affect only the targeted user.
          Even if an organisation admin is individually restricted, disabled, or blacklisted, other
          authorised users of that organisation continue working normally. Conversely,
          organisation-level disablement or blacklisting blocks the entire organisation without
          overwriting individual user restriction records.
        </Item>
      </Section>

      <footer className="home-panel flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-muted">
          Source: the workflows and controls currently implemented in ExamNexus.
        </p>
        <Link to="/instructions" className="text-sm font-medium text-brand underline">
          Return to Instructions
        </Link>
      </footer>
    </div>
  );
}

function Section({
  icon,
  title,
  subtitle,
  children,
}: {
  icon: ReactNode;
  title: string;
  subtitle: string;
  children: ReactNode;
}) {
  return (
    <section className="home-panel guideline-section">
      <div className="flex items-center gap-3">
        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-brand/10 text-brand">
          {icon}
        </span>
        <div>
          <h2 className="text-lg font-semibold tracking-tight">{title}</h2>
          <p className="text-xs text-muted">{subtitle}</p>
        </div>
      </div>
      <div className="mt-5 grid gap-3 sm:grid-cols-2">{children}</div>
    </section>
  );
}

function Item({ title, children }: { title: string; children: ReactNode }) {
  return (
    <article className="rounded-2xl border border-line bg-surface-2 p-4">
      <h3 className="text-sm font-semibold text-ink">{title}</h3>
      <p className="mt-2 text-sm leading-6 text-muted">{children}</p>
    </article>
  );
}
