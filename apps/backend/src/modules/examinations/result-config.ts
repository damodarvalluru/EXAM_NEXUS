import {
  DEFAULT_RESULT_DISPLAY_CONFIG,
  DEFAULT_STUDENT_LOGIN_CONFIG,
  RESULT_IDENTIFIER_LABELS,
  type CandidateResultView,
  type DetailedAnswerResult,
  type GradeBand,
  type ResultAccessIdentifierType,
  type ResultDisplayConfig,
  type StudentLoginConfig,
  type StudentLoginIdentifier,
  type SubjectResultBreakdown,
  type SubmitReceipt,
} from '@examnexus/shared';
import type { ExaminationSnapshot, SnapshotQuestion } from './grading';

export const RESULT_LINK_EXPIRY_DAYS = 27;
export const RESULT_LINK_EXPIRY_MS = RESULT_LINK_EXPIRY_DAYS * 24 * 60 * 60 * 1000;

/**
 * Examination-access links must stay valid long enough for the scheduled window
 * plus a grace period for late admissions. The 90-day floor keeps an immediate
 * exam link usable even when no end date was configured.
 */
export const EXAMINATION_LINK_EXPIRY_DAYS = 90;
export const EXAMINATION_LINK_EXPIRY_MS = EXAMINATION_LINK_EXPIRY_DAYS * 24 * 60 * 60 * 1000;
export const EXAMINATION_LINK_GRACE_MS = 7 * 24 * 60 * 60 * 1000;

export function computeExaminationLinkExpiry(activatedAt: Date, examEndsAt?: Date | null): Date {
  const base = new Date(activatedAt.getTime() + EXAMINATION_LINK_EXPIRY_MS);
  if (!examEndsAt) return base;
  const closing = new Date(examEndsAt.getTime() + EXAMINATION_LINK_GRACE_MS);
  return closing.getTime() > base.getTime() ? closing : base;
}

const VALID_RESULT_IDENTIFIERS = new Set<ResultAccessIdentifierType>([
  'ROLL_NUMBER',
  'STUDENT_ID',
  'REGISTRATION_NUMBER',
  'CANDIDATE_CODE',
  'EMAIL',
  'USERNAME',
  'OTHER',
]);

const VALID_IDENTIFIERS = new Set<StudentLoginIdentifier>([
  'EMAIL',
  'STUDENT_ID',
  'ROLL_NUMBER',
  'REGISTRATION_NUMBER',
  'USERNAME',
  'CANDIDATE_CODE',
  'CUSTOM_IDENTIFIER',
]);

export function normalizeStudentLoginConfig(raw: unknown): StudentLoginConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...DEFAULT_STUDENT_LOGIN_CONFIG, allowedIdentifiers: [...DEFAULT_STUDENT_LOGIN_CONFIG.allowedIdentifiers] };
  }
  const obj = raw as Record<string, unknown>;
  const rawAllowed = Array.isArray(obj.allowedIdentifiers)
    ? obj.allowedIdentifiers.filter((item): item is StudentLoginIdentifier =>
        typeof item === 'string' && VALID_IDENTIFIERS.has(item as StudentLoginIdentifier),
      )
    : [];
  const allowedIdentifiers: StudentLoginIdentifier[] = rawAllowed.length
    ? [...new Set(rawAllowed)]
    : [...DEFAULT_STUDENT_LOGIN_CONFIG.allowedIdentifiers];
  const primaryIdentifier: StudentLoginIdentifier =
    typeof obj.primaryIdentifier === 'string' && VALID_IDENTIFIERS.has(obj.primaryIdentifier as StudentLoginIdentifier)
      ? (obj.primaryIdentifier as StudentLoginIdentifier)
      : allowedIdentifiers[0]!;
  if (!allowedIdentifiers.includes(primaryIdentifier)) {
    allowedIdentifiers.unshift(primaryIdentifier);
  }
  const passwordMode = 'MANUAL';
  const requirePasswordChangeOnFirstLogin =
    typeof obj.requirePasswordChangeOnFirstLogin === 'boolean'
      ? obj.requirePasswordChangeOnFirstLogin
      : DEFAULT_STUDENT_LOGIN_CONFIG.requirePasswordChangeOnFirstLogin;
  return {
    primaryIdentifier,
    allowedIdentifiers,
    passwordMode,
    requirePasswordChangeOnFirstLogin,
  };
}

