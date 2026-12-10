import { randomBytes } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  GoneException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { Prisma, type ExaminationAccessLink } from '@prisma/client';
import {
  ERROR_CODES,
  PERMISSIONS,
  isStrongPassword,
  type AuthenticatedResult,
  type CandidateImportResult,
  type ExaminationAccessLinkStatus,
  type ExaminationAccessLinkView,
  type Principal,
  type PublicBulkEnrolmentInput,
  type PublicCandidateIdentity,
  type PublicExamAccessReadiness,
  type PublicExaminationLinkInfo,
  type PublicExaminationVerificationResponse,
  type PublicInstantEnrolmentInput,
  type PublicInstantEnrolmentResult,
  type StudentEnrolmentRequestInput,
  type StudentIssueNotificationInput,
  type StudentPortalRequestView,
  type StudentLoginIdentifier,
} from '@examnexus/shared';
import { PrismaService } from '../../database/prisma.service';
import { CryptoService } from '../../common/crypto/crypto.service';
import { AuditService } from '../../common/services/audit.service';
import { RateLimitService } from '../../common/services/rate-limit.service';
import { AuthService } from '../auth/auth.service';
import { SessionService } from '../auth/session.service';
import { ACCESS_TOKEN_TTL_SECONDS, TokenService } from '../auth/token.service';
import { OrganisationsService } from '../organisations/organisations.service';
import type { RequestWithContext } from '../../common/middleware/request-context.middleware';
import {
  computeExaminationLinkExpiry,
  extractCandidateIdentifierValue,
  isStudentLoginIdentifier,
  matchesCandidateResultIdentifier,
  normalizeStudentLoginConfig,
  resolveStudentIdentifierLabel,
} from './result-config';
import {
  deriveExaminationPassword,
  examinationLoginConfigHash,
  legacyExaminationStudentLoginConfig,
  normalizeExaminationStudentLoginConfig,
  preferredExaminationPasswordHash,
  passwordMatchesRule,
} from './student-login-config';

type AccessLinkWithExam = ExaminationAccessLink & {
  examination?: { title: string } | null;
};

type AccessLinkWithContext = Prisma.ExaminationAccessLinkGetPayload<{
  include: {
    organisation: {
      select: {
        id: true;
        name: true;
        slug: true;
        status: true;
        deletedAt: true;
        studentLoginConfig: true;
      };
    };
    examination: {
      select: {
        id: true;
        title: true;
        instructions: true;
        durationMinutes: true;
        startsAt: true;
        endsAt: true;
        totalMarks: true;
        maxAttempts: true;
        passingMarks: true;
        publishedAt: true;
        status: true;
        resultDisplayConfig: true;
        studentLoginConfig: true;
      };
    };
  };
}>;

interface VerificationOutcome {
  result: PublicExaminationVerificationResponse;
  refreshToken?: string;
}

const EMPTY_ORGANISATION_NAME = 'ExamNexus';

