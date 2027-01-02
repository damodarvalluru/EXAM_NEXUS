import type { AttemptStatus, ExamStatus, ExamType, QuestionType } from './enums';
import type { ResultAccessIdentifierType, StudentLoginIdentifier } from './organisations';
import type { AuthenticatedResult } from './auth';

/** Views returned by the Phase 4 examination APIs. No correct answers are ever exposed to candidates. */
export interface QuestionOptionView {
  id: string;
  label: string;
  content: string;
  position: number;
}

export interface QuestionBankOptionView extends QuestionOptionView {
  isCorrect: boolean;
}

export interface QuestionView {
  id: string;
  type: QuestionType;
  prompt: string;
  marks: number;
  negativeMarks: number;
  difficulty: string;
  options: QuestionOptionView[];
  sectionId: string | null;
}

export interface QuestionBankItemView extends Omit<QuestionView, 'options'> {
  bankId?: string | null;
  explanation?: string | null;
  tags?: string[];
  options: QuestionBankOptionView[];
}

export interface QuestionBankView {
  id: string;
  name: string;
  description: string | null;
  category: string | null;
  questionCount: number;
  createdAt: string;
}

export interface ExamSectionView {
  id: string;
  name: string;
  description: string | null;
  position: number;
  marks: number;
  questionIds: string[];
}

export type ResultLinkStatus = 'ACTIVE' | 'CLOSED' | 'EXPIRED';

export interface ResultLinkView {
  id: string;
  tenantId: string;
  examinationId: string;
  examinationTitle?: string;
  token: string;
  accessPath: string;
  identifierType: ResultAccessIdentifierType;
  identifierLabel: string;
  status: ResultLinkStatus;
  activatedAt: string;
  expiresAt: string;
  closedAt: string | null;
  accessCount: number;
  lastAccessedAt: string | null;
  remainingDays: number;
  createdAt: string;
}

export interface PublicResultLinkInfo {
  examinationId: string;
  examinationTitle: string;
  organisationId: string;
  organisationName: string;
  organisationSlug: string;
  identifierType: ResultAccessIdentifierType;
  identifierLabel: string;
  activatedAt: string;
  expiresAt: string;
  remainingDays: number;
}

export type ExaminationAccessLinkStatus = 'ACTIVE' | 'CLOSED' | 'EXPIRED';

export interface ExaminationAccessLinkView {
  id: string;
  tenantId: string;
  examinationId: string;
  examinationTitle?: string;
  token: string;
  accessPath: string;
  identifierType: StudentLoginIdentifier;
  identifierLabel: string;
  status: ExaminationAccessLinkStatus;
  activatedAt: string;
  expiresAt: string;
  closedAt: string | null;
  accessCount: number;
  lastAccessedAt: string | null;
  remainingDays: number;
  createdAt: string;
}

/**
 * Safe public metadata for the exam-access portal. Deliberately excludes the
 * examination instructions and questions; those are only returned after the
 * organisation, student identifier, password, enrolment and eligibility have
 * all been verified.
 */
export interface PublicExaminationLinkInfo {
  organisationId: string;
  organisationName: string;
  organisationSlug: string;
  identifierType: StudentLoginIdentifier;
  identifierLabel: string;
  activatedAt: string;
  expiresAt: string;
  remainingDays: number;
  passwordRequired: true;
}

export interface PublicOrganisationOption {
  id: string;
  name: string;
  slug: string;
}

export interface PublicCandidateIdentity {
  candidateCode: string;
  name: string;
  matchedIdentifierLabel: string;
  matchedIdentifierValue: string;
}

export interface PublicExamAccessReadiness {
  examinationId: string;
  examinationTitle: string;
  instructions: string | null;
  durationMinutes: number;
  startsAt: string | null;
  endsAt: string | null;
  totalMarks: number;
  maxAttempts: number;
  passingMarks: number | null;
  passwordChangeRequired: boolean;
}