function normalizeGradeBands(raw: unknown): GradeBand[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    return DEFAULT_RESULT_DISPLAY_CONFIG.gradeBands.map((band) => ({ ...band }));
  }
  const parsed = raw
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((item) => ({
      label: typeof item.label === 'string' && item.label.trim() ? item.label.trim().slice(0, 40) : 'N/A',
      minPercentage: typeof item.minPercentage === 'number' && Number.isFinite(item.minPercentage)
        ? Math.max(0, Math.min(100, item.minPercentage))
        : 0,
    }))
    .sort((a, b) => b.minPercentage - a.minPercentage);
  return parsed.length ? parsed : DEFAULT_RESULT_DISPLAY_CONFIG.gradeBands.map((band) => ({ ...band }));
}

export function normalizeResultDisplayConfig(orgRaw: unknown, examRaw?: unknown): ResultDisplayConfig {
  const mergeSource = (base: ResultDisplayConfig, raw: unknown): ResultDisplayConfig => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return base;
    const obj = raw as Record<string, unknown>;
    const pickBool = (key: keyof Omit<ResultDisplayConfig, 'gradeBands'>, fallback: boolean): boolean =>
      typeof obj[key] === 'boolean' ? (obj[key] as boolean) : fallback;
    const resultIdentifierType: ResultAccessIdentifierType =
      typeof obj.resultIdentifierType === 'string' && VALID_RESULT_IDENTIFIERS.has(obj.resultIdentifierType as ResultAccessIdentifierType)
        ? (obj.resultIdentifierType as ResultAccessIdentifierType)
        : base.resultIdentifierType;
    const resultIdentifierLabel =
      typeof obj.resultIdentifierLabel === 'string' && obj.resultIdentifierLabel.trim()
        ? obj.resultIdentifierLabel.trim().slice(0, 120)
        : obj.resultIdentifierLabel === null
          ? null
          : base.resultIdentifierLabel;
    return {
      showTotalMarks: pickBool('showTotalMarks', base.showTotalMarks),
      showMarksObtained: pickBool('showMarksObtained', base.showMarksObtained),
      showPercentage: pickBool('showPercentage', base.showPercentage),
      showGrade: pickBool('showGrade', base.showGrade),
      showRank: pickBool('showRank', base.showRank),
      showSubjectWiseMarks: pickBool('showSubjectWiseMarks', base.showSubjectWiseMarks),
      showPassFailStatus: pickBool('showPassFailStatus', base.showPassFailStatus),
      showDetailedAnswers: pickBool('showDetailedAnswers', base.showDetailedAnswers),
      showCorrectAnswers: pickBool('showCorrectAnswers', base.showCorrectAnswers),
      showResultImmediately: pickBool('showResultImmediately', base.showResultImmediately),
      resultIdentifierType,
      resultIdentifierLabel,
      gradeBands: obj.gradeBands !== undefined ? normalizeGradeBands(obj.gradeBands) : base.gradeBands,
    };
  };
  const orgConfig = mergeSource(
    {
      ...DEFAULT_RESULT_DISPLAY_CONFIG,
      gradeBands: DEFAULT_RESULT_DISPLAY_CONFIG.gradeBands.map((band) => ({ ...band })),
    },
    orgRaw,
  );
  return examRaw ? mergeSource(orgConfig, examRaw) : orgConfig;
}

export function hasExplicitResultDisplaySetting(raw: unknown): boolean {
  return Boolean(
    raw &&
      typeof raw === 'object' &&
      !Array.isArray(raw) &&
      typeof (raw as Record<string, unknown>).showResultImmediately === 'boolean',
  );
}

