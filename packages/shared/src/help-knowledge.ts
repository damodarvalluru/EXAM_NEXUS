export type AssistantAudience =
  | 'PUBLIC'
  | 'STUDENT'
  | 'ORG_STAFF'
  | 'ORG_ADMIN'
  | 'APP_ADMIN';

export type HelpCategory =
  | 'GETTING_STARTED'
  | 'GUIDELINES'
  | 'EXAMINATIONS'
  | 'RESULTS_CERTIFICATES'
  | 'SECURITY_LOGIN'
  | 'ADMINISTRATION';

export interface HelpArticle {
  id: string;
  title: string;
  category: HelpCategory;
  audiences: AssistantAudience[];
  summary: string;
  content: string;
  keywords: string[];
  linkLabel?: string;
  linkPath?: string;
  relatedPaths?: Array<{ label: string; path: string }>;
}

export interface AssistantKnowledgeResponse {
  audience: AssistantAudience;
  aiConfigured: boolean;
  provider: 'GEMINI' | 'OPENAI_COMPATIBLE' | null;
  mode: 'LLM' | 'KNOWLEDGE_SEARCH';
  articles: HelpArticle[];
}

export interface AssistantAskRequest {
  question: string;
}

export interface AssistantSourceRef {
  id: string;
  title: string;
  category: HelpCategory;
  summary: string;
  linkLabel?: string;
  linkPath?: string;
}

export interface AssistantAskResponse {
  audience: AssistantAudience;
  mode: 'LLM' | 'KNOWLEDGE_SEARCH';
  provider: 'GEMINI' | 'OPENAI_COMPATIBLE' | null;
  answer: string;
  sources: AssistantSourceRef[];
  notice?: string | null;
}

export const HELP_CATEGORY_LABELS: Record<HelpCategory, string> = {
  GETTING_STARTED: 'Getting Started',
  GUIDELINES: 'Guidelines & Policies',
  EXAMINATIONS: 'Examinations',
  RESULTS_CERTIFICATES: 'Results & Certificates',
  SECURITY_LOGIN: 'Security & Login',
  ADMINISTRATION: 'Administration',
};

export const ASSISTANT_AUDIENCE_LABELS: Record<AssistantAudience, string> = {
  PUBLIC: 'Visitor',
  STUDENT: 'Student / Candidate',
  ORG_STAFF: 'Organisation Staff',
  ORG_ADMIN: 'Organisation Admin',
  APP_ADMIN: 'App Admin',
};

/**
 * Authoritative, source-backed knowledge base reflecting ONLY behaviour,
 * workflows, and controls that are actually implemented in ExamNexus.
 * Both the Help Centre UI and the role-aware AI Assistant read from this source.
 */