export type PublicExaminationVerificationResponse =
  | {
      status: 'READY';
      session: AuthenticatedResult;
      exam: PublicExamAccessReadiness;
      candidate: PublicCandidateIdentity;
    }
  | {
      status: 'ENROLMENT_REQUIRED';
      reason: 'STUDENT_NOT_FOUND' | 'NOT_ENROLLED';
      candidate?: PublicCandidateIdentity | null;
    };

export interface PublicExamAccessVerifyInput {
  organisationId: string;
  identifier: string;
  password: string;
}

export interface StudentEnrolmentRequestInput {
  organisationId: string;
  identifier: string;
  candidate: {
    firstName: string;
    lastName: string;
    email?: string;
    candidateCode?: string;
    studentId?: string;
    rollNumber?: string;
    registrationNumber?: string;
    username?: string;
    customIdentifier?: string;
    phone?: string;
  };
}

export interface StudentIssueNotificationInput {
  organisationId: string;
  name: string;
  rollNumber: string;
  query: string;
}

export interface StudentPortalRequestView {
  id: string;
  requestType: 'ENROLMENT' | 'ISSUE' | 'REEVALUATION';
  severity: 'MODERATE' | 'HIGH';
  examinationId: string | null;
  examinationTitle: string;
  candidateId: string | null;
  candidateName: string;
  rollNumber: string | null;
  studentDetails: Record<string, string> | null;
  query: string | null;
  status: 'OPEN' | 'HANDLED';
  handledAt: string | null;
  createdAt: string;
}

export interface PublicInstantEnrolmentInput {
  organisationId: string;
  /** The student-entered login identifier value, retained so the candidate row is created correctly. */
  identifier: string;
  /** The password the student entered; it becomes their portal password when a portal account is created. */
  password: string;
  adminEmail: string;
  adminPassword: string;
  candidate: {
    firstName: string;
    lastName: string;
    email?: string;
    candidateCode?: string;
    studentId?: string;
    rollNumber?: string;
    registrationNumber?: string;
    username?: string;
    customIdentifier?: string;
    phone?: string;
  };
}

export interface PublicInstantEnrolmentResult {
  status: 'ENROLLED';
  candidateId: string;
  candidateCode: string;
  portalCredentialCreated: boolean;
}

export interface PublicBulkEnrolmentInput {
  organisationId: string;
  adminEmail: string;
  adminPassword: string;
  fileName: string;
  contentBase64: string;
  mapping?: Record<string, string>;
  duplicateStrategy?: 'SKIP' | 'FAIL' | 'UPDATE';
  sendEmail?: boolean;
  /** Optional shared portal password applied to every imported row. */
  manualPassword?: string;
}


export interface PublicCandidateResultResponse {
  link: PublicResultLinkInfo;
  candidate: {
    candidateCode: string;
    name: string;
    rollNumber?: string | null;
    studentId?: string | null;
    registrationNumber?: string | null;
    matchedIdentifierLabel: string;
    matchedIdentifierValue: string;
  };
  result: CandidateResultView;
}

export interface ExamSecurityPolicyView {
  profile: string;
  requireFullscreen: boolean;
  tabSwitchEvents: boolean;
  screenCapturePolicy: string;
  cameraPolicy: string;
  permittedUrls: string[];
  reconnectionLimit: number;
}

export interface ExamView {
  id: string;
  title: string;
  description: string | null;
  category: string | null;
  type: ExamType;
  status: ExamStatus;
  instructions: string | null;
  durationMinutes: number;
  startsAt: string | null;
  endsAt: string | null;
  timezone: string;
  maxAttempts: number;
  passingMarks: number | null;
  totalMarks: number;
  negativeMarking: number;
  randomiseQuestions: boolean;
  randomiseOptions: boolean;
  version: number;
  publishedAt: string | null;
  studentLoginConfig: ExaminationStudentLoginConfig | null;
  questionCount: number;
  sections: ExamSectionView[];
  securityPolicy?: ExamSecurityPolicyView | null;
  activeResultLink?: ResultLinkView | null;
  activeExaminationLink?: ExaminationAccessLinkView | null;
  createdAt: string;
}

export type ExaminationPasswordMode =
  | 'EXISTING'
  | 'PREFIX_IDENTIFIER'
  | 'CUSTOM_PATTERN'
  | 'CUSTOM_RULE';

