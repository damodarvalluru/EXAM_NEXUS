import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  Prisma,
  type AttemptStatus,
  type ExaminationAttempt,
  type Result,
  type Submission,
} from '@prisma/client';
import {
  ERROR_CODES,
  type AttemptClockEvent,
  type AttemptStateEvent,
  type AttemptSummaryView,
  type AttemptView,
  type CandidateExamView,
  type CandidateResultView,
  type DetailedAnswerResult,
  type Principal,
  type QuestionView,
  type SubjectResultBreakdown,
  type SubmitReceipt,
} from '@examnexus/shared';
import { PrismaService } from '../../database/prisma.service';
import { AuditService } from '../../common/services/audit.service';
import { RealtimeGateway } from '../realtime/realtime.gateway';
import {
  gradeAnswer,
  isAutomaticallyGradable,
  seededShuffle,
  snapshotHash,
  type ExaminationSnapshot,
  type GradeableQuestion,
} from './grading';
import {
  computeGrade,
  computeSubjectBreakdown,
  filterCandidateResultView,
  filterSubmitReceipt,
  normalizeResultDisplayConfig,
  resolveQuestionSubject,
} from './result-config';
import { ExaminationsService } from './examinations.service';
import type { SaveAnswerDto, SubmitAttemptDto } from './dto/examination.dto';
import type { RequestWithContext } from '../../common/middleware/request-context.middleware';