@Injectable()
export class ExaminationAccessLinksService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly crypto: CryptoService,
    private readonly rateLimit: RateLimitService,
    private readonly auth: AuthService,
    private readonly sessions: SessionService,
    private readonly tokens: TokenService,
    private readonly organisations: OrganisationsService,
  ) {}

  static computeRemainingDays(expiresAt: Date, nowMs = Date.now()): number {
    const diff = expiresAt.getTime() - nowMs;
    if (diff <= 0) return 0;
    return Math.ceil(diff / (24 * 60 * 60 * 1000));
  }

  static effectiveStatus(
    link: Pick<ExaminationAccessLink, 'status' | 'closedAt' | 'expiresAt'>,
    nowMs = Date.now(),
  ): ExaminationAccessLinkStatus {
    if (link.status === 'CLOSED' || link.closedAt) return 'CLOSED';
    if (link.status === 'EXPIRED' || nowMs >= link.expiresAt.getTime()) return 'EXPIRED';
    return 'ACTIVE';
  }

  toView(link: AccessLinkWithExam): ExaminationAccessLinkView {
    const nowMs = Date.now();
    const status = ExaminationAccessLinksService.effectiveStatus(link, nowMs);
    const identifierType = isStudentLoginIdentifier(link.identifierType)
      ? (link.identifierType as StudentLoginIdentifier)
      : 'EMAIL';
    return {
      id: link.id,
      tenantId: link.tenantId,
      examinationId: link.examinationId,
      examinationTitle: link.examination?.title,
      token: link.token,
      accessPath: `/exam-access/${link.token}`,
      identifierType,
      identifierLabel: resolveStudentIdentifierLabel(identifierType, link.identifierLabel),
      status,
      activatedAt: link.activatedAt.toISOString(),
      expiresAt: link.expiresAt.toISOString(),
      closedAt: link.closedAt?.toISOString() ?? null,
      accessCount: link.accessCount,
      lastAccessedAt: link.lastAccessedAt?.toISOString() ?? null,
      remainingDays:
        status === 'ACTIVE'
          ? ExaminationAccessLinksService.computeRemainingDays(link.expiresAt, nowMs)
          : 0,
      createdAt: link.createdAt.toISOString(),
    };
  }

  /**
   * Ensures an active examination-access link exists inside the publish
   * transaction. Any existing unclosed, non-expired link is preserved so a
   * re-publish never changes a URL that has already been shared.
   */
  async ensureActiveLinkForExamTx(
    tx: Prisma.TransactionClient,
    tenantId: string,
    examinationId: string,
    actorUserId: string | null | undefined,
    activatedAt = new Date(),
  ): Promise<ExaminationAccessLinkView | null> {
    const existing = await tx.examinationAccessLink.findFirst({
      where: {
        tenantId,
        examinationId,
        status: 'ACTIVE',
        closedAt: null,
        expiresAt: { gt: activatedAt },
      },
      include: { examination: { select: { title: true } } },
      orderBy: { createdAt: 'desc' },
    });
    if (existing) {
      return this.toView(existing);
    }

    const [org, exam] = await Promise.all([
      tx.organisation.findUnique({
        where: { id: tenantId },
        select: { studentLoginConfig: true },
      }),
      tx.examination.findUnique({
        where: { id: examinationId },
        select: { title: true, endsAt: true, studentLoginConfig: true },
      }),
    ]);
    const savedConfig = exam?.studentLoginConfig && typeof exam.studentLoginConfig === 'object' && !Array.isArray(exam.studentLoginConfig)
      ? exam.studentLoginConfig as Record<string, unknown>
      : null;
    const orgConfig = normalizeStudentLoginConfig(org?.studentLoginConfig);
    const identifierType = savedConfig && isStudentLoginIdentifier(savedConfig.identifierType)
      ? savedConfig.identifierType
      : orgConfig.primaryIdentifier;
    const expiresAt = computeExaminationLinkExpiry(activatedAt, exam?.endsAt ?? null);

    const created = await tx.examinationAccessLink.create({
      data: {
        tenantId,
        examinationId,
        token: randomBytes(24).toString('base64url'),
        identifierType,
        identifierLabel: typeof savedConfig?.identifierLabel === 'string'
          ? savedConfig.identifierLabel
          : resolveStudentIdentifierLabel(identifierType, null),
        status: 'ACTIVE',
        activatedAt,
        expiresAt,
        createdBy: actorUserId ?? null,
      },
      include: { examination: { select: { title: true } } },
    });
    return this.toView(created);
  }

  async regenerateLink(
    tenantId: string,
    examinationId: string,
    principal: Principal,
    request: RequestWithContext,
  ): Promise<ExaminationAccessLinkView> {
    const now = new Date();
    const created = await this.prisma.withTenant(tenantId, async (tx) => {
      const exam = await tx.examination.findUnique({ where: { id: examinationId } });
      if (!exam) {
        throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Examination not found' });
      }
      if (!exam.publishedAt && exam.status === 'DRAFT') {
        throw new BadRequestException({
          code: ERROR_CODES.VALIDATION_ERROR,
          message: 'Publish the examination before generating a student access link',
        });
      }

      await tx.examinationAccessLink.updateMany({
        where: { tenantId, examinationId, status: 'ACTIVE' },
        data: { status: 'CLOSED', closedAt: now, closedBy: principal.userId },
      });

      const org = await tx.organisation.findUnique({
        where: { id: tenantId },
        select: { studentLoginConfig: true },
      });
      const config = normalizeStudentLoginConfig(org?.studentLoginConfig);
      const savedConfig = exam.studentLoginConfig && typeof exam.studentLoginConfig === 'object' && !Array.isArray(exam.studentLoginConfig)
        ? exam.studentLoginConfig as Record<string, unknown>
        : null;
      const identifierType = savedConfig && isStudentLoginIdentifier(savedConfig.identifierType)
        ? savedConfig.identifierType
        : config.primaryIdentifier;

      return tx.examinationAccessLink.create({
        data: {
          tenantId,
          examinationId,
          token: randomBytes(24).toString('base64url'),
          identifierType,
          identifierLabel: typeof savedConfig?.identifierLabel === 'string'
            ? savedConfig.identifierLabel
            : resolveStudentIdentifierLabel(identifierType, null),
          status: 'ACTIVE',
          activatedAt: now,
          expiresAt: computeExaminationLinkExpiry(now, exam.endsAt),
          createdBy: principal.userId,
        },
        include: { examination: { select: { title: true } } },
      });
    });

    await this.audit.record({
      actorUserId: principal.userId,
      tenantId,
      action: 'examination_access_link.created',
      resourceType: 'examination_access_link',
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

  async list(tenantId: string, examinationId?: string): Promise<ExaminationAccessLinkView[]> {
    const rows = await this.prisma.withTenant(tenantId, (tx) =>
      tx.examinationAccessLink.findMany({
        where: { tenantId, ...(examinationId ? { examinationId } : {}) },
        include: { examination: { select: { title: true } } },
        orderBy: { createdAt: 'desc' },
        take: 200,
      }),
    );
    return rows.map((row) => this.toView(row));
  }

  // ---------------------------------------------------------------------------
  // Public examination-access portal
  // ---------------------------------------------------------------------------

  private async loadAndValidateActiveLink(token: string): Promise<AccessLinkWithContext> {
    const cleanToken = token.trim();
    if (!cleanToken) {
      throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Examination access link not found' });
    }

    const link = await this.prisma.withElevated((tx) =>
      tx.examinationAccessLink.findUnique({
        where: { token: cleanToken },
        include: {
          organisation: {
            select: {
              id: true,
              name: true,
              slug: true,
              status: true,
              deletedAt: true,
              studentLoginConfig: true,
            },
          },
          examination: {
            select: {
              id: true,
              title: true,
              instructions: true,
              durationMinutes: true,
              startsAt: true,
              endsAt: true,
              totalMarks: true,
              maxAttempts: true,
              passingMarks: true,
              publishedAt: true,
              status: true,
              resultDisplayConfig: true,
              studentLoginConfig: true,
            },
          },
        },
      }),
    );

    if (!link || link.organisation.deletedAt) {
      throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Examination access link not found' });
    }
    if (link.organisation.status !== 'APPROVED') {
      throw new ForbiddenException({
        code: ERROR_CODES.FORBIDDEN,
        message: 'Organisation examination portal is not currently active',
      });
    }
    if (link.status === 'CLOSED' || link.closedAt !== null) {
      throw new GoneException({
        code: 'EXAMINATION_LINK_CLOSED',
        message: 'This examination access link has been closed by the organisation.',
      });
    }
    const now = Date.now();
    if (link.status === 'EXPIRED' || now >= link.expiresAt.getTime()) {
      if (link.status === 'ACTIVE') {
        await this.prisma.withElevated((tx) =>
          tx.examinationAccessLink.update({
            where: { id: link.id },
            data: { status: 'EXPIRED' },
          }),
        );
      }
      throw new GoneException({
        code: 'EXAMINATION_LINK_EXPIRED',
        message: 'This examination access link has expired.',
      });
    }
    if (!link.examination.publishedAt || link.examination.status === 'DRAFT') {
      throw new NotFoundException({
        code: ERROR_CODES.NOT_FOUND,
        message: 'This examination is not available',
      });
    }
    if (link.examination.status === 'CANCELLED' || link.examination.status === 'ARCHIVED') {
      throw new GoneException({
        code: 'EXAMINATION_CLOSED',
        message: 'This examination is no longer available.',
      });
    }
    return link;
  }

  private resolveIdentifierType(link: AccessLinkWithContext): StudentLoginIdentifier {
    if (isStudentLoginIdentifier(link.identifierType)) {
      return link.identifierType as StudentLoginIdentifier;
    }
    return normalizeStudentLoginConfig(link.organisation.studentLoginConfig).primaryIdentifier;
  }

  private toPublicLinkInfo(link: AccessLinkWithContext): PublicExaminationLinkInfo {
    const identifierType = this.resolveIdentifierType(link);
    return {
      examinationId: link.examinationId,
      examinationTitle: link.examination.title,
      organisationId: link.tenantId,
      organisationName: link.organisation.name || EMPTY_ORGANISATION_NAME,
      organisationSlug: link.organisation.slug,
      identifierType,
      identifierLabel: resolveStudentIdentifierLabel(identifierType, link.identifierLabel),
      activatedAt: link.activatedAt.toISOString(),
      expiresAt: link.expiresAt.toISOString(),
      remainingDays: ExaminationAccessLinksService.computeRemainingDays(link.expiresAt),
      durationMinutes: link.examination.durationMinutes,
      startsAt: link.examination.startsAt?.toISOString() ?? null,
      endsAt: link.examination.endsAt?.toISOString() ?? null,
      passwordRequired: true,
    };
  }

  async getPublicLinkInfo(token: string): Promise<PublicExaminationLinkInfo> {
    const link = await this.loadAndValidateActiveLink(token);
    return this.toPublicLinkInfo(link);
  }

  private assertSelectedOrganisation(link: AccessLinkWithContext, organisationId: string): void {
    if (!organisationId || organisationId.trim() !== link.tenantId) {
      throw new NotFoundException({
        code: ERROR_CODES.NOT_FOUND,
        message: 'This examination access link is not available for the selected organisation.',
      });
    }
  }

  private buildCandidateLookupFilter(
    tenantId: string,
    identifierType: StudentLoginIdentifier,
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
      case 'CUSTOM_IDENTIFIER':
        return { tenantId, customIdentifier: value };
      default:
        return { tenantId, email: lower };
    }
  }

  private async findCandidate(
    tenantId: string,
    identifierType: StudentLoginIdentifier,
    identifier: string,
  ) {
    return this.prisma.withTenant(tenantId, async (tx) => {
      const rows = await tx.candidate.findMany({
        where: this.buildCandidateLookupFilter(tenantId, identifierType, identifier),
        take: 10,
      });
      return rows.find((candidate) => matchesCandidateResultIdentifier(candidate, identifierType, identifier)) ?? null;
    });
  }

  private toCandidateIdentity(
    candidate: {
      candidateCode: string;
      firstName: string;
      lastName: string;
      studentId: string | null;
      rollNumber: string | null;
      registrationNumber: string | null;
      username: string | null;
      email: string;
    },
    identifierType: StudentLoginIdentifier,
    identifier: string,
    customLabel?: unknown,
  ): PublicCandidateIdentity {
    return {
      candidateCode: candidate.candidateCode,
      name: `${candidate.firstName} ${candidate.lastName}`.trim() || candidate.candidateCode,
      matchedIdentifierLabel: resolveStudentIdentifierLabel(
        identifierType,
        typeof customLabel === 'string' ? customLabel : null,
      ),
      matchedIdentifierValue:
        extractCandidateIdentifierValue(candidate, identifierType) ?? identifier.trim(),
    };
  }

  private toReadiness(link: AccessLinkWithContext, passwordChangeRequired: boolean): PublicExamAccessReadiness {
    return {
      examinationId: link.examinationId,
      examinationTitle: link.examination.title,
      instructions: link.examination.instructions ?? null,
      durationMinutes: link.examination.durationMinutes,
      startsAt: link.examination.startsAt?.toISOString() ?? null,
      endsAt: link.examination.endsAt?.toISOString() ?? null,
      totalMarks: link.examination.totalMarks,
      maxAttempts: link.examination.maxAttempts,
      passingMarks: link.examination.passingMarks,
      passwordChangeRequired,
    };
  }

  /**
   * Verifies the organisation, student identifier, portal password, enrolment
   * and eligibility before issuing a normal candidate session. The examination
   * instructions are only returned by a READY response.
   */
  async verifyPublicAccess(
    token: string,
    input: { organisationId: string; identifier: string; password: string },
    request: RequestWithContext,
  ): Promise<VerificationOutcome> {
    const identifier = input.identifier?.trim() ?? '';
    const password = input.password ?? '';
    if (!identifier) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Please enter your student identifier',
      });
    }
    if (!password) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Please enter your password',
      });
    }

    await this.rateLimit.consume(
      'exam-access-verify',
      `${request.ip ?? 'unknown'}:${token.slice(0, 16)}`,
      30,
      600,
    );

    const link = await this.loadAndValidateActiveLink(token);
    this.assertSelectedOrganisation(link, input.organisationId);
    const identifierType = this.resolveIdentifierType(link);

    const candidate = await this.findCandidate(link.tenantId, identifierType, identifier);
    if (!candidate) {
      return {
        result: { status: 'ENROLMENT_REQUIRED', reason: 'STUDENT_NOT_FOUND', candidate: null },
      };
    }
    const identity = this.toCandidateIdentity(
      candidate,
      identifierType,
      identifier,
      link.examination.studentLoginConfig,
    );

    if (!candidate.userId) {
      return {
        result: { status: 'ENROLMENT_REQUIRED', reason: 'NOT_ENROLLED' },
      };
    }
    return this.completePublicVerification(
      link,
      candidate,
      identifierType,
      identity,
      password,
      request,
    );
  }

    async createStudentEnrolmentRequest(
      token: string,
      input: StudentEnrolmentRequestInput,
      request: RequestWithContext,
    ): Promise<{ id: string; status: 'OPEN' }> {
      const identifier = input.identifier.trim();
      const firstName = input.candidate.firstName.trim();
      const lastName = input.candidate.lastName.trim();
      if (!identifier || !firstName || !lastName) {
        throw new BadRequestException({
          code: ERROR_CODES.VALIDATION_ERROR,
          message: 'Your identifier, first name, and last name are required.',
        });
      }

      await this.rateLimit.consume(
        'exam-access-enrolment-request',
        `${request.ip ?? 'unknown'}:${token.slice(0, 16)}`,
        5,
        900,
      );
      const link = await this.loadAndValidateActiveLink(token);
      this.assertSelectedOrganisation(link, input.organisationId);
      const identifierType = this.resolveIdentifierType(link);
      const existingCandidate = await this.findCandidate(link.tenantId, identifierType, identifier);
      const candidateDetails = {
        identifier,
        identifierType,
        firstName,
        lastName,
        email:
          identifierType === 'EMAIL'
            ? identifier.toLowerCase()
            : input.candidate.email?.trim().toLowerCase() || null,
        candidateCode:
          identifierType === 'CANDIDATE_CODE'
            ? identifier
            : input.candidate.candidateCode?.trim() || null,
        studentId:
          identifierType === 'STUDENT_ID'
            ? identifier
            : input.candidate.studentId?.trim() || null,
        rollNumber:
          identifierType === 'ROLL_NUMBER'
            ? identifier
            : input.candidate.rollNumber?.trim() || null,
        registrationNumber:
          identifierType === 'REGISTRATION_NUMBER'
            ? identifier
            : input.candidate.registrationNumber?.trim() || null,
        username:
          identifierType === 'USERNAME'
            ? identifier.toLowerCase()
            : input.candidate.username?.trim().toLowerCase() || null,
        customIdentifier:
          identifierType === 'CUSTOM_IDENTIFIER'
            ? identifier
            : input.candidate.customIdentifier?.trim() || null,
        phone: input.candidate.phone?.trim() || null,
      };
      const row = await this.prisma.withTenant(link.tenantId, (tx) =>
        tx.studentPortalRequest.create({
          data: {
            tenantId: link.tenantId,
            examinationId: link.examinationId,
            examinationTitle: link.examination.title,
            candidateId: existingCandidate?.id ?? null,
            requestType: 'ENROLMENT',
            severity: 'MODERATE',
            candidateName: `${firstName} ${lastName}`.trim(),
            rollNumber: candidateDetails.rollNumber,
            studentDetails: candidateDetails as Prisma.InputJsonValue,
          },
          select: { id: true },
        }),
      );
      await this.audit.record({
        tenantId: link.tenantId,
        action: 'student_portal.enrolment_requested',
        resourceType: 'student_portal_request',
        resourceId: row.id,
        newValues: {
          examinationId: link.examinationId,
          candidateId: existingCandidate?.id ?? null,
        },
        request,
      });
      return { id: row.id, status: 'OPEN' };
    }

    async createStudentIssueNotification(
      token: string,
      input: StudentIssueNotificationInput,
      request: RequestWithContext,
    ): Promise<{ id: string; status: 'OPEN' }> {
      const candidateName = input.name.trim();
      const rollNumber = input.rollNumber.trim();
      const query = input.query.trim();
      if (!candidateName || !rollNumber || !query) {
        throw new BadRequestException({
          code: ERROR_CODES.VALIDATION_ERROR,
          message: 'Your name, Roll Number, and query are required.',
        });
      }

      await this.rateLimit.consume(
        'exam-access-student-notification',
        `${request.ip ?? 'unknown'}:${token.slice(0, 16)}`,
        5,
        900,
      );
      const link = await this.loadAndValidateActiveLink(token);
      this.assertSelectedOrganisation(link, input.organisationId);
      const candidate = await this.findCandidate(link.tenantId, 'ROLL_NUMBER', rollNumber);
      const row = await this.prisma.withTenant(link.tenantId, (tx) =>
        tx.studentPortalRequest.create({
          data: {
            tenantId: link.tenantId,
            examinationId: link.examinationId,
            examinationTitle: link.examination.title,
            candidateId: candidate?.id ?? null,
            requestType: 'ISSUE',
            severity: 'HIGH',
            candidateName,
            rollNumber,
            query,
          },
          select: { id: true },
        }),
      );
      await this.audit.record({
        tenantId: link.tenantId,
        action: 'student_portal.issue_reported',
        resourceType: 'student_portal_request',
        resourceId: row.id,
        newValues: { examinationId: link.examinationId, candidateId: candidate?.id ?? null },
        request,
      });
      return { id: row.id, status: 'OPEN' };
    }

    async listStudentPortalRequests(tenantId: string): Promise<StudentPortalRequestView[]> {
      return this.prisma.withTenant(tenantId, async (tx) => {
        const rows = await tx.studentPortalRequest.findMany({
          orderBy: [{ status: 'desc' }, { createdAt: 'desc' }],
        });
        return rows.map((row) => ({
          id: row.id,
          requestType: row.requestType as StudentPortalRequestView['requestType'],
          severity: row.severity as StudentPortalRequestView['severity'],
          examinationId: row.examinationId,
          examinationTitle: row.examinationTitle,
          candidateId: row.candidateId,
          candidateName: row.candidateName,
          rollNumber: row.rollNumber,
          studentDetails:
            row.studentDetails && typeof row.studentDetails === 'object' && !Array.isArray(row.studentDetails)
              ? Object.fromEntries(
                  Object.entries(row.studentDetails).filter(
                    ([, value]) => typeof value === 'string',
                  ),
                ) as Record<string, string>
              : null,
          query: row.query,
          status: row.status as StudentPortalRequestView['status'],
          handledAt: row.handledAt?.toISOString() ?? null,
          createdAt: row.createdAt.toISOString(),
        }));
      });
    }

    async handleStudentPortalRequest(
      tenantId: string,
      requestId: string,
      principal: Principal,
      request: RequestWithContext,
    ): Promise<{ id: string; status: 'HANDLED'; handledAt: string }> {
      const updated = await this.prisma.withTenant(tenantId, async (tx) => {
        const existing = await tx.studentPortalRequest.findUnique({ where: { id: requestId } });
        if (!existing) {
          throw new NotFoundException({
            code: ERROR_CODES.NOT_FOUND,
            message: 'Student notification not found',
          });
        }
        if (existing.status === 'HANDLED' && existing.handledAt) {
          return existing;
        }
        return tx.studentPortalRequest.update({
          where: { id: requestId },
          data: { status: 'HANDLED', handledAt: new Date(), handledBy: principal.userId },
        });
      });
      await this.audit.record({
        actorUserId: principal.userId,
        actorEmail: principal.email,
        tenantId,
        action: 'student_portal.request_handled',
        resourceType: 'student_portal_request',
        resourceId: requestId,
        request,
      });
      return {
        id: updated.id,
        status: 'HANDLED',
        handledAt: updated.handledAt!.toISOString(),
      };
    }

  private async completePublicVerification(
    link: AccessLinkWithContext,
    candidate: Prisma.CandidateGetPayload<Record<string, never>>,
    identifierType: StudentLoginIdentifier,
    identity: PublicCandidateIdentity,
    password: string,
    request: RequestWithContext,
  ): Promise<VerificationOutcome> {
    const assignment = await this.prisma.withTenant(link.tenantId, (tx) =>
      tx.candidateExamination.findUnique({
        where: {
          candidateId_examinationId: {
            candidateId: candidate.id,
            examinationId: link.examinationId,
          },
        },
      }),
    );
    if (!assignment || !assignment.eligible) {
      return {
        result: { status: 'ENROLMENT_REQUIRED', reason: 'NOT_ENROLLED' },
      };
    }

    const user = await this.prisma.withElevated((tx) =>
      tx.user.findFirst({
        where: { id: candidate.userId!, deletedAt: null },
        include: { memberships: true, mfaMethods: true },
      }),
    );
    if (!user || user.status !== 'ACTIVE') {
      throw new ForbiddenException({
        code: ERROR_CODES.FORBIDDEN,
        message: 'The student portal account is not active. Contact your organisation.',
      });
    }
    const membership = user.memberships.find(
      (item) => item.tenantId === link.tenantId && item.status === 'ACTIVE',
    );
    if (!membership) {
      throw new ForbiddenException({
        code: ERROR_CODES.FORBIDDEN,
        message: 'The student is not an active member of the selected organisation.',
      });
    }
    if (user.mfaMethods.some((method) => method.enabled && method.type === 'TOTP')) {
      throw new ForbiddenException({
        code: ERROR_CODES.FORBIDDEN,
        message: 'This account has multi-factor authentication enabled. Sign in through the normal student portal.',
      });
    }

    const loginConfig = link.examination.studentLoginConfig
      ? normalizeExaminationStudentLoginConfig(link.examination.studentLoginConfig)
      : legacyExaminationStudentLoginConfig(identifierType, link.identifierLabel);
    const configHash = examinationLoginConfigHash(loginConfig);
    let credential = await this.prisma.withTenant(link.tenantId, async (tx) => {
      const current = await tx.examinationCandidateCredential.findUnique({
        where: { candidateId_examinationId: { candidateId: candidate.id, examinationId: link.examinationId } },
      });
      if (current?.configHash === configHash) return current;
      const derivedMode =
        loginConfig.passwordMode === 'PREFIX_IDENTIFIER' || loginConfig.passwordMode === 'CUSTOM_PATTERN';
      const passwordHash = derivedMode
        ? await this.crypto.hashSecret(deriveExaminationPassword(candidate, loginConfig))
        : null;
      return tx.examinationCandidateCredential.upsert({
        where: { candidateId_examinationId: { candidateId: candidate.id, examinationId: link.examinationId } },
        create: {
          tenantId: link.tenantId,
          candidateId: candidate.id,
          examinationId: link.examinationId,
          passwordHash,
          configHash,
          requirePasswordChange: loginConfig.requirePasswordChangeOnFirstLogin,
        },
        update: {
          passwordHash,
          configHash,
          requirePasswordChange: loginConfig.requirePasswordChangeOnFirstLogin,
        },
      });
    });
    const derivedMode =
      loginConfig.passwordMode === 'PREFIX_IDENTIFIER' || loginConfig.passwordMode === 'CUSTOM_PATTERN';
    if (
      credential.requirePasswordChange &&
      !user.mustChangePassword &&
      user.passwordHash &&
      await this.crypto.verifySecret(user.passwordHash, password)
    ) {
      credential = await this.prisma.withTenant(link.tenantId, (tx) =>
        tx.examinationCandidateCredential.update({
          where: { candidateId_examinationId: { candidateId: candidate.id, examinationId: link.examinationId } },
          data: {
            passwordHash: derivedMode ? user.passwordHash : null,
            requirePasswordChange: false,
            passwordOverride: derivedMode,
          },
        }),
      );
    }
    const expectedHash = preferredExaminationPasswordHash(loginConfig, credential, user.passwordHash);
    const passwordValid = expectedHash ? await this.crypto.verifySecret(expectedHash, password) : false;
    const customRuleValid =
      loginConfig.passwordMode !== 'CUSTOM_RULE' || passwordMatchesRule(password, loginConfig.passwordRule);
    if (!passwordValid || !customRuleValid) {
      throw new UnauthorizedException({
        code: ERROR_CODES.UNAUTHENTICATED,
        message: 'Invalid student identifier or password',
      });
    }

    const session = await this.sessions.create(user.id, link.tenantId, 'PASSWORD', request, {
      transaction: false,
    });
    const accessToken = this.tokens.signAccess({
      userId: user.id,
      sessionId: session.session.id,
      tenantId: link.tenantId,
      authMethod: 'PASSWORD',
    });
    const userView = await this.auth.userView(user.id);

    await this.prisma.withElevated((tx) =>
      tx.examinationAccessLink.update({
        where: { id: link.id },
        data: { accessCount: { increment: 1 }, lastAccessedAt: new Date() },
      }),
    );

    const authenticated: AuthenticatedResult = {
      status: 'AUTHENTICATED',
      accessToken,
      expiresIn: ACCESS_TOKEN_TTL_SECONDS,
      user: userView,
    };

    return {
      result: {
        status: 'READY',
        session: authenticated,
        exam: this.toReadiness(link, credential.requirePasswordChange || user.mustChangePassword),
        candidate: identity,
      },
      refreshToken: session.token,
    };
  }

  /**
   * Authenticates an organisation administrator for instant enrolment. The
   * account must hold an active membership in the link's organisation and the
   * ORG_CANDIDATES_MANAGE permission; no platform-wide authority is accepted.
   */
  private async authenticateOrganisationAdmin(
    tenantId: string,
    email: string,
    password: string,
    request: RequestWithContext,
  ): Promise<Principal> {
    const normalizedEmail = email?.trim().toLowerCase() ?? '';
    if (!normalizedEmail || !password) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Organisation administrator email and password are required',
      });
    }
    await this.rateLimit.consume(
      'exam-access-admin',
      `${request.ip ?? 'unknown'}:${normalizedEmail}`,
      10,
      900,
    );

    const user = await this.prisma.withElevated((tx) =>
      tx.user.findFirst({
        where: { email: normalizedEmail, deletedAt: null },
        include: { memberships: true, profile: true },
      }),
    );
    if (
      !user ||
      user.status !== 'ACTIVE' ||
      !user.passwordHash ||
      (user.lockedUntil && user.lockedUntil.getTime() > Date.now())
    ) {
      throw new UnauthorizedException({
        code: ERROR_CODES.UNAUTHENTICATED,
        message: 'Organisation administrator credentials are invalid',
      });
    }
    const membership = user.memberships.find(
      (item) => item.tenantId === tenantId && item.status === 'ACTIVE',
    );
    if (!membership) {
      throw new ForbiddenException({
        code: ERROR_CODES.FORBIDDEN,
        message: 'This account cannot manage candidates for the selected organisation.',
      });
    }
    const passwordValid = await this.crypto.verifySecret(user.passwordHash, password);
    if (!passwordValid) {
      throw new UnauthorizedException({
        code: ERROR_CODES.UNAUTHENTICATED,
        message: 'Organisation administrator credentials are invalid',
      });
    }

    const assignments = await this.prisma.withElevated((tx) =>
      tx.userRole.findMany({
        where: { tenantId, userId: user.id },
        include: {
          role: { include: { permissions: { include: { permission: true } } } },
        },
      }),
    );
    const permissions = [
      ...new Set(
        assignments
          .flatMap((assignment) => assignment.role.permissions.map((link) => link.permission.key))
          .filter((key) => key.startsWith('org.')),
      ),
    ];
    if (!permissions.includes(PERMISSIONS.ORG_CANDIDATES_MANAGE)) {
      throw new ForbiddenException({
        code: ERROR_CODES.FORBIDDEN,
        message: 'This account does not have permission to manage candidates.',
      });
    }

    return {
      userId: user.id,
      email: user.email,
      tenantId,
      globalRoles: [],
      tenantRoles: assignments.map((assignment) => assignment.role.name),
      permissions,
      sessionId: null,
      authMethod: 'PASSWORD',
      stepUpVerifiedAt: null,
    };
  }

  private resolveCandidateFields(
    identifierType: StudentLoginIdentifier,
    identifier: string,
    details: PublicInstantEnrolmentInput['candidate'],
  ): {
    candidateCode: string;
    studentId: string | null;
    rollNumber: string | null;
    registrationNumber: string | null;
    username: string | null;
    email: string;
    firstName: string;
    lastName: string;
    phone: string | null;
    customIdentifier: string | null;
  } {
    const value = identifier.trim();
    const lower = value.toLowerCase();
    const firstName = details.firstName?.trim() ?? '';
    const lastName = details.lastName?.trim() ?? '';
    if (!firstName || !lastName) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Student first name and last name are required',
      });
    }

    const pick = (provided: string | undefined, fallback: string | null): string | null => {
      const trimmed = provided?.trim() || null;
      if (trimmed && fallback && trimmed.toLowerCase() !== fallback.toLowerCase()) {
        throw new BadRequestException({
          code: ERROR_CODES.VALIDATION_ERROR,
          message: 'The provided candidate details do not match the entered identifier',
        });
      }
      return trimmed ?? fallback;
    };

    const studentId = identifierType === 'STUDENT_ID' ? value : (details.studentId?.trim() || null);
    const rollNumber = identifierType === 'ROLL_NUMBER' ? value : (details.rollNumber?.trim() || null);
    const registrationNumber =
      identifierType === 'REGISTRATION_NUMBER'
        ? value
        : (details.registrationNumber?.trim() || null);
    const username =
      identifierType === 'USERNAME'
        ? lower
        : (pick(details.username, null)?.toLowerCase() ?? null);
    const email =
      identifierType === 'EMAIL'
        ? lower
        : (details.email?.trim().toLowerCase() || null);
    const candidateCode =
      identifierType === 'CANDIDATE_CODE'
        ? value
        : (details.candidateCode?.trim() || null);

    if (!candidateCode) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'A candidate code is required to create the student record',
      });
    }
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'A valid email address is required to create the student record',
      });
    }
    if (candidateCode.length > 80 || email.length > 320) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Candidate code or email is too long',
      });
    }

    return {
      candidateCode,
      studentId,
      rollNumber,
      registrationNumber,
      username,
      email,
      firstName,
      lastName,
      phone: details.phone?.trim() || null,
      customIdentifier:
        identifierType === 'CUSTOM_IDENTIFIER'
          ? value
          : details.customIdentifier?.trim() || null,
    };
  }

  /**
   * Instant enrolment: after the organisation administrator authenticates,
   * creates/links the candidate to the examination and provisions the student
   * portal account with the student-supplied password. Duplicate candidate
   * rows are prevented by identifier lookup plus database unique constraints.
   */
  async instantEnrolment(
    token: string,
    input: PublicInstantEnrolmentInput,
    request: RequestWithContext,
  ): Promise<PublicInstantEnrolmentResult> {
    const identifier = input.identifier?.trim() ?? '';
    const password = input.password ?? '';
    if (!identifier || !password) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Student identifier and password are required',
      });
    }

    await this.rateLimit.consume(
      'exam-access-enrol',
      `${request.ip ?? 'unknown'}:${token.slice(0, 16)}`,
      10,
      900,
    );

    const link = await this.loadAndValidateActiveLink(token);
    this.assertSelectedOrganisation(link, input.organisationId);
    await this.authenticateOrganisationAdmin(
      link.tenantId,
      input.adminEmail,
      input.adminPassword,
      request,
    );

    const identifierType = this.resolveIdentifierType(link);
    const existing = await this.findCandidate(link.tenantId, identifierType, identifier);

    if (existing) {
      if (existing.userId) {
        const user = await this.prisma.withElevated((tx) =>
          tx.user.findFirst({
            where: { id: existing.userId!, deletedAt: null },
            select: { id: true, status: true, passwordHash: true },
          }),
        );
        if (!user || user.status !== 'ACTIVE' || !user.passwordHash) {
          throw new ForbiddenException({
            code: ERROR_CODES.FORBIDDEN,
            message: 'The existing student portal account is not active.',
          });
        }
        const passwordValid = await this.crypto.verifySecret(user.passwordHash, password);
        if (!passwordValid) {
          throw new UnauthorizedException({
            code: ERROR_CODES.UNAUTHENTICATED,
            message: 'The password does not match the existing student portal account.',
          });
        }
      }

      await this.prisma.withTenant(link.tenantId, (tx) =>
        this.linkCandidateToExamTx(tx, link, existing.id),
      );

      let portalCredentialCreated = false;
      if (!existing.userId) {
        if (!isStrongPassword(password)) {
          throw new BadRequestException({
            code: ERROR_CODES.VALIDATION_ERROR,
            message: 'Choose a password of at least 12 characters with upper, lower and numeric characters.',
          });
        }
        await this.provisionPortalAccount(link, existing, password, request);
        portalCredentialCreated = true;
      }

      return {
        status: 'ENROLLED',
        candidateId: existing.id,
        candidateCode: existing.candidateCode,
        portalCredentialCreated,
      };
    }

    const fields = this.resolveCandidateFields(identifierType, identifier, input.candidate);
    if (!isStrongPassword(password)) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Choose a password of at least 12 characters with upper, lower and numeric characters.',
      });
    }

    const created = await this.prisma.withTenant(link.tenantId, async (tx) => {
      const conflict = await tx.candidate.findFirst({
        where: {
          tenantId: link.tenantId,
          OR: [{ candidateCode: fields.candidateCode }, { email: fields.email }],
        },
        select: { id: true },
      });
      if (conflict) {
        throw new ConflictException({
          code: ERROR_CODES.CONFLICT,
          message: 'A student with this candidate code or email already exists.',
        });
      }
      const row = await tx.candidate.create({
        data: {
          tenantId: link.tenantId,
          candidateCode: fields.candidateCode,
          studentId: fields.studentId,
          rollNumber: fields.rollNumber,
          registrationNumber: fields.registrationNumber,
          username: fields.username,
          customIdentifier: fields.customIdentifier,
          firstName: fields.firstName,
          lastName: fields.lastName,
          email: fields.email,
          phone: fields.phone,
        },
      });
      await this.linkCandidateToExamTx(tx, link, row.id);
      return row;
    });

    try {
      await this.provisionPortalAccount(link, created, password, request);
    } catch (error) {
      // The candidate and eligibility rows are valid even when credentials
      // fail; a retry reuses the existing candidate instead of duplicating it.
      throw error;
    }

    return {
      status: 'ENROLLED',
      candidateId: created.id,
      candidateCode: created.candidateCode,
      portalCredentialCreated: true,
    };
  }

  private async linkCandidateToExamTx(
    tx: Prisma.TransactionClient,
    link: AccessLinkWithContext,
    candidateId: string,
  ): Promise<void> {
    const windowStartAt = link.examination.startsAt ?? new Date();
    const windowEndAt = link.examination.endsAt ?? null;
    await tx.candidateExamination.upsert({
      where: {
        candidateId_examinationId: {
          candidateId,
          examinationId: link.examinationId,
        },
      },
      create: {
        tenantId: link.tenantId,
        candidateId,
        examinationId: link.examinationId,
        eligible: true,
        eligibleAt: new Date(),
        windowStartAt,
        windowEndAt,
      },
      update: {
        eligible: true,
        eligibleAt: new Date(),
        windowStartAt,
        windowEndAt,
      },
    });
  }

  private async provisionPortalAccount(
    link: AccessLinkWithContext,
    candidate: { id: string; email: string; username: string | null; firstName: string; lastName: string },
    password: string,
    request: RequestWithContext,
  ): Promise<void> {
    await this.organisations.provisionCandidatePortalCredentials({
      tenantId: link.tenantId,
      candidateId: candidate.id,
      email: candidate.email,
      username: candidate.username,
      firstName: candidate.firstName,
      lastName: candidate.lastName,
      manualPassword: password,
      sendEmail: false,
      request,
    });
  }

  /**
   * Bulk enrolment reuses the existing candidate spreadsheet importer: the
   * organisation administrator is authenticated, the examination is forced to
   * this link's examination, and credentials are generated for every row.
   */
  async bulkEnrolment(
    token: string,
    input: PublicBulkEnrolmentInput,
    request: RequestWithContext,
  ): Promise<CandidateImportResult> {
    await this.rateLimit.consume(
      'exam-access-bulk',
      `${request.ip ?? 'unknown'}:${token.slice(0, 16)}`,
      5,
      900,
    );

    const link = await this.loadAndValidateActiveLink(token);
    this.assertSelectedOrganisation(link, input.organisationId);
    const principal = await this.authenticateOrganisationAdmin(
      link.tenantId,
      input.adminEmail,
      input.adminPassword,
      request,
    );

    return this.organisations.importCandidates(
      link.tenantId,
      {
        fileName: input.fileName,
        contentBase64: input.contentBase64,
        mapping: input.mapping,
        duplicateStrategy: input.duplicateStrategy ?? 'SKIP',
        examinationIds: [link.examinationId],
        generateCredentials: true,
        ...(input.manualPassword
          ? { passwordMode: 'MANUAL' as const, manualPassword: input.manualPassword }
          : {}),
        sendEmail: input.sendEmail ?? true,
      },
      principal,
      request,
    );
  }
}