export interface ExaminationPasswordRule {
  minLength: number;
  requireUppercase: boolean;
  requireLowercase: boolean;
  requireNumber: boolean;
  requireSymbol: boolean;
}

export interface ExaminationStudentLoginConfig {
  identifierType: StudentLoginIdentifier;
  identifierLabel: string | null;
  passwordMode: ExaminationPasswordMode;
  passwordPrefix: string;
  passwordSuffix: string;
  passwordPattern: string;
  passwordRule: ExaminationPasswordRule;
  requirePasswordChangeOnFirstLogin: boolean;
}

export interface EligibilityView {
  id: string;
  candidateId: string;
  candidateCode: string;
  candidateName: string;
  eligible: boolean;
  windowStartAt: string | null;
  windowEndAt: string | null;
}

export interface AttemptSummaryView {
  id: string;
  candidateId: string;
  candidateName: string;
  examinationId: string;
  examinationTitle: string;
  attemptNumber: number;
  status: AttemptStatus;
  startedAt: string | null;
  serverEndAt: string | null;
  submittedAt: string | null;
  score: number | null;
  riskScore: number;
}

export interface CandidateExamView {
  id: string;
  title: string;
  description: string | null;
  instructions: string | null;
  type: ExamType;
  durationMinutes: number;
  startsAt: string | null;
  endsAt: string | null;
  totalMarks: number;
  maxAttempts: number;
  attemptsUsed: number;
  available: boolean;
  reason?: string;
  inProgressAttemptId?: string | null;
  latestAttemptId?: string | null;
  latestAttemptStatus?: AttemptStatus | null;
}

export interface AttemptView {
  id: string;
  examinationId: string;
  title: string;
  instructions: string | null;
  status: AttemptStatus;
  attemptNumber: number;
  startedAt: string | null;
  serverEndAt: string | null;
  submittedAt: string | null;
  suspendedUntil?: string | null;
  remainingSeconds: number;
  totalMarks: number;
  questions: QuestionView[];
  answers: Record<string, unknown>;
}

export interface SubmitReceipt {
  attemptId: string;
  submissionId: string;
  receiptHash: string;
  submittedAt: string;
  status: AttemptStatus;
  score: number | null;
  totalMarks: number | null;
  resultHidden?: boolean;
  /** True when the same idempotency key was already submitted. */
  duplicate: boolean;
}

export interface CandidateCredentialsResult {
  candidateId: string;
  email: string;
  username?: string | null;
  enabled: boolean;
  mustChangePassword?: boolean;
  emailNotificationStatus?: string;
}

export interface SubjectResultBreakdown {
  subject: string;
  marksObtained: number;
  totalMarks: number;
  percentage: number;
  questionCount: number;
}

export interface DetailedAnswerResult {
  questionId: string;
  prompt: string;
  type: QuestionType;
  subject?: string | null;
  submittedAnswer: unknown;
  isCorrect: boolean | null;
  marksAwarded: number | null;
  maxMarks: number;
  correctAnswer?: unknown;
  explanation?: string | null;
}

export interface CandidateResultView {
  attemptId: string;
  examinationId: string;
  examinationTitle: string;
  score: number | null;
  totalMarks: number | null;
  passingMarks: number | null;
  percentage?: number | null;
  grade?: string | null;
  rank?: number | null;
  passed?: boolean | null;
  subjectBreakdown?: SubjectResultBreakdown[] | null;
  detailedAnswers?: DetailedAnswerResult[] | null;
  visibleFields?: {
    showTotalMarks: boolean;
    showMarksObtained: boolean;
    showPercentage: boolean;
    showGrade: boolean;
    showRank: boolean;
    showSubjectWiseMarks: boolean;
    showPassFailStatus: boolean;
    showDetailedAnswers: boolean;
    showCorrectAnswers: boolean;
  };
  status: string;
  publishedAt: string | null;
}