@Injectable()
export class AttemptsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly examinations: ExaminationsService,
    private readonly realtime: RealtimeGateway,
  ) {}

  private async candidateIdFor(tenantId: string, principal: Principal | null): Promise<string> {
    if (!principal) throw new ForbiddenException({ code: ERROR_CODES.FORBIDDEN, message: 'Authentication is required' });
    return this.prisma.withTenant(tenantId, async (tx) => {
      const candidate = await tx.candidate.findFirst({ where: { tenantId, userId: principal.userId } });
      if (!candidate) {
        throw new ForbiddenException({
          code: ERROR_CODES.FORBIDDEN,
          message: 'No candidate profile is linked to this account',
        });
      }
      return candidate.id;
    });
  }

  async availableExams(tenantId: string, principal: Principal | null): Promise<CandidateExamView[]> {
    const candidateId = await this.candidateIdFor(tenantId, principal);
    return this.prisma.withTenant(tenantId, async (tx) => {
      const assignments = await tx.candidateExamination.findMany({
        where: { candidateId, eligible: true },
        include: { examination: true },
        orderBy: { createdAt: 'desc' },
      });
      const now = Date.now();
      const views: CandidateExamView[] = [];
      for (const assignment of assignments) {
        const exam = assignment.examination;
        const examAttempts = await tx.examinationAttempt.findMany({
          where: { candidateId, examinationId: exam.id },
          orderBy: { attemptNumber: 'desc' },
          select: { id: true, status: true, serverEndAt: true },
        });
        const attemptsUsed = examAttempts.length;
        const inProgress = examAttempts.find((item) => item.status === 'IN_PROGRESS') ?? null;
        const latest = examAttempts[0] ?? null;
        const effectiveStart = assignment.windowStartAt ?? exam.startsAt;
        const effectiveEnd = assignment.windowEndAt ?? exam.endsAt;
        const windowOpen = !effectiveStart || effectiveStart.getTime() <= now;
        const windowClosed = effectiveEnd ? effectiveEnd.getTime() < now : false;
        const live = exam.status === 'LIVE' || exam.status === 'SCHEDULED';
        let reason: string | undefined;
        if (!live) reason = 'This examination is not open';
        else if (!windowOpen) reason = 'Your examination window has not started';
        else if (windowClosed && !inProgress) reason = 'Your examination window has closed';
        else if (attemptsUsed >= exam.maxAttempts && !inProgress) reason = 'Maximum attempts reached';
        views.push({
          id: exam.id,
          title: exam.title,
          description: exam.description,
          instructions: exam.instructions,
          type: exam.type,
          durationMinutes: exam.durationMinutes,
          startsAt: exam.startsAt?.toISOString() ?? null,
          endsAt: exam.endsAt?.toISOString() ?? null,
          totalMarks: exam.totalMarks,
          maxAttempts: exam.maxAttempts,
          attemptsUsed,
          available: !reason,
          inProgressAttemptId: inProgress?.id ?? null,
          latestAttemptId: latest?.id ?? null,
          latestAttemptStatus: latest?.status ?? null,
          ...(reason ? { reason } : {}),
        });
      }
      return views;
    });
  }

  async start(
    tenantId: string,
    examId: string,
    principal: Principal | null,
    request: RequestWithContext,
  ): Promise<AttemptView> {
    const candidateId = await this.candidateIdFor(tenantId, principal);
    const outcome = await this.prisma.withTenant(tenantId, async (tx) => {
      const assignment = await tx.candidateExamination.findFirst({ where: { candidateId, examinationId: examId, eligible: true } });
      if (!assignment) {
        throw new ForbiddenException({ code: ERROR_CODES.FORBIDDEN, message: 'You are not eligible for this examination' });
      }
      const exam = await tx.examination.findUnique({ where: { id: examId } });
      if (!exam || exam.tenantId !== tenantId) {
        throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Examination not found' });
      }
      const now = Date.now();
      if (exam.status !== 'LIVE' && exam.status !== 'SCHEDULED') {
        throw new ConflictException({ code: ERROR_CODES.CONFLICT, message: 'This examination is not open' });
      }

      const open = await tx.examinationAttempt.findFirst({
        where: { candidateId, examinationId: examId, status: 'IN_PROGRESS' },
      });
      if (open) {
        const settled = await this.settleExpired(tx, tenantId, open, candidateId);
        if (!settled) {
          return { attemptId: open.id, resumed: true };
        }
      }

      const effectiveStart = assignment.windowStartAt ?? exam.startsAt;
      const effectiveEnd = assignment.windowEndAt ?? exam.endsAt;
      if (effectiveStart && effectiveStart.getTime() > now) {
        throw new ConflictException({ code: ERROR_CODES.CONFLICT, message: 'Your examination window has not started' });
      }
      if (effectiveEnd && effectiveEnd.getTime() < now) {
        throw new ConflictException({ code: ERROR_CODES.CONFLICT, message: 'Your examination window has closed' });
      }
      const used = await tx.examinationAttempt.count({ where: { candidateId, examinationId: examId } });
      if (used >= exam.maxAttempts) {
        throw new ConflictException({ code: ERROR_CODES.CONFLICT, message: 'Maximum attempts reached' });
      }

      const version = await this.examinations.loadVersion(tx, tenantId, examId);
      const snapshot = await this.examinations.loadSnapshot(tx, tenantId, examId, version.id);
      const questionIds = snapshot.sections.flatMap((section) => section.questionIds);
      if (!questionIds.length) {
        throw new BadRequestException({ code: ERROR_CODES.VALIDATION_ERROR, message: 'This examination has no questions' });
      }
      const attempt = await tx.examinationAttempt.create({
        data: {
          tenantId,
          candidateId,
          examinationId: examId,
          versionId: version.id,
          attemptNumber: used + 1,
          status: 'IN_PROGRESS',
          startedAt: new Date(now),
          serverEndAt: new Date(now + exam.durationMinutes * 60_000),
          metadata: { snapshotVersion: version.version, contentHash: snapshot.contentHash } as Prisma.InputJsonValue,
        },
      });
      return { attemptId: attempt.id, resumed: false };
    });

    if (!outcome.resumed) {
      await this.audit.record({
        actorUserId: principal?.userId,
        tenantId,
        action: 'examination.attempt_started',
        resourceType: 'attempt',
        resourceId: outcome.attemptId,
        request,
      });
    }
    const view = await this.getAttempt(tenantId, outcome.attemptId, principal);
    if (!outcome.resumed) {
      this.emitClock(outcome.attemptId, view.serverEndAt, 'START');
    }
    return view;
  }

  async getAttempt(tenantId: string, attemptId: string, principal: Principal | null): Promise<AttemptView> {
    const candidateId = await this.candidateIdFor(tenantId, principal);
    let currentStatus: AttemptStatus = 'NOT_STARTED';
    let currentScore: number | null = null;
    const view = await this.prisma.withTenant(tenantId, async (tx) => {
      const owned = await this.loadOwnedAttempt(tx, tenantId, attemptId, candidateId);
      // Settlement only happens after ownership has been verified and inside
      // this same transaction, so a peer candidate cannot force a write.
      await this.settleExpired(tx, tenantId, owned, candidateId);
      const attempt = await tx.examinationAttempt.findUniqueOrThrow({
        where: { id: attemptId },
        include: { examination: true, candidate: true, answers: true },
      });
      currentStatus = attempt.status;
      currentScore = attempt.score;
      const snapshot = await this.examinations.loadSnapshot(tx, tenantId, attempt.examinationId, attempt.versionId);
      const questions = this.deliverQuestions(
        snapshot,
        attempt.id,
        snapshot.randomiseQuestions,
        snapshot.randomiseOptions,
      );
      const answers: Record<string, unknown> = {};
      for (const answer of attempt.answers) {
        const payload = answer.answer as { value?: unknown };
        answers[answer.questionId] = payload && typeof payload === 'object' && 'value' in payload ? payload.value : payload;
      }
      const remaining = attempt.serverEndAt
        ? Math.max(0, Math.floor((attempt.serverEndAt.getTime() - Date.now()) / 1000))
        : 0;
      return {
        id: attempt.id,
        examinationId: attempt.examinationId,
        title: attempt.examination.title,
        instructions: attempt.examination.instructions,
        status: attempt.status,
        attemptNumber: attempt.attemptNumber,
        startedAt: attempt.startedAt?.toISOString() ?? null,
        serverEndAt: attempt.serverEndAt?.toISOString() ?? null,
        submittedAt: attempt.submittedAt?.toISOString() ?? null,
        suspendedUntil: attempt.suspendedUntil?.toISOString() ?? null,
        remainingSeconds: remaining,
        totalMarks: attempt.examination.totalMarks,
        questions,
        answers,
      };
    });
    this.emitState(view.id, currentStatus, currentScore, view.submittedAt);
    return view;
  }

  async saveAnswer(
    tenantId: string,
    attemptId: string,
    dto: SaveAnswerDto,
    principal: Principal | null,
  ): Promise<{ saved: true; questionId: string; savedAt: string }> {
    const candidateId = await this.candidateIdFor(tenantId, principal);
    const clock = { serverEndAt: null as Date | null };
    const result = await this.prisma.withTenant(tenantId, async (tx) => {
      const owned = await this.loadOwnedAttempt(tx, tenantId, attemptId, candidateId);
      const active = (await this.settleExpired(tx, tenantId, owned, candidateId)) ?? owned;
      clock.serverEndAt = active.serverEndAt;
      this.assertNotSuspended(active);
      if (active.status !== 'IN_PROGRESS') {
        throw new ConflictException({ code: ERROR_CODES.CONFLICT, message: 'The attempt is no longer accepting answers' });
      }
      const snapshot = await this.examinations.loadSnapshot(tx, tenantId, active.examinationId, active.versionId);
      const questionIds = new Set(snapshot.sections.flatMap((section) => section.questionIds));
      const byQuestion = await tx.candidateAnswer.findUnique({
        where: { attemptId_questionId: { attemptId, questionId: dto.questionId } },
      });
      if (byQuestion && byQuestion.idempotencyKey !== dto.idempotencyKey) {
        throw new ConflictException({
          code: ERROR_CODES.CONFLICT,
          message: 'A different idempotency key was already used for this question',
        });
      }
      const byKey = await tx.candidateAnswer.findUnique({
        where: { attemptId_idempotencyKey: { attemptId, idempotencyKey: dto.idempotencyKey } },
      });
      if (byKey && byKey.questionId !== dto.questionId) {
        throw new ConflictException({ code: ERROR_CODES.CONFLICT, message: 'Idempotency key is already used for another question' });
      }
      const questionId = byQuestion?.questionId ?? byKey?.questionId ?? dto.questionId;
      if (!questionIds.has(questionId)) {
        throw new BadRequestException({ code: ERROR_CODES.VALIDATION_ERROR, message: 'Answer must identify a question in this attempt' });
      }
      const answer = await tx.candidateAnswer.upsert({
        where: { attemptId_questionId: { attemptId, questionId } },
        create: {
          tenantId,
          attemptId,
          questionId,
          answer: dto.answer as Prisma.InputJsonValue,
          idempotencyKey: dto.idempotencyKey,
          savedAt: new Date(),
        },
        update: {
          answer: dto.answer as Prisma.InputJsonValue,
          idempotencyKey: dto.idempotencyKey,
          savedAt: new Date(),
        },
      });
      return { saved: true as const, questionId: answer.questionId, savedAt: answer.savedAt.toISOString() };
    });
    this.emitClock(attemptId, clock.serverEndAt?.toISOString() ?? null, 'ANSWER_SAVED');
    return result;
  }

  async submit(
    tenantId: string,
    attemptId: string,
    dto: SubmitAttemptDto,
    principal: Principal | null,
    request: RequestWithContext,
  ): Promise<SubmitReceipt> {
    const candidateId = await this.candidateIdFor(tenantId, principal);
    const result = await this.prisma.withTenant(tenantId, async (tx) => {
      const owned = await this.loadOwnedAttempt(tx, tenantId, attemptId, candidateId);
      const duplicate = await tx.submission.findUnique({
        where: {
          attemptId_idempotencyKey: { attemptId, idempotencyKey: dto.idempotencyKey },
        },
      });
      if (duplicate) {
        const [exam, org] = await Promise.all([
          tx.examination.findUniqueOrThrow({ where: { id: owned.examinationId } }),
          tx.organisation.findUnique({ where: { id: tenantId }, select: { resultDisplayConfig: true } }),
        ]);
        const resultRow = await tx.result.findFirst({ where: { attemptId }, orderBy: { version: 'desc' } });
        const displayConfig = normalizeResultDisplayConfig(org?.resultDisplayConfig, exam.resultDisplayConfig);
        return filterSubmitReceipt(this.toReceipt(duplicate, owned, exam, resultRow, true), displayConfig);
      }
      const active = (await this.settleExpired(tx, tenantId, owned, candidateId)) ?? owned;
      if (active.status === 'AUTO_SUBMITTED' || active.status === 'SUBMITTED') {
        const existing = await tx.submission.findUnique({ where: { attemptId } });
        if (existing) {
          const [exam, org] = await Promise.all([
            tx.examination.findUniqueOrThrow({ where: { id: active.examinationId } }),
            tx.organisation.findUnique({ where: { id: tenantId }, select: { resultDisplayConfig: true } }),
          ]);
          const resultRow = await tx.result.findFirst({ where: { attemptId }, orderBy: { version: 'desc' } });
          const displayConfig = normalizeResultDisplayConfig(org?.resultDisplayConfig, exam.resultDisplayConfig);
          return filterSubmitReceipt(this.toReceipt(existing, active, exam, resultRow, true), displayConfig);
        }
      }
      if (active.status !== 'IN_PROGRESS') {
        throw new ConflictException({ code: ERROR_CODES.CONFLICT, message: 'The attempt cannot be submitted' });
      }
      this.assertNotSuspended(active);

      // Mandatory attendance-before-submission check (server-enforced whenever a sheet exists)
      const attendanceTx = tx as unknown as {
        examAttendanceSheet?: { findUnique?: (args: unknown) => Promise<{ id: string } | null> };
        examAttendanceRecord?: {
          findFirst?: (args: unknown) => Promise<{ markedByCandidateAt: Date | null } | null>;
        };
      };
      if (attendanceTx.examAttendanceSheet?.findUnique && attendanceTx.examAttendanceRecord?.findFirst) {
        const sheet = await attendanceTx.examAttendanceSheet.findUnique({
          where: { examinationId: active.examinationId },
          select: { id: true },
        });
        if (sheet) {
          const candidateRow = await tx.candidate.findUnique({
            where: { id: candidateId },
            select: { rollNumber: true, studentId: true, candidateCode: true },
          });
          const rollNorm = (
            candidateRow?.rollNumber ||
            candidateRow?.studentId ||
            candidateRow?.candidateCode ||
            ''
          )
            .trim()
            .toLowerCase();
          const record = await attendanceTx.examAttendanceRecord.findFirst({
            where: {
              tenantId,
              examinationId: active.examinationId,
              OR: [
                { candidateId },
                ...(rollNorm ? [{ rollNumberNormalized: rollNorm }] : []),
              ],
            },
            select: { markedByCandidateAt: true },
          });
          if (!record?.markedByCandidateAt) {
            throw new ConflictException({
              code: ERROR_CODES.CONFLICT,
              message:
                'Attendance is mandatory before submitting this examination. Please click "Mark Attendance" and submit your attendance status first.',
            });
          }
        }
      }

      return this.finalise(tx, tenantId, active, dto.idempotencyKey, 'SUBMITTED', toDateOrUndefined(dto.clientTime));
    });

    await this.audit.record({
      actorUserId: principal?.userId,
      tenantId,
      action: 'examination.submitted',
      resourceType: 'attempt',
      resourceId: attemptId,
      newValues: { submissionId: result.submissionId, score: result.score },
      request,
    });
    this.emitState(attemptId, result.status, result.score, result.submittedAt);
    return result;
  }

  async history(tenantId: string, principal: Principal | null): Promise<AttemptSummaryView[]> {
    const candidateId = await this.candidateIdFor(tenantId, principal);
    return this.prisma.withTenant(tenantId, async (tx) => {
      const [rows, org] = await Promise.all([
        tx.examinationAttempt.findMany({
          where: { candidateId },
          include: { examination: true, candidate: true },
          orderBy: { createdAt: 'desc' },
          take: 100,
        }),
        tx.organisation.findUnique({ where: { id: tenantId }, select: { resultDisplayConfig: true } }),
      ]);
      return rows.map((row) => {
        const cfg = normalizeResultDisplayConfig(org?.resultDisplayConfig, row.examination.resultDisplayConfig);
        return {
          id: row.id,
          candidateId: row.candidateId,
          candidateName: `${row.candidate.firstName} ${row.candidate.lastName}`,
          examinationId: row.examinationId,
          examinationTitle: row.examination.title,
          attemptNumber: row.attemptNumber,
          status: row.status,
          startedAt: row.startedAt?.toISOString() ?? null,
          serverEndAt: row.serverEndAt?.toISOString() ?? null,
          submittedAt: row.submittedAt?.toISOString() ?? null,
          score: cfg.showMarksObtained && cfg.showResultImmediately ? row.score : null,
          riskScore: row.riskScore,
        };
      });
    });
  }

  async result(tenantId: string, attemptId: string, principal: Principal | null): Promise<CandidateResultView> {
    const candidateId = await this.candidateIdFor(tenantId, principal);
    return this.prisma.withTenant(tenantId, async (tx) => {
      const [attempt, org] = await Promise.all([
        tx.examinationAttempt.findUnique({
          where: { id: attemptId },
          include: {
            examination: true,
            answers: true,
            evaluations: true,
            results: { orderBy: { version: 'desc' }, take: 1 },
          },
        }),
        tx.organisation.findUnique({ where: { id: tenantId }, select: { resultDisplayConfig: true } }),
      ]);
      if (!attempt || attempt.candidateId !== candidateId) {
        throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Attempt not found' });
      }
      const row = attempt.results[0];
      if (!row || row.status !== 'PUBLISHED') {
        throw new NotFoundException({
          code: ERROR_CODES.NOT_FOUND,
          message: 'Result is not published yet',
          details: { status: row?.status ?? 'PENDING' },
        });
      }

      const displayConfig = normalizeResultDisplayConfig(org?.resultDisplayConfig, attempt.examination.resultDisplayConfig);
      const snapshot = await this.examinations.loadSnapshot(tx, tenantId, attempt.examinationId, attempt.versionId);

      // Compute rank dynamically from latest published results if configured & not persisted yet
      let rank: number | null = row.rank ?? null;
      if (displayConfig.showRank && rank === null) {
        const published = await tx.result.findMany({
          where: { examinationId: attempt.examinationId, status: 'PUBLISHED' },
          orderBy: { createdAt: 'desc' },
          select: { id: true, candidateId: true, score: true },
        });
        const latestByCandidate = new Map<string, (typeof published)[number]>();
        for (const item of published) {
          if (!latestByCandidate.has(item.candidateId)) latestByCandidate.set(item.candidateId, item);
        }
        const ordered = [...latestByCandidate.values()].sort((a, b) => b.score - a.score);
        let currentRank = 0;
        let prevScore: number | null = null;
        ordered.forEach((item, idx) => {
          if (prevScore === null || item.score !== prevScore) {
            currentRank = idx + 1;
            prevScore = item.score;
          }
          if (item.candidateId === attempt.candidateId) rank = currentRank;
        });
      }

      const answerMap = new Map(attempt.answers.map((a) => [a.questionId, a]));
      const awardedMap = new Map(attempt.answers.map((a) => [a.questionId, a.marksAwarded ?? 0]));
      const storedBreakdown = Array.isArray(row.subjectBreakdown)
        ? (row.subjectBreakdown as unknown as SubjectResultBreakdown[])
        : null;
      const subjectBreakdown = displayConfig.showSubjectWiseMarks
        ? (storedBreakdown ?? computeSubjectBreakdown(snapshot, awardedMap))
        : null;

      let detailedAnswers: DetailedAnswerResult[] | null = null;
      if (displayConfig.showDetailedAnswers) {
        const sectionNames = new Map<string, string>();
        for (const s of snapshot.sections) {
          for (const qId of s.questionIds) {
            if (!sectionNames.has(qId)) sectionNames.set(qId, s.name);
          }
        }
        detailedAnswers = snapshot.questions.map((question) => {
          const ans = answerMap.get(question.id);
          const payload = ans?.answer as { value?: unknown } | undefined;
          const submittedAnswer = payload && typeof payload === 'object' && 'value' in payload ? payload.value : (payload ?? null);
          const correctOptions = question.options.filter((o) => o.isCorrect);
          const correctAnswer = question.type === 'FILL_BLANK'
            ? question.expectedAnswer
            : correctOptions.map((o) => `${o.label}. ${o.content}`);
          return {
            questionId: question.id,
            prompt: question.prompt,
            type: question.type,
            subject: resolveQuestionSubject(question, sectionNames),
            submittedAnswer,
            isCorrect: ans?.isCorrect ?? null,
            marksAwarded: ans?.marksAwarded ?? 0,
            maxMarks: question.marks,
            ...(displayConfig.showCorrectAnswers
              ? { correctAnswer, explanation: question.explanation ?? null }
              : {}),
          };
        });
      }

      const grade = row.grade ?? computeGrade(row.percentage, displayConfig.gradeBands);

      return filterCandidateResultView({
        attemptId,
        examinationId: attempt.examinationId,
        examinationTitle: attempt.examination.title,
        score: row.score,
        maxScore: row.maxScore,
        passingMarks: attempt.examination.passingMarks,
        percentage: row.percentage,
        grade,
        rank,
        passed: row.passed,
        subjectBreakdown,
        detailedAnswers,
        status: row.status,
        publishedAt: row.publishedAt?.toISOString() ?? null,
        config: displayConfig,
      });
    });
  }

  async requestReevaluation(
    tenantId: string,
    attemptId: string,
    reason: string,
    principal: Principal | null,
    request: RequestWithContext,
  ): Promise<{ id: string; status: 'OPEN'; createdAt: string }> {
    const candidateId = await this.candidateIdFor(tenantId, principal);
    const trimmedReason = reason.trim();
    const created = await this.prisma.withTenant(tenantId, async (tx) => {
      const attempt = await tx.examinationAttempt.findUnique({
        where: { id: attemptId },
        include: {
          candidate: true,
          examination: true,
          results: { orderBy: { version: 'desc' }, take: 1 },
        },
      });
      if (!attempt || attempt.candidateId !== candidateId || attempt.tenantId !== tenantId) {
        throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Attempt not found' });
      }
      const latestResult = attempt.results[0];
      if (!latestResult || latestResult.status !== 'PUBLISHED') {
        throw new BadRequestException({
          code: ERROR_CODES.VALIDATION_ERROR,
          message: 'Re-evaluation can only be requested for a published result',
        });
      }
      const existingOpen = await tx.studentPortalRequest.findFirst({
        where: {
          tenantId,
          candidateId,
          examinationId: attempt.examinationId,
          requestType: 'REEVALUATION',
          status: 'OPEN',
        },
      });
      if (existingOpen) {
        throw new ConflictException({
          code: ERROR_CODES.CONFLICT,
          message: 'A re-evaluation request for this examination is already open and awaiting review',
        });
      }
      const candidateName = `${attempt.candidate.firstName} ${attempt.candidate.lastName}`.trim() || attempt.candidate.candidateCode;
      return tx.studentPortalRequest.create({
        data: {
          tenantId,
          examinationId: attempt.examinationId,
          examinationTitle: attempt.examination.title,
          candidateId,
          requestType: 'REEVALUATION',
          severity: 'MODERATE',
          candidateName,
          rollNumber: attempt.candidate.rollNumber ?? null,
          studentDetails: {
            attemptId: attempt.id,
            resultId: latestResult.id,
            currentScore: String(latestResult.score),
            maxScore: String(latestResult.maxScore),
            email: attempt.candidate.email,
          } as Prisma.InputJsonValue,
          query: trimmedReason,
          status: 'OPEN',
        },
      });
    });

    await this.audit.record({
      actorUserId: principal?.userId,
      actorEmail: principal?.email,
      tenantId,
      action: 'result.reevaluation_requested',
      resourceType: 'student_portal_request',
      resourceId: created.id,
      newValues: { attemptId, reasonLength: trimmedReason.length },
      request,
    });

    return { id: created.id, status: 'OPEN', createdAt: created.createdAt.toISOString() };
  }

  // -------------------------------------------------------------------------
  // Internal helpers
  // -------------------------------------------------------------------------

  private emitClock(
    attemptId: string,
    serverEndAt: string | null,
    reason: NonNullable<AttemptClockEvent['reason']>,
  ): void {
    const event: AttemptClockEvent = {
      attemptId,
      serverTime: new Date().toISOString(),
      serverEndAt,
      remainingSeconds: serverEndAt
        ? Math.max(0, Math.floor((Date.parse(serverEndAt) - Date.now()) / 1000))
        : 0,
      reason,
    };
    this.realtime.emitAttemptClock(event);
  }

  private emitState(
    attemptId: string,
    status: AttemptStatus,
    score: number | null,
    submittedAt: string | null,
  ): void {
    const event: AttemptStateEvent = { attemptId, status, score, submittedAt };
    this.realtime.emitAttemptState(event);
  }

  private async loadOwnedAttempt(
    tx: Prisma.TransactionClient,
    tenantId: string,
    attemptId: string,
    candidateId: string,
  ): Promise<ExaminationAttempt> {
    const attempt = await tx.examinationAttempt.findUnique({ where: { id: attemptId } });
    if (!attempt || attempt.candidateId !== candidateId || attempt.tenantId !== tenantId) {
      throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Attempt not found' });
    }
    return attempt;
  }

  /** Candidate views are built exclusively from the attempt's frozen version snapshot. */
  private deliverQuestions(
    snapshot: ExaminationSnapshot,
    seed: string,
    randomise: boolean,
    randomiseOptions: boolean,
  ): QuestionView[] {
    const sectionIds = [...new Set(snapshot.sections.flatMap((section) => section.questionIds))];
    const byId = new Map(snapshot.questions.map((question) => [question.id, question]));
    const ids = sectionIds.length ? sectionIds : snapshot.questions.map((question) => question.id);
    const ordered = randomise ? seededShuffle(ids, seed) : ids;
    return ordered.flatMap((id) => {
      const question = byId.get(id);
      if (!question) return [];
      // FILL_BLANK options carry the content that grading matches against. They
      // are hidden in the snapshot and must never reach a candidate payload.
      const options = question.type === 'FILL_BLANK'
        ? []
        : [...question.options].sort((a, b) => a.position - b.position);
      const presented = randomiseOptions ? seededShuffle(options, `${seed}:${id}`) : options;
      return [{
        id: question.id,
        type: question.type,
        prompt: question.prompt,
        marks: question.marks,
        negativeMarks: question.negativeMarks,
        difficulty: question.difficulty,
        sectionId: question.sectionId,
        options: presented.map((option) => ({
          id: option.id,
          label: option.label,
          content: option.content,
          position: option.position,
        })),
      }];
    });
  }

  /** Authorise first, then settle an expired attempt inside the caller's transaction. */
  private async settleExpired(
    tx: Prisma.TransactionClient,
    tenantId: string,
    attempt: ExaminationAttempt,
    candidateId: string,
  ): Promise<ExaminationAttempt | null> {
    if (attempt.tenantId !== tenantId || attempt.candidateId !== candidateId) {
      throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Attempt not found' });
    }
    if (attempt.status !== 'IN_PROGRESS' || !attempt.serverEndAt || attempt.serverEndAt.getTime() > Date.now()) {
      return null;
    }
    const key = `auto:${attempt.id}`;
    const existing = await tx.submission.findUnique({
      where: { attemptId_idempotencyKey: { attemptId: attempt.id, idempotencyKey: key } },
    });
    if (!existing) {
      await this.finalise(tx, tenantId, attempt, key, 'AUTO_SUBMITTED', attempt.serverEndAt);
    }
    return tx.examinationAttempt.findUniqueOrThrow({ where: { id: attempt.id } });
  }

  private assertNotSuspended(attempt: ExaminationAttempt): void {
    if (attempt.suspendedUntil && attempt.suspendedUntil.getTime() > Date.now()) {
      throw new ForbiddenException({
        code: ERROR_CODES.FORBIDDEN,
        message: `This examination attempt is suspended until ${attempt.suspendedUntil.toISOString()}`,
      });
    }
  }

  private async finalise(
    tx: Prisma.TransactionClient,
    tenantId: string,
    attempt: ExaminationAttempt,
    idempotencyKey: string,
    status: 'SUBMITTED' | 'AUTO_SUBMITTED',
    clientTime?: Date,
  ): Promise<SubmitReceipt> {
    const snapshot = await this.examinations.loadSnapshot(tx, tenantId, attempt.examinationId, attempt.versionId);
    const frozenById = new Map(snapshot.questions.map((question) => [question.id, question]));
    const answers = await tx.candidateAnswer.findMany({
      where: { attemptId: attempt.id },
      orderBy: { createdAt: 'asc' },
    });

    // Only one answer per question can contribute to the score, even if legacy
    // rows were inserted before the unique index existed.
    const graded = new Set<string>();
    const awardedByQuestionId = new Map<string, number>();
    let score = 0;
    for (const answer of answers) {
      if (graded.has(answer.questionId)) continue;
      graded.add(answer.questionId);
      const frozen = frozenById.get(answer.questionId);
      if (!frozen) {
        await tx.candidateAnswer.update({
          where: { id: answer.id },
          data: { marksAwarded: 0, isCorrect: false },
        });
        continue;
      }
      const gradeable: GradeableQuestion = {
        id: frozen.id,
        type: frozen.type,
        marks: frozen.marks,
        negativeMarks: frozen.negativeMarks,
        options: frozen.options,
        expectedAnswer: frozen.expectedAnswer,
      };
      const payload = answer.answer as { value?: unknown };
      const outcome = gradeAnswer(gradeable, payload?.value);
      const awarded = outcome.marks ?? 0;
      score += awarded;
      awardedByQuestionId.set(answer.questionId, awarded);
      await tx.candidateAnswer.update({
        where: { id: answer.id },
        data: { marksAwarded: outcome.marks, isCorrect: outcome.isCorrect },
      });
    }
    score = Math.max(0, Math.round(score * 100) / 100);
    // A result containing subjective answers stays in review until a human
    // evaluator signs it off (Phase 7). Fully objective attempts can be
    // published immediately because every mark came from the frozen snapshot.
    const needsReview = answers.some((answer) => {
      const frozen = frozenById.get(answer.questionId);
      return frozen ? !isAutomaticallyGradable(frozen.type) : false;
    });
    const [exam, org] = await Promise.all([
      tx.examination.findUniqueOrThrow({ where: { id: attempt.examinationId } }),
      tx.organisation.findUnique({ where: { id: tenantId }, select: { resultDisplayConfig: true } }),
    ]);
    const displayConfig = normalizeResultDisplayConfig(org?.resultDisplayConfig, exam.resultDisplayConfig);
    const shouldPublishNow = !needsReview && displayConfig.showResultImmediately;
    const publishedAt = shouldPublishNow ? new Date() : null;
    const percentage = exam.totalMarks > 0 ? Math.round((score / exam.totalMarks) * 10_000) / 100 : 0;
    const grade = computeGrade(percentage, displayConfig.gradeBands);
    const subjectBreakdown = computeSubjectBreakdown(snapshot, awardedByQuestionId);

    const submissionId = randomUUID();
    const submittedAt = new Date();
    const receiptHash = snapshotHash({
      attemptId: attempt.id,
      idempotencyKey,
      submissionId,
      submittedAt: submittedAt.toISOString(),
      score,
    });
    const receipt: SubmitReceipt = {
      attemptId: attempt.id,
      submissionId,
      receiptHash,
      submittedAt: submittedAt.toISOString(),
      status,
      score,
      totalMarks: exam.totalMarks,
      duplicate: false,
    };
    await tx.submission.create({
      data: {
        id: submissionId,
        tenantId,
        attemptId: attempt.id,
        idempotencyKey,
        receiptHash,
        clientTime,
        status: 'ACCEPTED',
        receipt: receipt as unknown as Prisma.InputJsonValue,
      },
    });
    await tx.examinationAttempt.update({
      where: { id: attempt.id },
      data: { status, submittedAt, score },
    });
    await tx.result.create({
      data: {
        tenantId,
        attemptId: attempt.id,
        examinationId: attempt.examinationId,
        candidateId: attempt.candidateId,
        score,
        maxScore: exam.totalMarks,
        percentage,
        grade,
        passed: exam.passingMarks !== null && score >= exam.passingMarks,
        subjectBreakdown: subjectBreakdown as unknown as Prisma.InputJsonValue,
        status: needsReview ? 'PENDING' : shouldPublishNow ? 'PUBLISHED' : 'APPROVED',
        version: 1,
        publishedAt,
        metadata: {
          gradedAt: submittedAt.toISOString(),
          automatic: true,
          needsReview,
          publishedImmediately: shouldPublishNow,
        } as Prisma.InputJsonValue,
      },
    });
    return filterSubmitReceipt(receipt, displayConfig);
  }

  private toReceipt(
    submission: Submission,
    attempt: ExaminationAttempt,
    exam: { totalMarks: number },
    resultRow: Result | null,
    duplicate: boolean,
  ): SubmitReceipt {
    const stored = submission.receipt as SubmitReceipt | null;
    if (stored && typeof stored === 'object' && typeof stored.receiptHash === 'string') {
      return { ...stored, duplicate };
    }
    // Legacy rows have no stored receipt: prefer the result row written at
    // settlement time over the attempt's current values.
    return {
      attemptId: submission.attemptId,
      submissionId: submission.id,
      receiptHash: submission.receiptHash,
      submittedAt: submission.createdAt.toISOString(),
      status: attempt.status as SubmitReceipt['status'],
      score: resultRow?.score ?? attempt.score ?? null,
      totalMarks: resultRow?.maxScore ?? exam.totalMarks,
      duplicate,
    };
  }
}

function toDateOrUndefined(value?: string): Date | undefined {
  if (!value) return undefined;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? undefined : parsed;
}
