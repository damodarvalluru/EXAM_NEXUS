import type { OrganisationStatus, UserStatus } from './enums';

export type StudentLoginIdentifier =
  | 'EMAIL'
  | 'STUDENT_ID'
  | 'ROLL_NUMBER'
  | 'REGISTRATION_NUMBER'
  | 'USERNAME'
  | 'CANDIDATE_CODE'
  | 'CUSTOM_IDENTIFIER';

export type StudentPasswordMode = 'AUTO_GENERATE' | 'MANUAL';

export interface StudentLoginConfig {
  primaryIdentifier: StudentLoginIdentifier;
  allowedIdentifiers: StudentLoginIdentifier[];
  passwordMode: StudentPasswordMode;
  requirePasswordChangeOnFirstLogin: boolean;
}

export const ORGANISATION_DEPARTMENTS = [
  { code: 'EVALUATION', name: 'Evaluation Department' },
  { code: 'QUESTION_PAPER_SETTING', name: 'Question Paper Setting Department' },
  { code: 'MANAGEMENT', name: 'Management Department' },
  { code: 'RESTRICTION', name: 'Restriction Department' },
  { code: 'RESULT_APPROVAL', name: 'Result Approval Department' },
  { code: 'RESULT_DISPLAY', name: 'Result Display Department' },
  { code: 'EXAM_MONITORING', name: 'Exam Monitoring Committee' },
  { code: 'CANDIDATE_ENROLLMENT', name: 'Candidate Enrollment Department' },
  { code: 'CERTIFICATE_APPROVAL', name: 'Certificate Approval Department' },
  { code: 'OTHER', name: 'Other Department' },
] as const;

export type OrganisationDepartmentCode = (typeof ORGANISATION_DEPARTMENTS)[number]['code'];

export interface GradeBand {
  label: string;
  minPercentage: number;
}

export type ResultAccessIdentifierType =
  | 'ROLL_NUMBER'
  | 'STUDENT_ID'
  | 'REGISTRATION_NUMBER'
  | 'CANDIDATE_CODE'
  | 'EMAIL'
  | 'USERNAME'
  | 'OTHER';

export const RESULT_IDENTIFIER_LABELS: Record<ResultAccessIdentifierType, string> = {
  ROLL_NUMBER: 'Roll Number',
  STUDENT_ID: 'Student ID',
  REGISTRATION_NUMBER: 'Registration Number',
  CANDIDATE_CODE: 'Candidate Code',
  EMAIL: 'Email Address',
  USERNAME: 'Username',
  OTHER: 'Unique Identifier',
};

export interface ResultDisplayConfig {
  showTotalMarks: boolean;
  showMarksObtained: boolean;
  showPercentage: boolean;
  showGrade: boolean;
  showRank: boolean;
  showSubjectWiseMarks: boolean;
  showPassFailStatus: boolean;
  showDetailedAnswers: boolean;
  showCorrectAnswers: boolean;
  showResultImmediately: boolean;
  resultIdentifierType: ResultAccessIdentifierType;
  resultIdentifierLabel: string | null;
  gradeBands: GradeBand[];
}

export const DEFAULT_STUDENT_LOGIN_CONFIG: StudentLoginConfig = {
  primaryIdentifier: 'EMAIL',
  allowedIdentifiers: ['EMAIL', 'STUDENT_ID', 'ROLL_NUMBER', 'REGISTRATION_NUMBER', 'USERNAME', 'CANDIDATE_CODE'],
  passwordMode: 'MANUAL',
  requirePasswordChangeOnFirstLogin: true,
};

export const DEFAULT_RESULT_DISPLAY_CONFIG: ResultDisplayConfig = {
  showTotalMarks: true,
  showMarksObtained: true,
  showPercentage: true,
  showGrade: true,
  showRank: true,
  showSubjectWiseMarks: true,
  showPassFailStatus: true,
  showDetailedAnswers: true,
  showCorrectAnswers: false,
  showResultImmediately: true,
  resultIdentifierType: 'ROLL_NUMBER',
  resultIdentifierLabel: null,
  gradeBands: [
    { label: 'A+', minPercentage: 90 },
    { label: 'A', minPercentage: 80 },
    { label: 'B', minPercentage: 70 },
    { label: 'C', minPercentage: 60 },
    { label: 'D', minPercentage: 50 },
    { label: 'F', minPercentage: 0 },
  ],
};

export interface OrganisationView {
  id: string;
  name: string;
  legalName: string | null;
  slug: string;
  registrationNumber: string | null;
  totalStudents: number | null;
  officialEmail: string;
  contactPhone: string | null;
  website: string | null;
  logoKey: string | null;
  primaryColour: string | null;
  address: unknown;
  status: OrganisationStatus;
  verificationSubmittedAt: string | null;
  approvedAt: string | null;
  suspendedAt: string | null;
  /** Authoritative end of a temporary restriction; never applied automatically. */
  suspendedUntil: string | null;
  disabledAt?: string | null;
  blacklistedAt?: string | null;
  statusReason?: string | null;
  createdAt: string;
}

