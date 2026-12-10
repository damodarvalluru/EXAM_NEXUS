import { Link } from 'react-router-dom';
import { Card } from '../../components/ui/Card';
import { PageHeader } from '../../components/ui/DataState';

const helpTopics = [
  {
    title: 'Login and password',
    detail:
      'Check that you are using the identifier and password configured by your organisation. Passwords are case-sensitive. If your account is locked or you need a reset, contact your organisation administrator.',
  },
  {
    title: 'Authentication or verification',
    detail:
      'Use the organisation selected for your examination link and the student account associated with that organisation. If multi-factor authentication is enabled, sign in through the normal Student Portal and complete the configured verification step.',
  },
  {
    title: 'Examination access',
    detail:
      'The organisation must publish the examination and enrol your student record with eligibility for that specific examination. Use the examination-access link supplied by your organisation. Closed or expired links must be replaced by an organisation administrator.',
  },
  {
    title: 'Your organisation has not enrolled you',
    detail:
      'Your organisation has not enrolled you for this exam. Please contact your organisation administrator for further queries. From the examination portal you can either send your registration details to the selected organisation for enrolment, or notify that organisation with your name, Roll Number, and issue. The organisation reviews these requests and enables access when appropriate.',
  },
  {
    title: 'Result access',
    detail:
      'Use the separate result-access link and the identifier shown on that link. Results are available only after the organisation has approved and published them for your examination.',
  },
];

export function StudentHelpCentrePage() {
  return (
    <div className="mx-auto max-w-4xl space-y-5 py-8">
      <PageHeader
        title="Student Help Centre"
        subtitle="Guidance for login, authentication, examination access, and enrolment."
      />
      <div className="grid gap-4">
        {helpTopics.map((topic) => (
          <Card key={topic.title} title={topic.title}>
            <p className="text-sm leading-6 text-muted">{topic.detail}</p>
          </Card>
        ))}
      </div>
      <p className="text-sm text-muted">
        Return to <Link to="/" className="text-brand underline">ExamNexus</Link> or contact your organisation administrator for account-specific support.
      </p>
    </div>
  );
}
