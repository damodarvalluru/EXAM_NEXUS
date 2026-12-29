import { randomBytes } from 'node:crypto';
import {
  BadRequestException,
  ForbiddenException,
  GoneException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import ExcelJS from 'exceljs';
import { Prisma, type ResultLink } from '@prisma/client';
import {
  ERROR_CODES,
  type CandidateResultView,
  type DetailedAnswerResult,
  type Principal,
  type PublicCandidateResultResponse,
  type PublicResultLinkInfo,
  type ResultAccessIdentifierType,
  type ResultLinkStatus,
  type ResultLinkView,
  type SubjectResultBreakdown,
} from '@examnexus/shared';
import { PrismaService } from '../../database/prisma.service';
import { AuditService } from '../../common/services/audit.service';
import { RateLimitService } from '../../common/services/rate-limit.service';
import type { RequestWithContext } from '../../common/middleware/request-context.middleware';
import type { ExaminationSnapshot } from './grading';
import {
  RESULT_LINK_EXPIRY_MS,
  computeGrade,
  computeSubjectBreakdown,
  extractCandidateIdentifierValue,
  filterCandidateResultView,
  matchesCandidateResultIdentifier,
  normalizeResultDisplayConfig,
  resolveQuestionSubject,
  resolveResultIdentifierLabel,
} from './result-config';
import { buildResultScorecardPdf } from '../advanced/certificate-pdf';

type LinkWithExam = ResultLink & {
  examination?: { title: string } | null;
};

@Injectable()
export class ResultLinksService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    @Optional() private readonly rateLimit?: RateLimitService,
    @Optional() private readonly config?: ConfigService,
  ) {}

  private async consumePublicRateLimit(
    scope: string,
    token: string,
    clientIp: string,
    limit: number,
    windowSeconds: number,
  ): Promise<void> {
    await this.rateLimit?.consume(scope, `${clientIp}:${token.slice(0, 24)}`, limit, windowSeconds);
  }

  static computeExpiry(activatedAt: Date): Date {
    return new Date(activatedAt.getTime() + RESULT_LINK_EXPIRY_MS);
  }

  static computeRemainingDays(expiresAt: Date, nowMs = Date.now()): number {
    const diff = expiresAt.getTime() - nowMs;
    if (diff <= 0) return 0;
    return Math.ceil(diff / (24 * 60 * 60 * 1000));
  }

  static effectiveStatus(link: Pick<ResultLink, 'status' | 'closedAt' | 'expiresAt'>, nowMs = Date.now()): ResultLinkStatus {
    if (link.status === 'CLOSED' || link.closedAt) return 'CLOSED';
    if (link.status === 'EXPIRED' || nowMs >= link.expiresAt.getTime()) return 'EXPIRED';
    return 'ACTIVE';
  }

  toView(link: LinkWithExam): ResultLinkView {
    const nowMs = Date.now();
    const status = ResultLinksService.effectiveStatus(link, nowMs);
    const identifierType = (link.identifierType || 'ROLL_NUMBER') as ResultAccessIdentifierType;
    return {
      id: link.id,
      tenantId: link.tenantId,
      examinationId: link.examinationId,
      examinationTitle: link.examination?.title,
      token: link.token,
      accessPath: `/results/${link.token}`,
      identifierType,
      identifierLabel: resolveResultIdentifierLabel(identifierType, link.identifierLabel),
      status,
      activatedAt: link.activatedAt.toISOString(),
      expiresAt: link.expiresAt.toISOString(),
      closedAt: link.closedAt?.toISOString() ?? null,
      accessCount: link.accessCount,
      lastAccessedAt: link.lastAccessedAt?.toISOString() ?? null,
      remainingDays: status === 'ACTIVE' ? ResultLinksService.computeRemainingDays(link.expiresAt, nowMs) : 0,
      createdAt: link.createdAt.toISOString(),
    };
  }

  /**
   * Ensures an active 27-day ResultLink exists inside the examination publish transaction.
   * Preserves any existing unclosed, non-expired link for the examination.
   */
  async ensureActiveLinkForExamTx(
    tx: Prisma.TransactionClient,
    tenantId: string,
    examinationId: string,
    actorUserId: string | null | undefined,
    activatedAt = new Date(),
  ): Promise<ResultLinkView | null> {
    const delegate = (tx as unknown as {
      resultLink?: {
        findFirst?: (args: unknown) => Promise<LinkWithExam | null>;
        create?: (args: unknown) => Promise<LinkWithExam>;
      };
      organisation?: {
        findUnique?: (args: unknown) => Promise<{ resultDisplayConfig: unknown } | null>;
      };
    });
    if (!delegate.resultLink?.findFirst || !delegate.resultLink?.create) {
      return null;
    }

    const existing = await delegate.resultLink.findFirst({
      where: {
        tenantId,
        examinationId,
        status: 'ACTIVE',
        closedAt: null,
        expiresAt: { gt: activatedAt },
      },
      orderBy: { createdAt: 'desc' },
    });
    if (existing) {
      return this.toView(existing);
    }

    const org = delegate.organisation?.findUnique
      ? await delegate.organisation.findUnique({
          where: { id: tenantId },
          select: { resultDisplayConfig: true },
        })
      : null;
    const exam = await tx.examination.findUnique({
      where: { id: examinationId },
      select: { title: true, resultDisplayConfig: true },
    });
    const config = normalizeResultDisplayConfig(org?.resultDisplayConfig, exam?.resultDisplayConfig);

    const token = randomBytes(24).toString('base64url');
    const expiresAt = ResultLinksService.computeExpiry(activatedAt);
    const created = await delegate.resultLink.create({
      data: {
        tenantId,
        examinationId,
        token,
        identifierType: config.resultIdentifierType,
        identifierLabel: resolveResultIdentifierLabel(config.resultIdentifierType, config.resultIdentifierLabel),
        status: 'ACTIVE',
        activatedAt,
        expiresAt,
        createdBy: actorUserId ?? null,
      },
      include: { examination: { select: { title: true } } },
    });
    return this.toView(created);
  }

  async list(tenantId: string, examinationId?: string): Promise<ResultLinkView[]> {
    const links = await this.prisma.withTenant(tenantId, async (tx) => {
      const rows = await tx.resultLink.findMany({
        where: {
          tenantId,
          ...(examinationId ? { examinationId } : {}),
        },
        include: { examination: { select: { title: true } } },
        orderBy: { createdAt: 'desc' },
        take: 200,
      });

      const expiredIds = rows
        .filter((row) => row.status === 'ACTIVE' && !row.closedAt && Date.now() >= row.expiresAt.getTime())
        .map((row) => row.id);
      if (expiredIds.length > 0) {
        await tx.resultLink.updateMany({
          where: { id: { in: expiredIds }, tenantId, status: 'ACTIVE' },
          data: { status: 'EXPIRED' },
        });
      }
      return rows;
    });

    return links.map((link) => this.toView(link));
  }

  async generateLink(
    tenantId: string,
    dto: {
      examinationId: string;
      identifierType?: ResultAccessIdentifierType;
      identifierLabel?: string | null;
    },
    principal: Principal,
    request: RequestWithContext,
  ): Promise<ResultLinkView> {
    const now = new Date();
    const created = await this.prisma.withTenant(tenantId, async (tx) => {
      const [exam, org] = await Promise.all([
        tx.examination.findUnique({ where: { id: dto.examinationId } }),
        tx.organisation.findUnique({ where: { id: tenantId }, select: { resultDisplayConfig: true } }),
      ]);
      if (!exam) {
        throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Examination not found' });
      }
      if (!exam.publishedAt && exam.status === 'DRAFT') {
        throw new BadRequestException({
          code: ERROR_CODES.VALIDATION_ERROR,
          message: 'Publish the examination before creating a student result link',
        });
      }

      // Close previous active links for this examination so there is a single current link.
      await tx.resultLink.updateMany({
        where: { tenantId, examinationId: exam.id, status: 'ACTIVE' },
        data: { status: 'CLOSED', closedAt: now, closedBy: principal.userId },
      });

      const config = normalizeResultDisplayConfig(org?.resultDisplayConfig, exam.resultDisplayConfig);
      const identifierType = dto.identifierType ?? config.resultIdentifierType;
      const identifierLabel = resolveResultIdentifierLabel(
        identifierType,
        dto.identifierLabel !== undefined ? dto.identifierLabel : config.resultIdentifierLabel,
      );

      const token = randomBytes(24).toString('base64url');
      const expiresAt = ResultLinksService.computeExpiry(now);
      return tx.resultLink.create({
        data: {
          tenantId,
          examinationId: exam.id,
          token,
          identifierType,
          identifierLabel,
          status: 'ACTIVE',
          activatedAt: now,
          expiresAt,
          createdBy: principal.userId,
        },
        include: { examination: { select: { title: true } } },
      });
    });

    await this.audit.record({
      actorUserId: principal.userId,
      tenantId,
      action: 'result_link.created',
      resourceType: 'result_link',
      resourceId: created.id,
      newValues: {
        examinationId: created.examinationId,
        identifierType: created.identifierType,
        expiresAt: created.expiresAt.toISOString(),
      },
      request,
    });

    return this.toView(created);
  }

  async updateLinkSettings(
    tenantId: string,
    linkId: string,
    dto: {
      identifierType?: ResultAccessIdentifierType;
      identifierLabel?: string | null;
    },
    principal: Principal,
    request: RequestWithContext,
  ): Promise<ResultLinkView> {
    const updated = await this.prisma.withTenant(tenantId, async (tx) => {
      const existing = await tx.resultLink.findUnique({ where: { id: linkId } });
      if (!existing || existing.tenantId !== tenantId) {
        throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Result link not found' });
      }
      const nextType = (dto.identifierType ?? existing.identifierType) as ResultAccessIdentifierType;
      const nextLabel =
        dto.identifierLabel !== undefined
          ? resolveResultIdentifierLabel(nextType, dto.identifierLabel)
          : dto.identifierType
            ? resolveResultIdentifierLabel(nextType, null)
            : existing.identifierLabel;

      return tx.resultLink.update({
        where: { id: linkId },
        data: {
          identifierType: nextType,
          identifierLabel: nextLabel,
        },
        include: { examination: { select: { title: true } } },
      });
    });

    await this.audit.record({
      actorUserId: principal.userId,
      tenantId,
      action: 'result_link.updated',
      resourceType: 'result_link',
      resourceId: linkId,
      newValues: {
        identifierType: updated.identifierType,
        identifierLabel: updated.identifierLabel,
      },
      request,
    });

    return this.toView(updated);
  }

  async closeLink(
    tenantId: string,
    linkId: string,
    principal: Principal,
    request: RequestWithContext,
  ): Promise<ResultLinkView> {
    const now = new Date();
    const updated = await this.prisma.withTenant(tenantId, async (tx) => {
      const existing = await tx.resultLink.findUnique({ where: { id: linkId } });
      if (!existing || existing.tenantId !== tenantId) {
        throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Result link not found' });
      }
      if (existing.status === 'CLOSED' && existing.closedAt) {
        return tx.resultLink.findUniqueOrThrow({
          where: { id: linkId },
          include: { examination: { select: { title: true } } },
        });
      }
      return tx.resultLink.update({
        where: { id: linkId },
        data: {
          status: 'CLOSED',
          closedAt: now,
          closedBy: principal.userId,
        },
        include: { examination: { select: { title: true } } },
      });
    });

    await this.audit.record({
      actorUserId: principal.userId,
      tenantId,
      action: 'result_link.closed',
      resourceType: 'result_link',
      resourceId: linkId,
      newValues: { closedAt: now.toISOString(), closedBy: principal.userId },
      request,
    });

    return this.toView(updated);
  }

  // ---------------------------------------------------------------------------
  // Public student result-access portal endpoints (token + identifier enforced)
  // ---------------------------------------------------------------------------

  private async loadAndValidateActiveLink(token: string) {
    const cleanToken = token.trim();
    if (!cleanToken) {
      throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Result link not found' });
    }

    const link = await this.prisma.withElevated((tx) =>
      tx.resultLink.findUnique({
        where: { token: cleanToken },
        include: {
          organisation: {
            select: {
              id: true,
              name: true,
              slug: true,
              status: true,
              deletedAt: true,
              resultDisplayConfig: true,
            },
          },
          examination: {
            select: {
              id: true,
              title: true,
              passingMarks: true,
              totalMarks: true,
              resultDisplayConfig: true,
            },
          },
        },
      }),
    );

    if (!link || link.organisation.deletedAt) {
      throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Result link not found' });
    }
    if (link.organisation.status !== 'APPROVED') {
      throw new ForbiddenException({
        code: ERROR_CODES.FORBIDDEN,
        message: 'Organisation result portal is not currently active',
      });
    }
    if (link.status === 'CLOSED' || link.closedAt !== null) {
      throw new GoneException({
        code: 'RESULT_LINK_CLOSED',
        message: 'This result access link has been closed by the organisation.',
      });
    }
    const now = Date.now();
    if (link.status === 'EXPIRED' || now >= link.expiresAt.getTime()) {
      if (link.status === 'ACTIVE') {
        await this.prisma.withElevated((tx) =>
          tx.resultLink.update({
            where: { id: link.id },
            data: { status: 'EXPIRED' },
          }),
        );
      }
      throw new GoneException({
        code: 'RESULT_LINK_EXPIRED',
        message: 'This result access link expired after its 27-day availability window.',
      });
    }

    return link;
  }

  private toPublicLinkInfo(
    link: Awaited<ReturnType<ResultLinksService['loadAndValidateActiveLink']>>,
  ): PublicResultLinkInfo {
    const identifierType = (link.identifierType || 'ROLL_NUMBER') as ResultAccessIdentifierType;
    return {
      examinationId: link.examinationId,
      examinationTitle: link.examination.title,
      organisationId: link.tenantId,
      organisationName: link.organisation.name,
      organisationSlug: link.organisation.slug,
      identifierType,
      identifierLabel: resolveResultIdentifierLabel(identifierType, link.identifierLabel),
      activatedAt: link.activatedAt.toISOString(),
      expiresAt: link.expiresAt.toISOString(),
      remainingDays: ResultLinksService.computeRemainingDays(link.expiresAt),
    };
  }

  async getPublicLinkInfo(token: string, clientIp = 'unknown'): Promise<PublicResultLinkInfo> {
    await this.consumePublicRateLimit('public-result-link-info', token, clientIp, 60, 600);
    const link = await this.loadAndValidateActiveLink(token);
    return this.toPublicLinkInfo(link);
  }

  private buildCandidateLookupFilter(
    tenantId: string,
    identifierType: ResultAccessIdentifierType | string,
    identifier: string,
  ): Prisma.CandidateWhereInput {
    const value = identifier.trim();
    const lower = value.toLowerCase();
    switch (identifierType) {
      case 'ROLL_NUMBER':
        return { tenantId, rollNumber: value };
      case 'STUDENT_ID':
        return { tenantId, studentId: value };
      case 'REGISTRATION_NUMBER':
        return { tenantId, registrationNumber: value };
      case 'CANDIDATE_CODE':
        return { tenantId, candidateCode: value };
      case 'EMAIL':
        return { tenantId, email: lower };
      case 'USERNAME':
        return { tenantId, username: lower };
      case 'OTHER':
        return {
          tenantId,
          OR: [{ customIdentifier: value }, { candidateCode: value }],
        };
      default:
        return { tenantId, rollNumber: value };
    }
  }

  async lookupPublicResult(
    token: string,
    rawIdentifier: string,
    organisationId?: string,
    clientIp = 'unknown',
  ): Promise<PublicCandidateResultResponse> {
    await this.consumePublicRateLimit('public-result-lookup', token, clientIp, 20, 600);
    return this.resolvePublicResult(token, rawIdentifier, organisationId);
  }

  private async resolvePublicResult(
    token: string,
    rawIdentifier: string,
    organisationId?: string,
  ): Promise<PublicCandidateResultResponse> {
    const identifier = rawIdentifier.trim();
    if (!identifier) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Please enter your student identifier',
      });
    }

    const link = await this.loadAndValidateActiveLink(token);
    if (organisationId && organisationId.trim() !== link.tenantId) {
      throw new NotFoundException({
        code: ERROR_CODES.NOT_FOUND,
        message: 'No published result is available for the selected organisation.',
      });
    }
    const identifierType = (link.identifierType || 'ROLL_NUMBER') as ResultAccessIdentifierType;
    const identifierLabel = resolveResultIdentifierLabel(identifierType, link.identifierLabel);

    const { candidate, resultView } = await this.prisma.withTenant(link.tenantId, async (tx) => {
      const candidates = await tx.candidate.findMany({
        where: this.buildCandidateLookupFilter(link.tenantId, identifierType, identifier),
        take: 10,
      });
      const matched = candidates.find((c) => matchesCandidateResultIdentifier(c, identifierType, identifier));
      if (!matched) {
        throw new NotFoundException({
          code: ERROR_CODES.NOT_FOUND,
          message: `No published result found for ${identifierLabel} "${identifier}" in this examination.`,
        });
      }

      const row = await tx.result.findFirst({
        where: {
          tenantId: link.tenantId,
          examinationId: link.examinationId,
          candidateId: matched.id,
          status: 'PUBLISHED',
        },
        include: {
          attempt: {
            include: {
              answers: true,
            },
          },
        },
        orderBy: { createdAt: 'desc' },
      });
      if (!row) {
        throw new NotFoundException({
          code: ERROR_CODES.NOT_FOUND,
          message: `No published result is available yet for ${identifierLabel} "${identifier}" in this examination.`,
        });
      }

      const displayConfig = normalizeResultDisplayConfig(
        link.organisation.resultDisplayConfig,
        link.examination.resultDisplayConfig,
      );

      let rank = row.rank;
      if (displayConfig.showRank && rank === null) {
        const higher = await tx.result.count({
          where: {
            tenantId: link.tenantId,
            examinationId: link.examinationId,
            status: 'PUBLISHED',
            score: { gt: row.score },
          },
        });
        rank = higher + 1;
      }

      let subjectBreakdown = Array.isArray(row.subjectBreakdown)
        ? (row.subjectBreakdown as unknown as SubjectResultBreakdown[])
        : null;
      let detailedAnswers: DetailedAnswerResult[] | null = null;

      if ((displayConfig.showSubjectWiseMarks && !subjectBreakdown) || displayConfig.showDetailedAnswers) {
        const version = row.attempt.versionId
          ? await tx.examinationVersion.findUnique({
              where: { id: row.attempt.versionId },
            })
          : null;
        const snapshot = (version?.snapshot as unknown as ExaminationSnapshot | undefined) ?? null;
        if (snapshot) {
          const answerMap = new Map(row.attempt.answers.map((ans) => [ans.questionId, ans]));
          if (!subjectBreakdown && displayConfig.showSubjectWiseMarks) {
            const awardedMap = new Map(
              row.attempt.answers.map((ans) => [ans.questionId, ans.marksAwarded ?? 0]),
            );
            subjectBreakdown = computeSubjectBreakdown(snapshot, awardedMap);
          }
          if (displayConfig.showDetailedAnswers) {
            const sectionNames = new Map<string, string>();
            for (const sec of snapshot.sections) {
              for (const qId of sec.questionIds) {
                if (!sectionNames.has(qId)) sectionNames.set(qId, sec.name);
              }
            }
            detailedAnswers = snapshot.questions.map((question) => {
              const ans = answerMap.get(question.id);
              const payload = ans?.answer as { value?: unknown } | undefined;
              const submittedAnswer =
                payload && typeof payload === 'object' && 'value' in payload ? payload.value : (payload ?? null);
              const correctOptions = question.options.filter((opt) => opt.isCorrect);
              const correctAnswer =
                question.type === 'FILL_BLANK'
                  ? question.expectedAnswer
                  : correctOptions.map((opt) => `${opt.label}. ${opt.content}`);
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
        }
      }

      const grade = row.grade ?? computeGrade(row.percentage, displayConfig.gradeBands);
      const filtered: CandidateResultView = filterCandidateResultView({
        attemptId: row.attemptId,
        examinationId: row.examinationId,
        examinationTitle: link.examination.title,
        score: row.score,
        maxScore: row.maxScore,
        passingMarks: link.examination.passingMarks,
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

      await tx.resultLink.update({
        where: { id: link.id },
        data: {
          accessCount: { increment: 1 },
          lastAccessedAt: new Date(),
        },
      });

      return { candidate: matched, resultView: filtered };
    });

    const matchedValue = extractCandidateIdentifierValue(candidate, identifierType) ?? identifier;
    const candidateName = `${candidate.firstName} ${candidate.lastName}`.trim() || candidate.candidateCode;

    return {
      link: this.toPublicLinkInfo(link),
      candidate: {
        candidateCode: candidate.candidateCode,
        name: candidateName,
        rollNumber: candidate.rollNumber ?? null,
        studentId: candidate.studentId ?? null,
        registrationNumber: candidate.registrationNumber ?? null,
        matchedIdentifierLabel: identifierLabel,
        matchedIdentifierValue: matchedValue,
      },
      result: resultView,
    };
  }

  /**
   * Builds a single-student formatted Excel scorecard strictly containing only the fields
   * authorised by the organisation's ResultDisplayConfig.
   */
  async buildSingleResultExcel(
    token: string,
    rawIdentifier: string,
    organisationId?: string,
    clientIp = 'unknown',
  ): Promise<{ buffer: Buffer; fileName: string }> {
    await this.consumePublicRateLimit('public-result-download-xlsx', token, clientIp, 10, 600);
    const data = await this.resolvePublicResult(token, rawIdentifier, organisationId);
    return ResultLinksService.renderCandidateScorecardWorkbook(
      data.link.organisationName,
      data.candidate.name,
      data.candidate.matchedIdentifierLabel,
      data.candidate.matchedIdentifierValue,
      data.result,
    );
  }


  async buildSingleResultPdf(
    token: string,
    rawIdentifier: string,
    organisationId?: string,
    clientIp = 'unknown',
  ): Promise<{ buffer: Buffer; fileName: string }> {
    await this.consumePublicRateLimit('public-result-download-pdf', token, clientIp, 10, 600);
    const data = await this.resolvePublicResult(token, rawIdentifier, organisationId);
    const origin = (
      this.config?.get<string>('app.webPublicUrl') ||
      this.config?.get<string[]>('app.corsOrigins')?.[0] ||
      'http://localhost:5173'
    ).replace(/\/+$/, '');
    const verificationUrl = `${origin}/results/${encodeURIComponent(token)}`;
    return ResultLinksService.renderCandidateScorecardPdf(
      data.link.organisationName,
      data.candidate.name,
      data.candidate.matchedIdentifierLabel,
      data.candidate.matchedIdentifierValue,
      data.result,
      verificationUrl,
    );
  }

  static async renderCandidateScorecardPdf(
    organisationName: string,
    candidateName: string,
    identifierLabel: string,
    identifierValue: string,
    result: CandidateResultView,
    verificationUrl?: string | null,
  ): Promise<{ buffer: Buffer; fileName: string }> {
    const vis = result.visibleFields;
    const metrics: Array<{ label: string; value: string }> = [];
    if ((!vis || vis.showMarksObtained) && result.score !== null) metrics.push({ label: 'Marks Obtained', value: String(result.score) });
    if ((!vis || vis.showTotalMarks) && result.totalMarks !== null) metrics.push({ label: 'Total Marks', value: String(result.totalMarks) });
    if ((!vis || vis.showPercentage) && result.percentage !== null && result.percentage !== undefined) metrics.push({ label: 'Percentage', value: `${result.percentage}%` });
    if ((!vis || vis.showGrade) && result.grade) metrics.push({ label: 'Grade', value: result.grade });
    if ((!vis || vis.showRank) && result.rank !== null && result.rank !== undefined) metrics.push({ label: 'Rank', value: `#${result.rank}` });
    if ((!vis || vis.showPassFailStatus) && result.passed !== null && result.passed !== undefined) metrics.push({ label: 'Outcome', value: result.passed ? 'PASSED' : 'FAILED' });
    const safeTitle = result.examinationTitle.replace(/[^a-zA-Z0-9-_]+/g, '_').slice(0, 60) || 'Result';
    const safeId = identifierValue.replace(/[^a-zA-Z0-9-_]+/g, '_').slice(0, 40) || 'candidate';
    const buffer = buildResultScorecardPdf({
      organisationName,
      examinationTitle: result.examinationTitle,
      candidateName,
      identifierLabel,
      identifierValue,
      publishedAt: result.publishedAt ?? null,
      metrics,
      subjects: (!vis || vis.showSubjectWiseMarks) ? (result.subjectBreakdown ?? null) : null,
      verificationUrl: verificationUrl ?? null,
      verificationNote: verificationUrl
        ? 'Scan the QR code to verify this result against the issuing organisation’s portal.'
        : 'This scorecard was generated server-side by ExamNexus from published result records.',
    });
    return { buffer, fileName: `Result_${safeTitle}_${safeId}.pdf` };
  }
  static async renderCandidateScorecardWorkbook(
    organisationName: string,
    candidateName: string,
    identifierLabel: string,
    identifierValue: string,
    result: CandidateResultView,
  ): Promise<{ buffer: Buffer; fileName: string }> {
    const wb = new ExcelJS.Workbook();
    wb.creator = 'ExamNexus';
    wb.created = new Date();

    const ws = wb.addWorksheet('Scorecard');
    ws.columns = [
      { header: 'Field', key: 'field', width: 30 },
      { header: 'Value', key: 'value', width: 45 },
    ];
    ws.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
    ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF2563EB' } };

    const vis = result.visibleFields;
    const rows: Array<[string, string | number]> = [
      ['Organisation', organisationName],
      ['Examination', result.examinationTitle],
      ['Candidate Name', candidateName],
      [identifierLabel, identifierValue],
      ['Result Status', result.status],
      ['Published At', result.publishedAt ? new Date(result.publishedAt).toISOString() : '—'],
    ];

    if (!vis || vis.showMarksObtained) {
      if (result.score !== null) rows.push(['Marks Obtained', result.score]);
    }
    if (!vis || vis.showTotalMarks) {
      if (result.totalMarks !== null) rows.push(['Total Marks', result.totalMarks]);
    }
    if ((!vis || vis.showPercentage) && result.percentage !== null && result.percentage !== undefined) {
      rows.push(['Percentage', `${result.percentage}%`]);
    }
    if ((!vis || vis.showGrade) && result.grade) {
      rows.push(['Grade', result.grade]);
    }
    if ((!vis || vis.showRank) && result.rank !== null && result.rank !== undefined) {
      rows.push(['Rank', `#${result.rank}`]);
    }
    if ((!vis || vis.showPassFailStatus) && result.passed !== null && result.passed !== undefined) {
      rows.push(['Outcome', result.passed ? 'PASSED' : 'FAILED']);
      if (result.passingMarks !== null) rows.push(['Passing Marks', result.passingMarks]);
    }

    for (const [field, value] of rows) {
      ws.addRow({ field, value });
    }

    if ((!vis || vis.showSubjectWiseMarks) && result.subjectBreakdown?.length) {
      const subjectSheet = wb.addWorksheet('Subject Breakdown');
      subjectSheet.columns = [
        { header: 'Subject / Section', key: 'subject', width: 28 },
        { header: 'Questions', key: 'questionCount', width: 14 },
        { header: 'Marks Obtained', key: 'marksObtained', width: 18 },
        { header: 'Total Marks', key: 'totalMarks', width: 15 },
        { header: 'Percentage (%)', key: 'percentage', width: 16 },
      ];
      subjectSheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
      subjectSheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF2563EB' } };
      for (const item of result.subjectBreakdown) {
        subjectSheet.addRow(item);
      }
    }

    if ((!vis || vis.showDetailedAnswers) && result.detailedAnswers?.length) {
      const detailSheet = wb.addWorksheet('Question Breakdown');
      const showCorrect = Boolean(vis?.showCorrectAnswers);
      detailSheet.columns = [
        { header: 'Subject', key: 'subject', width: 20 },
        { header: 'Question', key: 'prompt', width: 48 },
        { header: 'Type', key: 'type', width: 16 },
        { header: 'Submitted Answer', key: 'submittedAnswer', width: 26 },
        ...(showCorrect ? [{ header: 'Correct Answer', key: 'correctAnswer', width: 26 }] : []),
        { header: 'Marks Awarded', key: 'marksAwarded', width: 16 },
        { header: 'Max Marks', key: 'maxMarks', width: 14 },
      ];
      detailSheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
      detailSheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF2563EB' } };
      for (const item of result.detailedAnswers) {
        detailSheet.addRow({
          subject: item.subject ?? 'General',
          prompt: item.prompt,
          type: item.type,
          submittedAnswer: Array.isArray(item.submittedAnswer)
            ? item.submittedAnswer.join(', ')
            : String(item.submittedAnswer ?? '—'),
          ...(showCorrect
            ? {
                correctAnswer: Array.isArray(item.correctAnswer)
                  ? item.correctAnswer.join(', ')
                  : String(item.correctAnswer ?? '—'),
              }
            : {}),
          marksAwarded: item.marksAwarded ?? 0,
          maxMarks: item.maxMarks,
        });
      }
    }

    const arrayBuffer = await wb.xlsx.writeBuffer();
    const safeExam = result.examinationTitle.replace(/[^a-z0-9-_]+/gi, '_').slice(0, 40) || 'result';
    const safeId = identifierValue.replace(/[^a-z0-9-_]+/gi, '_').slice(0, 30) || 'candidate';
    return {
      buffer: Buffer.from(arrayBuffer),
      fileName: `${safeExam}-${safeId}-scorecard.xlsx`,
    };
  }
}