export function resolveResultIdentifierLabel(
  identifierType: ResultAccessIdentifierType | string,
  customLabel?: string | null,
): string {
  if (identifierType === 'OTHER' && customLabel?.trim()) {
    return customLabel.trim();
  }
  if (customLabel?.trim() && identifierType !== 'EMAIL' && identifierType !== 'USERNAME') {
    return customLabel.trim();
  }
  return VALID_RESULT_IDENTIFIERS.has(identifierType as ResultAccessIdentifierType)
    ? RESULT_IDENTIFIER_LABELS[identifierType as ResultAccessIdentifierType]
    : RESULT_IDENTIFIER_LABELS.ROLL_NUMBER;
}

/** Student-login identifiers are a subset of the result identifiers. */
export function resolveStudentIdentifierLabel(
  identifierType: StudentLoginIdentifier | string,
  customLabel?: string | null,
): string {
  if (identifierType === 'CUSTOM_IDENTIFIER' && customLabel?.trim()) return customLabel.trim();
  if (identifierType === 'CUSTOM_IDENTIFIER') return 'Custom Identifier';
  return resolveResultIdentifierLabel(identifierType as ResultAccessIdentifierType, customLabel);
}

const VALID_LOGIN_IDENTIFIERS = new Set<StudentLoginIdentifier>([
  'EMAIL',
  'STUDENT_ID',
  'ROLL_NUMBER',
  'REGISTRATION_NUMBER',
  'USERNAME',
  'CANDIDATE_CODE',
  'CUSTOM_IDENTIFIER',
]);

export function isStudentLoginIdentifier(value: unknown): value is StudentLoginIdentifier {
  return typeof value === 'string' && VALID_LOGIN_IDENTIFIERS.has(value as StudentLoginIdentifier);
}


export interface CandidateIdentifierFields {
  candidateCode: string;
  studentId: string | null;
  rollNumber: string | null;
  registrationNumber: string | null;
  username: string | null;
  email: string;
  customIdentifier?: string | null;
}

export function extractCandidateIdentifierValue(
  candidate: CandidateIdentifierFields,
  identifierType: ResultAccessIdentifierType | string,
): string | null {
  switch (identifierType) {
    case 'ROLL_NUMBER':
      return candidate.rollNumber ?? null;
    case 'STUDENT_ID':
      return candidate.studentId ?? null;
    case 'REGISTRATION_NUMBER':
      return candidate.registrationNumber ?? null;
    case 'CANDIDATE_CODE':
      return candidate.candidateCode ?? null;
    case 'EMAIL':
      return candidate.email ?? null;
    case 'USERNAME':
      return candidate.username ?? null;
    case 'CUSTOM_IDENTIFIER':
      return candidate.customIdentifier ?? null;
    case 'OTHER':
      return candidate.customIdentifier ?? candidate.candidateCode ?? null;
    default:
      return candidate.rollNumber ?? null;
  }
}

export function matchesCandidateResultIdentifier(
  candidate: CandidateIdentifierFields,
  identifierType: ResultAccessIdentifierType | string,
  rawInput: string,
): boolean {
  const needle = rawInput.trim().toLowerCase();
  if (!needle) return false;
  const target = extractCandidateIdentifierValue(candidate, identifierType);
  return Boolean(target && target.trim().toLowerCase() === needle);
}

export function computeGrade(percentage: number, gradeBands: GradeBand[]): string {
  const sorted = [...gradeBands].sort((a, b) => b.minPercentage - a.minPercentage);
  const rounded = Math.round(percentage * 100) / 100;
  for (const band of sorted) {
    if (rounded >= band.minPercentage) return band.label;
  }
  return sorted[sorted.length - 1]?.label ?? 'F';
}

export function resolveQuestionSubject(
  question: SnapshotQuestion & { subject?: string | null; sectionName?: string | null },
  sectionNamesByQuestionId: Map<string, string>,
): string {
  if (typeof question.subject === 'string' && question.subject.trim()) return question.subject.trim();
  if (typeof question.sectionName === 'string' && question.sectionName.trim()) return question.sectionName.trim();
  const mapped = sectionNamesByQuestionId.get(question.id);
  if (mapped) return mapped;
  return 'General';
}