export interface QuestionImportPreviewItem {
  row: number;
  type: QuestionType;
  prompt: string;
  marks: number;
  negativeMarks: number;
  difficulty: string;
  explanation?: string;
  tags?: string[];
  options: Array<{ label: string; content: string; isCorrect: boolean; position: number }>;
  valid: boolean;
  errors: string[];
}

export interface QuestionImportPreview {
  detectedFormat: string;
  totalParsed: number;
  validCount: number;
  invalidCount: number;
  questions: QuestionImportPreviewItem[];
  errors: Array<{ row: number; message: string }>;
}

export interface QuestionImportResult {
  bankId: string;
  totalParsed: number;
  importedCount: number;
  failedCount: number;
  errors: Array<{ row: number; message: string }>;
  questions: QuestionBankItemView[];
}

/** Attempt-scoped realtime channel contract used by the candidate workspace. */
export const REALTIME_EVENTS = {
  ATTEMPT_SUBSCRIBE: 'attempt:subscribe',
  ATTEMPT_SUBSCRIBED: 'attempt:subscribed',
  ATTEMPT_CLOCK: 'attempt:clock',
  ATTEMPT_STATE: 'attempt:state',
  ATTEMPT_ERROR: 'attempt:error',
} as const;

export interface AttemptSubscribePayload {
  attemptId: string;
}

export interface AttemptSubscribedEvent {
  attemptId: string;
  serverTime: string;
}

export interface AttemptClockEvent {
  attemptId: string;
  serverTime: string;
  serverEndAt: string | null;
  remainingSeconds: number;
  reason?: 'START' | 'ANSWER_SAVED' | 'SUBMITTED' | 'EXPIRED';
}

export interface AttemptStateEvent {
  attemptId: string;
  status: AttemptStatus;
  score: number | null;
  submittedAt: string | null;
}

export const EXAM_ATTENDANCE_STATUSES = [
  'EXAM_FINISHED',
  'NOT_DONE',
  'PENDING',
  'ABSENT',
] as const;

export type ExamAttendanceStatus = (typeof EXAM_ATTENDANCE_STATUSES)[number];

export const EXAM_ATTENDANCE_STATUS_LABELS: Record<ExamAttendanceStatus, string> = {
  EXAM_FINISHED: 'Exam Finished',
  NOT_DONE: 'Not Done',
  PENDING: 'Pending',
  ABSENT: 'Absent',
};

export interface ExamAttendanceRecordView {
  id: string;
  studentName: string;
  rollNumber: string;
  email: string | null;
  status: ExamAttendanceStatus;
  candidateId: string | null;
  enrolled: boolean;
  markedByCandidateAt: string | null;
  updatedAt: string;
}

export interface ExamAttendanceSheetView {
  examinationId: string;
  examinationTitle: string;
  examinationStatus: ExamStatus;
  hasSheet: boolean;
  fileName: string | null;
  totalRows: number;
  uploadedAt: string | null;
  counts: {
    examFinished: number;
    notDone: number;
    pending: number;
    absent: number;
    matchedCandidates: number;
    markedByStudents: number;
  };
  records: ExamAttendanceRecordView[];
}

export interface ExamAttendanceUploadResult {
  sheet: ExamAttendanceSheetView;
  importedCount: number;
  updatedCount: number;
  matchedCount: number;
  rejectedCount: number;
  rejectedRows: Array<{ row: number; identifier: string; reason: string }>;
}

export interface CandidateAttendanceView {
  attendanceRequired: boolean;
  hasSheet: boolean;
  examinationId: string;
  examinationTitle: string;
  studentName: string;
  rollNumber: string;
  eligibleToMark: boolean;
  halfDurationMinutes: number;
  durationMinutes: number;
  serverTime: string;
  unlockAt: string | null;
  secondsUntilUnlock: number;
  alreadyMarked: boolean;
  markedStatus: ExamAttendanceStatus | null;
  markedAt: string | null;
}

export interface EnrollFromAttendanceResult {
  examinationId: string;
  enrolledCount: number;
  alreadyEnrolledCount: number;
  skippedCount: number;
  rejectedRows: Array<{ rollNumber: string; studentName: string; reason: string }>;
}