export interface VerificationCriterion {
  key: string;
  passed: boolean;
  detail: string;
}

export interface VerificationView {
  id: string;
  stage: string;
  status: string;
  decision: string | null;
  decisionSource: string | null;
  reason: string | null;
  riskLevel: string | null;
  manualReviewRequired: boolean;
  criteria: VerificationCriterion[];
  documentKeys: string[];
  notes: string | null;
  reviewerId: string | null;
  reviewedAt: string | null;
  createdAt: string;
}

/**
 * Advisory queue derived only from recorded verification evidence. It never
 * changes organisation status and never triggers an automatic restriction.
 */
export interface OrganisationReviewAlertView {
  id: string;
  organisationId: string;
  organisationName: string;
  organisationSlug: string;
  organisationStatus: OrganisationStatus;
  verificationStatus: string;
  decision: string | null;
  reason: string | null;
  riskLevel: string | null;
  manualReviewRequired: boolean;
  criteria: VerificationCriterion[];
  createdAt: string;
  reviewedAt: string | null;
}

export interface OrganisationStatusHistoryView {
  id: string;
  decision: string;
  previousStatus: string | null;
  newStatus: string;
  reason: string | null;
  suspendedUntil: string | null;
  actorEmail: string | null;
  createdAt: string;
}

export interface OrganisationDetail extends OrganisationView {
  verifications: VerificationView[];
  statusHistory?: OrganisationStatusHistoryView[];
  counts: {
    users: number;
    members: number;
    candidates: number;
    examinations: number;
    integrations: number;
  };
}

export type ReviewDecision =
  | 'APPROVE'
  | 'REJECT'
  | 'REQUEST_INFO'
  | 'SUSPEND'
  | 'REACTIVATE'
  | 'RE_REGISTER'
  | 'BLACKLIST'
  | 'DISABLE';

export interface RegisterOrganisationResult {
  organisationId: string;
  slug: string;
  status: OrganisationStatus;
  emailVerificationToken?: string;
  note?: string;
}

export interface OrganisationDashboard {
  organisation: OrganisationView;
  counts: {
    users: number;
    activeUsers: number;
    candidates: number;
    verifiedCandidates: number;
    examinations: number;
    scheduledExaminations: number;
    liveExaminations: number;
    completedExaminations: number;
    integrations: number;
    connectedIntegrations: number;
    failedIntegrations: number;
    attempts: number;
    questionBanks?: number;
    questions?: number;
    publishedResults?: number;
    pendingEvaluations?: number;
    activeResultLinks?: number;
  };
  recentExaminations: Array<{
    id: string;
    title: string;
    status: string;
    startsAt: string | null;
  }>;
  roleDistribution: Array<{ role: string; count: number }>;
}

export interface MemberView {
  id: string;
  userId: string;
  email: string | null;
  username?: string | null;
  firstName: string | null;
  lastName: string | null;
  phone?: string | null;
  designation: string | null;
  departmentCode: OrganisationDepartmentCode | string | null;
  departmentName: string | null;
  status: UserStatus;
  roles: string[];
  isPrimary: boolean;
  joinedAt: string | null;
  createdAt: string;
}

export interface CandidateView {
  id: string;
  candidateCode: string;
  studentId?: string | null;
  rollNumber?: string | null;
  registrationNumber?: string | null;
  username?: string | null;
  customIdentifier?: string | null;
  firstName: string;
  lastName: string;
  email: string;
  phone: string | null;
  status: string;
  portalEnabled?: boolean;
  portalEmail?: string | null;
  mustChangePassword?: boolean;
  assignedExamIds?: string[];
  verifiedAt: string | null;
  createdAt: string;
}

export interface CandidateImportPreview {
  headers: string[];
  suggestedMapping: Record<string, string>;
  sampleRows: Array<Record<string, string>>;
  totalRows: number;
}

export interface CandidateImportRowError {
  row: number;
  identifier: string;
  reason: string;
}

export interface CandidateImportCredential {
  candidateId: string;
  candidateCode: string;
  email: string;
  username?: string | null;
  notificationStatus?: string;
}

export interface CandidateImportResult {
  totalRows: number;
  importedCount: number;
  updatedCount: number;
  skippedCount: number;
  failedCount: number;
  errors: CandidateImportRowError[];
  credentials: CandidateImportCredential[];
}

export interface RoleView {
  id: string;
  name: string;
  description: string | null;
  isSystem: boolean;
  permissions: string[];
  memberCount: number;
  createdAt: string;
}