export function computeSubjectBreakdown(
  snapshot: ExaminationSnapshot,
  awardedByQuestionId: Map<string, number>,
): SubjectResultBreakdown[] {
  const sectionNamesByQuestionId = new Map<string, string>();
  for (const section of snapshot.sections) {
    for (const qId of section.questionIds) {
      if (!sectionNamesByQuestionId.has(qId)) {
        sectionNamesByQuestionId.set(qId, section.name);
      }
    }
  }

  const buckets = new Map<string, { marksObtained: number; totalMarks: number; questionCount: number }>();
  for (const question of snapshot.questions) {
    const subject = resolveQuestionSubject(question, sectionNamesByQuestionId);
    const current = buckets.get(subject) ?? { marksObtained: 0, totalMarks: 0, questionCount: 0 };
    current.marksObtained += awardedByQuestionId.get(question.id) ?? 0;
    current.totalMarks += question.marks;
    current.questionCount += 1;
    buckets.set(subject, current);
  }

  return [...buckets.entries()].map(([subject, stats]) => {
    const marksObtained = Math.round(stats.marksObtained * 100) / 100;
    const totalMarks = Math.round(stats.totalMarks * 100) / 100;
    const percentage = totalMarks > 0 ? Math.round((marksObtained / totalMarks) * 10_000) / 100 : 0;
    return {
      subject,
      marksObtained,
      totalMarks,
      percentage,
      questionCount: stats.questionCount,
    };
  });
}

export function filterSubmitReceipt(receipt: SubmitReceipt, config: ResultDisplayConfig): SubmitReceipt {
  if (!config.showResultImmediately) {
    return {
      ...receipt,
      score: null,
      totalMarks: config.showTotalMarks ? receipt.totalMarks : null,
      resultHidden: true,
    };
  }
  return {
    ...receipt,
    score: config.showMarksObtained ? receipt.score : null,
    totalMarks: config.showTotalMarks ? receipt.totalMarks : null,
    resultHidden: !config.showMarksObtained && !config.showTotalMarks,
  };
}

export function filterCandidateResultView(params: {
  attemptId: string;
  examinationId: string;
  examinationTitle: string;
  score: number;
  maxScore: number;
  passingMarks: number | null;
  percentage: number;
  grade: string | null;
  rank: number | null;
  passed: boolean;
  subjectBreakdown: SubjectResultBreakdown[] | null;
  detailedAnswers: DetailedAnswerResult[] | null;
  status: string;
  publishedAt: string | null;
  config: ResultDisplayConfig;
}): CandidateResultView {
  const { config } = params;
  const detailedAnswers = config.showDetailedAnswers
    ? (params.detailedAnswers ?? []).map((item) => ({
        ...item,
        ...(config.showCorrectAnswers ? {} : { correctAnswer: undefined }),
      }))
    : null;

  return {
    attemptId: params.attemptId,
    examinationId: params.examinationId,
    examinationTitle: params.examinationTitle,
    score: config.showMarksObtained ? params.score : null,
    totalMarks: config.showTotalMarks ? params.maxScore : null,
    passingMarks: config.showPassFailStatus ? params.passingMarks : null,
    percentage: config.showPercentage ? params.percentage : null,
    grade: config.showGrade ? params.grade : null,
    rank: config.showRank ? params.rank : null,
    passed: config.showPassFailStatus ? params.passed : null,
    subjectBreakdown: config.showSubjectWiseMarks ? params.subjectBreakdown : null,
    detailedAnswers,
    visibleFields: {
      showTotalMarks: config.showTotalMarks,
      showMarksObtained: config.showMarksObtained,
      showPercentage: config.showPercentage,
      showGrade: config.showGrade,
      showRank: config.showRank,
      showSubjectWiseMarks: config.showSubjectWiseMarks,
      showPassFailStatus: config.showPassFailStatus,
      showDetailedAnswers: config.showDetailedAnswers,
      showCorrectAnswers: config.showCorrectAnswers,
    },
    status: params.status,
    publishedAt: params.publishedAt,
  };
}