export const EXAMNEXUS_HELP_ARTICLES: readonly HelpArticle[] = [
  {
    id: 'platform-purpose',
    title: 'ExamNexus Platform Overview & Scope',
    category: 'GETTING_STARTED',
    audiences: ['PUBLIC', 'STUDENT', 'ORG_STAFF', 'ORG_ADMIN', 'APP_ADMIN'],
    summary: 'Multi-tenant architecture, roles, and authoritative instruction rules.',
    content:
      'ExamNexus is a multi-tenant online examination management platform. Each organisation independently manages its own users, candidates, departments, question banks, examinations, evaluations, and results. Examination-specific instructions published by an organisation remain the authoritative rules for that examination.',
    keywords: ['overview', 'purpose', 'examnexus', 'multi-tenant', 'scope', 'about', 'what is'],
    linkLabel: 'Open Guideline Book',
    linkPath: '/guidelines',
    relatedPaths: [
      { label: 'Instructions', path: '/instructions' },
      { label: 'Home', path: '/' },
    ],
  },
  {
    id: 'org-registration-verification',
    title: 'Organisation Registration & Verification Workflow',
    category: 'GETTING_STARTED',
    audiences: ['PUBLIC', 'ORG_ADMIN', 'APP_ADMIN'],
    summary: 'How organisations register, submit evidence, and complete human review.',
    content:
      'Organisations register through the public registration form with organisation details, primary administrator info, and verification documents. ExamNexus records deterministic decision support (LOW, MODERATE, or HIGH risk) across email domain, registration number, website, phone, and documents. Decision support never approves or rejects an organisation automatically: an authorised reviewer must record Approve, Request Information, Reject, Suspend, or Reactivate with a reason logged in verification history and audit logs.',
    keywords: ['register', 'registration', 'verification', 'onboarding', 'approve', 'organisation', 'organization', 'review'],
    linkLabel: 'Open Registration',
    linkPath: '/register',
    relatedPaths: [{ label: 'Guideline Book', path: '/guidelines' }],
  },
  {
    id: 'login-password-mfa',
    title: 'Login, Password Visibility, MFA & Forgot Password',
    category: 'SECURITY_LOGIN',
    audiences: ['PUBLIC', 'STUDENT', 'ORG_STAFF', 'ORG_ADMIN', 'APP_ADMIN'],
    summary: 'Signing in, toggling password visibility, 6-digit authenticator MFA, and resetting passwords.',
    content:
      'Sign in using your registered username/email and password via the Sign In page (or Organisation Sign In for Admin vs User login). Every password input includes a Show/Hide toggle button. If authenticator-app MFA is enabled, enter all 6 digits across the six boxes for automatic verification. Forgot Password validates that the entered email matches an eligible registered account before dispatching the reset email via the existing mail service. Mobile OTP verification checks format and registered mobile number and requires configured SMS gateway credentials.',
    keywords: ['login', 'sign in', 'password', 'forgot', 'reset', 'mfa', 'authenticator', 'otp', 'sms', 'show', 'hide', 'google'],
    linkLabel: 'Forgot Password',
    linkPath: '/password/forgot',
    relatedPaths: [
      { label: 'Organisation Sign In', path: '/org/sign-in' },
      { label: 'Standard Login', path: '/login' },
    ],
  },
  {
    id: 'student-exam-access',
    title: 'Taking an Examination & Access Troubleshooting',
    category: 'EXAMINATIONS',
    audiences: ['PUBLIC', 'STUDENT', 'ORG_STAFF', 'ORG_ADMIN'],
    summary: 'Finding assigned exams, server-controlled timers, saving answers, and enrolment issues.',
    content:
      'To take an exam, your organisation must publish it and enrol your student record. Open My Examinations (or the exam-access link supplied by your organisation). Review published instructions and negative marking before starting. Attempts use an authoritative server end time. Save answers explicitly and submit before the timer expires. If you see that your organisation has not enrolled you, submit an enrolment request or notify your organisation administrator with your name and Roll Number.',
    keywords: ['exam', 'examination', 'start', 'timer', 'save', 'submit', 'enrolled', 'enrolment', 'access link', 'attempt', 'negative marking'],
    linkLabel: 'My Examinations',
    linkPath: '/candidate/exams',
    relatedPaths: [
      { label: 'Instructions', path: '/instructions' },
      { label: 'Guideline Book', path: '/guidelines' },
    ],
  },
  {
    id: 'proctoring-advisory-policy',
    title: 'Assessment Controls, Fines & Advisory Proctoring Policy',
    category: 'GUIDELINES',
    audiences: ['PUBLIC', 'STUDENT', 'ORG_STAFF', 'ORG_ADMIN', 'APP_ADMIN'],
    summary: 'Security settings, no global fine schedule, and human-reviewed proctoring signals.',
    content:
      'Examinations may configure browser/device rules, fullscreen monitoring, tab-switch recording, camera/screen settings, and disconnection limits. Browser and device events are advisory security signals for human review only—risk scores NEVER automatically disqualify a candidate or prove misconduct. ExamNexus does not define a platform-wide fine or penalty schedule; negative marking applies only where explicitly defined on a question.',
    keywords: ['proctoring', 'policy', 'fine', 'penalty', 'tab switch', 'fullscreen', 'cheating', 'disqualify', 'risk', 'security policy', 'guideline'],
    linkLabel: 'Read Guideline Book',
    linkPath: '/guidelines',
  },
  {
    id: 'results-access-and-sessions',
    title: 'Viewing Exam Results & Student Result-Access Sessions',
    category: 'RESULTS_CERTIFICATES',
    audiences: ['PUBLIC', 'STUDENT', 'ORG_STAFF', 'ORG_ADMIN'],
    summary: 'How published results and short-lived password-protected result-access sessions work.',
    content:
      'Results become visible only after an organisation approves and publishes them according to its Result Display Settings. When an Organisation Admin opens a Student Result-Access Session, students receive a session link valid for strictly 1 to 59 minutes. To enter, students must verify BOTH their own student credentials AND the common session password set by the admin. Once verified, students see strictly their own profile details, exam attempts, published results, performance summary, and scoped activity—never another student’s records. Expired or revoked sessions cannot be reused.',
    keywords: ['result', 'results', 'score', 'session', 'result session', 'common password', 'performance', 'report', 'history', 'published'],
    linkLabel: 'Open Instructions',
    linkPath: '/instructions',
  },
  {
    id: 'certificates-stamp-verification',
    title: 'Certificates, Official ExamNexus Stamp & Public Verification',
    category: 'RESULTS_CERTIFICATES',
    audiences: ['PUBLIC', 'STUDENT', 'ORG_STAFF', 'ORG_ADMIN', 'APP_ADMIN'],
    summary: 'Issued certificates, official verification stamp with examiner details, PDF/print, and QR verification.',
    content:
      'Certificates are issued from published, passing examination results. Every certificate preview, printed copy, and downloaded PDF includes the official ExamNexus Verification Seal displaying application identification, verification status, the examiner’s name, issue date, and certificate number, alongside a scannable verification QR code. Anyone can verify a certificate publicly using its verification code without signing in. Revoked certificates immediately show as NOT VERIFIED.',
    keywords: ['certificate', 'stamp', 'seal', 'examiner', 'verify', 'verification', 'qr', 'pdf', 'print', 'revoke'],
    linkLabel: 'Verify a Certificate',
    linkPath: '/verify-certificate',
  },
  {
    id: 'student-reevaluation-request',
    title: 'Requesting Result Re-Evaluation',
    category: 'RESULTS_CERTIFICATES',
    audiences: ['STUDENT', 'ORG_STAFF', 'ORG_ADMIN'],
    summary: 'How candidates request formal re-evaluation of a published examination result.',
    content:
      'After a result is published, eligible students can submit a re-evaluation request directly from their result view with a clear reason. Requests are recorded persistently in the database and routed to authorised organisation evaluators/admins. Previous evaluation scores and complete audit history are preserved whenever marks are revised.',
    keywords: ['reevaluation', 're-evaluation', 'revaluate', 'review marks', 'appeal', 'recheck', 'score dispute'],
    linkLabel: 'My Examinations',
    linkPath: '/candidate/exams',
  },
  {
    id: 'staff-question-bank-ai',
    title: 'Question Bank, Import/Export & AI Question Drafts',
    category: 'EXAMINATIONS',
    audiences: ['ORG_STAFF', 'ORG_ADMIN'],
    summary: 'Managing subjects, question types, bulk imports, and faculty-reviewed AI drafts.',
    content:
      'Authorised staff and organisation admins manage question banks across single choice, multiple choice, true/false, fill-in-the-blank, short answer, long answer, and essay types, including difficulty levels, tags, marks, negative marking, and bulk import/export. When GEMINI_API_KEY or OPENAI_API_KEY is configured on the server, AI-assisted generation returns unreviewed DRAFT questions only—faculty must review, edit, and explicitly approve them before adding them to a question bank.',
    keywords: ['question bank', 'questions', 'import', 'export', 'csv', 'ai generate', 'draft', 'faculty review', 'mcq', 'essay'],
    linkLabel: 'Open Question Bank',
    linkPath: '/org/question-bank',
  },
  {
    id: 'staff-evaluation-and-monitoring',
    title: 'Live Monitoring, Evaluation & Result Publication',
    category: 'EXAMINATIONS',
    audiences: ['ORG_STAFF', 'ORG_ADMIN'],
    summary: 'Assigning evaluators, manual descriptive grading, live exam monitoring, and result approval.',
    content:
      'Organisations can monitor active examination attempts in real time under Live Examination Monitoring and review advisory proctoring signals under Proctoring Review. Authorised evaluators review objective auto-grading, grade descriptive answers, run re-evaluations with full audit history, and submit results for approval. Organisation admins must configure mandatory Result Display Settings (such as immediate vs delayed score display) before publishing examinations.',
    keywords: ['evaluation', 'evaluate', 'monitoring', 'live', 'proctoring review', 'approval', 'publish result', 'display settings', 'grading'],
    linkLabel: 'Open Evaluation',
    linkPath: '/org/evaluation',
    relatedPaths: [
      { label: 'Live Monitoring', path: '/org/live-monitoring' },
      { label: 'Result Approval', path: '/org/results/approval' },
      { label: 'Proctoring Review', path: '/org/proctoring' },
    ],
  },
  {
    id: 'org-admin-result-sessions-guide',
    title: 'Managing Student Result-Access Sessions (Org Admin Guide)',
    category: 'ADMINISTRATION',
    audiences: ['ORG_ADMIN'],
    summary: 'Creating 1–59 minute sessions, enforcing the 2-session/7-day quota, and revoking access.',
    content:
      'Only Organisation Administrators (ORG_ADMIN) can create student result-access sessions at /org/result-sessions. Each session requires a title, a duration strictly below 60 minutes (1–59 minutes), and one common password (minimum 8 characters, stored hashed with Argon2id). The backend enforces a strict maximum of 2 sessions per rolling 7-day period per Organisation Admin. Share the generated /result-session/:id link and common password securely with students. You can revoke any active session immediately; all creations, verifications, and revocations are audit-logged.',
    keywords: ['result sessions', 'create session', 'quota', '7 days', '59 minutes', 'two sessions', 'revoke session', 'org admin', 'common password'],
    linkLabel: 'Open Result Access Sessions',
    linkPath: '/org/result-sessions',
    relatedPaths: [
      { label: 'Certificates', path: '/org/certificates' },
      { label: 'Results', path: '/org/results' },
    ],
  },
  {
    id: 'org-admin-users-and-isolation',
    title: 'Organisation Users, Roles & Tenant Data Isolation',
    category: 'ADMINISTRATION',
    audiences: ['ORG_ADMIN'],
    summary: 'Managing department users, RBAC permissions, candidates, and strict tenant boundaries.',
    content:
      'Organisation Admins invite and manage users, assign roles/permissions, onboard candidates, and configure organisation profile and integrations. All queries are strictly scoped by tenantId on the server so no organisation can view or modify another organisation’s examinations, candidates, question banks, or results.',
    keywords: ['users', 'roles', 'permissions', 'rbac', 'candidates', 'departments', 'isolation', 'tenant', 'org profile'],
    linkLabel: 'Manage Users',
    linkPath: '/org/users',
    relatedPaths: [
      { label: 'Organisation Roles', path: '/org/roles' },
      { label: 'Candidates', path: '/org/candidates' },
      { label: 'Organisation Profile', path: '/org/profile' },
    ],
  },
  {
    id: 'app-admin-org-lifecycle',
    title: 'App Admin Organisation Lifecycle & Review Controls',
    category: 'ADMINISTRATION',
    audiences: ['APP_ADMIN'],
    summary: 'Approve, reject, request info, suspend, reactivate, re-register, blacklist, disable, and delete.',
    content:
      'Platform administrators manage organisation lifecycle transitions from /admin/organisations and /admin/verification. Available decisions include Approve, Request Information, Reject, Suspend, Reactivate, Re-register, Blacklist, Disable, and Delete (requires backup confirmation and step-up verification). Approved organisations are immediately removed from pending review alerts. Disabling, blacklisting, suspending, rejecting, or requiring re-registration immediately blocks organisation accounts and revokes active sessions.',
    keywords: ['app admin', 'super admin', 'lifecycle', 'suspend', 'blacklist', 'disable', 'reactivate', 're-register', 'delete organisation', 'review alerts'],
    linkLabel: 'Manage Organisations',
    linkPath: '/admin/organisations',
    relatedPaths: [
      { label: 'Overview', path: '/admin/overview' },
      { label: 'Verification Queue', path: '/admin/verification' },
    ],
  },
  {
    id: 'app-admin-user-restrictions',
    title: 'Individual User Restrictions, 6-Month Disablement & Blacklisting',
    category: 'ADMINISTRATION',
    audiences: ['APP_ADMIN'],
    summary: 'Non-removable restriction duration, 6-month disablement, and strict scope separation.',
    content:
      'Individual user restrictions require a confirmed duration and cannot be shortened or removed early by either the user or the app admin—access restores automatically upon expiry if no other block applies. Disabling an individual user lasts exactly six (6) months and may be lifted early by the app admin. Blacklisting blocks an individual user indefinitely until explicitly removed. Individual user actions affect only that user and never block other authorised members of their organisation.',
    keywords: ['restrict user', 'restriction', 'six month', '6 month', 'disable user', 'blacklist user', 're-enable', 'scope separation'],
    linkLabel: 'Manage Users',
    linkPath: '/admin/users',
    relatedPaths: [
      { label: 'Audit Logs', path: '/admin/audit-logs' },
      { label: 'Security Centre', path: '/admin/security' },
    ],
  },
  {
    id: 'app-admin-security-audit-ops',
    title: 'Platform Security, Audit Logs, Health & Integration Monitoring',
    category: 'ADMINISTRATION',
    audiences: ['APP_ADMIN'],
    summary: 'Reviewing authentication events, immutable audit trails, system health, and support tickets.',
    content:
      'App Admins inspect platform-wide Authentication Logs, Audit Logs, Security Alerts/Incidents, Integration Monitoring, System Health, Live Attempts, Billing, and Support Tickets from the Admin Console. All sensitive lifecycle actions, certificate revocations, result-session actions, and permission changes are persisted in immutable audit records.',
    keywords: ['audit logs', 'auth logs', 'security', 'incidents', 'health', 'monitoring', 'integrations', 'support', 'billing'],
    linkLabel: 'Open Audit Logs',
    linkPath: '/admin/audit-logs',
    relatedPaths: [
      { label: 'Auth Logs', path: '/admin/auth-logs' },
      { label: 'Security Centre', path: '/admin/security' },
      { label: 'System Health', path: '/admin/health' },
    ],
  },
];

export function filterKnowledgeForRole(audience: AssistantAudience): HelpArticle[] {
  return EXAMNEXUS_HELP_ARTICLES.filter((article) => article.audiences.includes(audience));
}

export function searchKnowledge(
  audience: AssistantAudience,
  query: string,
  limit = 5,
): HelpArticle[] {
  const allowed = filterKnowledgeForRole(audience);
  const cleaned = query.trim().toLowerCase();
  if (!cleaned) return allowed.slice(0, limit);

  const tokens = cleaned
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/\s+/)
    .filter((token) => token.length >= 2);

  const scored = allowed.map((article) => {
    const titleLower = article.title.toLowerCase();
    const summaryLower = article.summary.toLowerCase();
    const contentLower = article.content.toLowerCase();
    const keywordJoined = article.keywords.join(' ').toLowerCase();
    let score = 0;

    if (titleLower.includes(cleaned)) score += 12;
    if (keywordJoined.includes(cleaned)) score += 10;
    if (summaryLower.includes(cleaned)) score += 6;
    if (contentLower.includes(cleaned)) score += 4;

    for (const token of tokens) {
      if (titleLower.includes(token)) score += 5;
      if (keywordJoined.includes(token)) score += 4;
      if (summaryLower.includes(token)) score += 2;
      if (contentLower.includes(token)) score += 1;
    }

    return { article, score };
  });

  return scored
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((entry) => entry.article);
}
