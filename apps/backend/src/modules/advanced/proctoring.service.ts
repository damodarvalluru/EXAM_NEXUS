import { createHash } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  AlertSeverity,
  Prisma,
  type ExamSession,
  type RiskAssessment,
  type ExaminationSecurityEvent,
} from '@prisma/client';
import {
  ERROR_CODES,
  PERMISSIONS,
  PROCTOR_EVENT_TYPES,
  type Principal,
  type ProctorAttemptView,
  type ProctorEventDto,
  type ProctorSessionView,
  type RegisterProctorSessionDto,
  type ReviewRiskDto,
  type RiskAssessmentView,
  type SecurityEventView,
} from '@examnexus/shared';
import { PrismaService } from '../../database/prisma.service';
import { AuditService } from '../../common/services/audit.service';
import type { RequestWithContext } from '../../common/middleware/request-context.middleware';
import {
  assessRisk,
  defaultEventWeight,
  parseThresholds,
} from './risk-engine';
import type { InvestigateEventDto, RotateSessionTokenDto } from './dto';
import { issueProctorToken, verifyProctorToken } from './proctor-token';

export interface ProctorEventIngestView {
  event: SecurityEventView;
  assessment: RiskAssessmentView;
}

const EVENT_CATEGORY: Record<string, string> = {
  TAB_HIDDEN: 'FOCUS_LOSS',
  WINDOW_BLUR: 'FOCUS_LOSS',
  FULLSCREEN_EXIT: 'FOCUS_LOSS',
  DISCONNECTED: 'CONNECTIVITY',
  RECONNECTED: 'CONNECTIVITY',
  REPEATED_RECONNECT: 'CONNECTIVITY',
  SCREEN_CAPTURE_SIGNAL: 'CAPTURE',
  MULTIPLE_SESSION: 'IDENTITY',
  SESSION_TOKEN_MISMATCH: 'IDENTITY',
  DEVICE_CHANGE: 'IDENTITY',
  CLOCK_SKEW: 'INTEGRITY',
  SUSPICIOUS_INTERACTION: 'INTERACTION',
};

const EVENT_SEVERITY: Record<string, AlertSeverity> = {
  TAB_HIDDEN: 'LOW',
  WINDOW_BLUR: 'LOW',
  FULLSCREEN_EXIT: 'MEDIUM',
  DISCONNECTED: 'INFO',
  RECONNECTED: 'INFO',
  REPEATED_RECONNECT: 'HIGH',
  SCREEN_CAPTURE_SIGNAL: 'HIGH',
  MULTIPLE_SESSION: 'CRITICAL',
  SESSION_TOKEN_MISMATCH: 'CRITICAL',
  CLOCK_SKEW: 'MEDIUM',
  DEVICE_CHANGE: 'HIGH',
  SUSPICIOUS_INTERACTION: 'MEDIUM',
};

const REVIEW_PERMISSION = 'org.proctoring.read';

/** Browser events are advisory signals for human review, never proof of misconduct. */
@Injectable()
export class ProctoringService {
  private readonly tokenSecret: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    config: ConfigService,
  ) {
    this.tokenSecret = config.getOrThrow<string>('security.encryptionMasterKey');
  }

  /** Called by the candidate client with its short-lived session token. */
  async registerSession(
    tenantId: string,
    dto: RegisterProctorSessionDto,
    principal: Principal,
    request: RequestWithContext,
  ): Promise<ProctorSessionView> {
    return this.prisma.withTenant(tenantId, async (tx) => {
      const attempt = await this.ownedAttempt(tx, tenantId, dto.attemptId, principal);
      if (attempt.status !== 'IN_PROGRESS') {
        throw new BadRequestException({ code: ERROR_CODES.VALIDATION_ERROR, message: 'Only an in-progress attempt can register a session' });
      }
      let device = await tx.deviceRegistration.findFirst({ where: { tenantId, deviceId: dto.deviceId } });
      if (!device) {
        device = await tx.deviceRegistration.create({
          data: {
            tenantId,
            deviceId: dto.deviceId,
            userId: null,
            candidateId: attempt.candidateId,
            platform: dto.platform ?? null,
            model: dto.model ?? null,
            osVersion: dto.osVersion ?? null,
            clientVersion: dto.clientVersion ?? null,
            integrityStatus: dto.integrityAttestation ? 'ATTESTED' : 'UNKNOWN',
            lastSeenAt: new Date(),
          },
        });
      } else {
        await tx.deviceRegistration.update({
          where: { id: device.id },
          data: { lastSeenAt: new Date(), integrityStatus: dto.integrityAttestation ? 'ATTESTED' : device.integrityStatus },
        });
      }

      const securityProfile = attempt.examination.securityPolicy?.profile ?? 'STANDARD_BROWSER';
      const existing = await tx.examSession.findUnique({ where: { attemptId: attempt.id } });
      if (existing?.terminatedAt) {
        throw new BadRequestException({
          code: ERROR_CODES.VALIDATION_ERROR,
          message: 'A terminated exam session cannot be revived',
        });
      }
      // A second browser/tab taking over the attempt is recorded as an
      // advisory identity signal for faculty review, never as proof of misconduct.
      if (existing && existing.deviceId !== device.id) {
        const duplicate = await tx.examinationSecurityEvent.create({
          data: {
            tenantId,
            attemptId: attempt.id,
            eventType: 'MULTIPLE_SESSION',
            category: EVENT_CATEGORY.MULTIPLE_SESSION,
            severity: EVENT_SEVERITY.MULTIPLE_SESSION,
            riskWeight: defaultEventWeight('MULTIPLE_SESSION'),
            evidence: {
              reason: 'new_device_registration',
              previousDeviceId: existing.deviceId,
              deviceId: device.deviceId,
            } as Prisma.InputJsonValue,
          },
        });
        await this.recompute(tx, tenantId, attempt.id, null);
        await this.audit.record({
          actorUserId: principal.userId,
          tenantId,
          action: 'proctoring.multiple_session',
          resourceType: 'security_event',
          resourceId: duplicate.id,
          newValues: { attemptId: attempt.id, deviceId: device.deviceId },
          request,
        });
      }
      // The server always issues the token. A client-chosen value would make
      // the "short-lived session token" claim meaningless.
      const { token, expiresAt } = issueProctorToken(this.tokenSecret, tenantId, attempt.id);
      const sessionTokenHash = this.hashSessionToken(tenantId, token);
      const session = existing
        ? await tx.examSession.update({
            where: { attemptId: attempt.id },
            data: {
              deviceId: device.id,
              sessionTokenHash,
              securityProfile,
              secureClientVersion: dto.clientVersion ?? null,
              heartbeatAt: new Date(),
              disconnectedAt: null,
            },
          })
        : await tx.examSession.create({
            data: {
              tenantId,
              attemptId: attempt.id,
              deviceId: device.id,
              sessionTokenHash,
              securityProfile,
              secureClientVersion: dto.clientVersion ?? null,
              heartbeatAt: new Date(),
            },
          });
      await this.audit.record({
        actorUserId: principal.userId,
        tenantId,
        action: 'proctoring.session_registered',
        resourceType: 'attempt',
        resourceId: attempt.id,
        newValues: { sessionId: session.id, deviceId: device.deviceId, securityProfile, expiresAt: expiresAt.toISOString() },
        request,
      });
      return this.toSessionView(session, device.deviceId, token, expiresAt);
    });
  }

  /** Rotate an expiring token without reviving a terminated session. */
  async rotateSessionToken(
    tenantId: string,
    attemptId: string,
    dto: RotateSessionTokenDto,
    principal: Principal,
    request: RequestWithContext,
  ): Promise<ProctorSessionView> {
    return this.prisma.withTenant(tenantId, async (tx) => {
      const attempt = await this.ownedAttempt(tx, tenantId, attemptId, principal);
      const session = await tx.examSession.findUnique({ where: { attemptId } });
      if (!session || session.terminatedAt) {
        throw new BadRequestException({
          code: ERROR_CODES.VALIDATION_ERROR,
          message: 'No active session is available for token rotation',
        });
      }
      if (
        !verifyProctorToken(this.tokenSecret, tenantId, attemptId, dto.sessionToken) ||
        session.sessionTokenHash !== this.hashSessionToken(tenantId, dto.sessionToken)
      ) {
        throw new ForbiddenException({ code: ERROR_CODES.FORBIDDEN, message: 'Current session token is invalid or expired' });
      }
      const { token, expiresAt } = issueProctorToken(this.tokenSecret, tenantId, attempt.id);
      const updated = await tx.examSession.update({
        where: { attemptId },
        data: { sessionTokenHash: this.hashSessionToken(tenantId, token), heartbeatAt: new Date() },
      });
      await this.audit.record({
        actorUserId: principal.userId,
        tenantId,
        action: 'proctoring.session_token_rotated',
        resourceType: 'attempt',
        resourceId: attempt.id,
        newValues: { expiresAt: expiresAt.toISOString() },
        request,
      });
      return this.toSessionView(updated, null, token, expiresAt);
    });
  }

  /** Keep the active session alive without creating an advisory security event. */
  async heartbeat(
    tenantId: string,
    attemptId: string,
    dto: RotateSessionTokenDto,
    principal: Principal,
    request: RequestWithContext,
  ): Promise<ProctorSessionView> {
    return this.prisma.withTenant(tenantId, async (tx) => {
      const attempt = await this.ownedAttempt(tx, tenantId, attemptId, principal);
      const session = await tx.examSession.findUnique({ where: { attemptId } });
      if (
        !session ||
        session.terminatedAt ||
        !verifyProctorToken(this.tokenSecret, tenantId, attemptId, dto.sessionToken) ||
        session.sessionTokenHash !== this.hashSessionToken(tenantId, dto.sessionToken)
      ) {
        throw new ForbiddenException({ code: ERROR_CODES.FORBIDDEN, message: 'Session token is invalid or expired' });
      }
      const updated = await tx.examSession.update({
        where: { attemptId },
        data: { heartbeatAt: new Date() },
      });
      await this.audit.record({
        actorUserId: principal.userId,
        tenantId,
        action: 'proctoring.session_heartbeat',
        resourceType: 'attempt',
        resourceId: attempt.id,
        request,
      });
      return this.toSessionView(updated, null);
    });
  }

  /** Ingest one advisory event and immediately refresh the explainable risk assessment. */
  async ingestEvent(
    tenantId: string,
    attemptId: string,
    dto: ProctorEventDto,
    principal: Principal,
    request: RequestWithContext,
  ): Promise<ProctorEventIngestView> {
    if (!PROCTOR_EVENT_TYPES.includes(dto.eventType)) {
      throw new BadRequestException({ code: ERROR_CODES.VALIDATION_ERROR, message: 'Unsupported proctoring event type' });
    }
    const outcome = await this.prisma.withTenant(tenantId, async (tx) => {
      const attempt = await this.ownedAttempt(tx, tenantId, attemptId, principal);
      const session = await tx.examSession.findUnique({ where: { attemptId } });
      const tokenValid = verifyProctorToken(this.tokenSecret, tenantId, attemptId, dto.sessionToken);
      const tokenMatches = Boolean(
        session && tokenValid && session.sessionTokenHash === this.hashSessionToken(tenantId, dto.sessionToken!),
      );
      if (session && !tokenMatches) {
        // Record first, return the forbidden response outside the transaction:
        // throwing here would roll the critical identity event back.
        const mismatch = await tx.examinationSecurityEvent.create({
          data: {
            tenantId,
            attemptId,
            eventType: 'SESSION_TOKEN_MISMATCH',
            category: 'IDENTITY',
            severity: 'CRITICAL',
            riskWeight: defaultEventWeight('SESSION_TOKEN_MISMATCH'),
            evidence: { reportedType: dto.eventType, reason: tokenValid ? 'token_reused' : 'token_invalid_or_expired' } as Prisma.InputJsonValue,
          },
        });
        if (!session.terminatedAt) {
          await tx.examSession.update({ where: { attemptId }, data: { terminatedAt: new Date() } });
        }
        await this.audit.record({
          actorUserId: principal.userId,
          tenantId,
          action: 'proctoring.session_token_mismatch',
          resourceType: 'security_event',
          resourceId: mismatch.id,
          newValues: { attemptId, reason: tokenValid ? 'token_reused' : 'token_invalid_or_expired' },
          request,
        });
        return { mismatch: true as const };
      }
      const clientTime = dto.clientTime ? this.parseDate(dto.clientTime) : null;
      const event = await tx.examinationSecurityEvent.create({
        data: {
          tenantId,
          attemptId,
          eventType: dto.eventType,
          category: EVENT_CATEGORY[dto.eventType] ?? 'OTHER',
          severity: EVENT_SEVERITY[dto.eventType] ?? 'LOW',
          riskWeight: defaultEventWeight(dto.eventType),
          clientTime,
          evidence: this.safeEvidence(dto.evidence),
        },
      });
      if (session) {
        const patch: Prisma.ExamSessionUpdateInput = { heartbeatAt: new Date() };
        if (dto.eventType === 'DISCONNECTED') patch.disconnectedAt = new Date();
        if (dto.eventType === 'RECONNECTED') patch.disconnectedAt = null;
        if (dto.eventType === 'MULTIPLE_SESSION') patch.terminatedAt = new Date();
        await tx.examSession.update({ where: { attemptId }, data: patch });
      }
      const assessment = await this.recompute(tx, tenantId, attemptId, null);
      await this.audit.record({
        actorUserId: principal.userId,
        tenantId,
        action: 'proctoring.event_ingested',
        resourceType: 'attempt',
        resourceId: attemptId,
        newValues: { eventId: event.id, eventType: event.eventType, riskScore: assessment.score },
        request,
      });
      return {
        mismatch: false as const,
        view: { event: this.toEventView(event), assessment: this.toRiskView(assessment) },
      };
    });
    if (outcome.mismatch) {
      throw new ForbiddenException({ code: ERROR_CODES.FORBIDDEN, message: 'Session token does not match the registered session' });
    }
    return outcome.view;
  }

  async listAttempts(tenantId: string, principal: Principal): Promise<ProctorAttemptView[]> {
    return this.prisma.withTenant(tenantId, async (tx) => {
      const attempts = await tx.examinationAttempt.findMany({
        where: {
          status: { in: ['IN_PROGRESS', 'SUBMITTED', 'AUTO_SUBMITTED', 'TERMINATED'] },
          ...(!this.canManageMonitoring(principal)
            ? {
                examination: {
                  monitorAssignments: {
                    some: { tenantId, userId: principal.userId, revokedAt: null },
                  },
                },
              }
            : {}),
        },
        include: {
          candidate: true,
          examination: true,
          securityEvents: { orderBy: { serverTime: 'desc' }, take: 100 },
          riskAssessments: { orderBy: { createdAt: 'desc' }, take: 20 },
          session: { include: { device: true } },
        },
        orderBy: { submittedAt: 'desc' },
        take: 200,
      });
      return attempts.map((attempt) => this.toAttemptView(attempt));
    });
  }

  async detail(tenantId: string, attemptId: string, principal: Principal): Promise<ProctorAttemptView> {
    return this.prisma.withTenant(tenantId, async (tx) => {
      const attempt = await tx.examinationAttempt.findUnique({
        where: { id: attemptId },
        include: {
          candidate: true,
          examination: true,
          securityEvents: { orderBy: { serverTime: 'desc' }, take: 500 },
          riskAssessments: { orderBy: { createdAt: 'desc' }, take: 50 },
          session: { include: { device: true } },
        },
      });
      if (!attempt) throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Attempt not found' });
      await this.assertMonitoringAccess(tx, tenantId, attempt.examinationId, principal);
      return this.toAttemptView(attempt);
    });
  }

  async monitoringAgents(tenantId: string, principal: Principal) {
    if (!this.canManageMonitoring(principal)) {
      throw new ForbiddenException({ code: ERROR_CODES.FORBIDDEN, message: 'Only authorised administrators can assign monitors' });
    }
    return this.prisma.withTenant(tenantId, async (tx) => {
      const users = await tx.user.findMany({
        where: {
          tenantId,
          status: 'ACTIVE',
          deletedAt: null,
          memberships: { some: { tenantId, status: 'ACTIVE' } },
          assignedRoles: {
            some: {
              tenantId,
              role: {
                permissions: {
                  some: {
                    permission: {
                      key: { in: [PERMISSIONS.ORG_LIVE_MONITORING, PERMISSIONS.ORG_PROCTORING_READ] },
                    },
                  },
                },
              },
            },
          },
        },
        include: { profile: true },
        orderBy: { email: 'asc' },
      });
      return users.map((user) => ({
        userId: user.id,
        email: user.email,
        name: `${user.profile?.firstName ?? ''} ${user.profile?.lastName ?? ''}`.trim() || user.email,
      }));
    });
  }

  async listLiveExaminations(tenantId: string, principal: Principal) {
    return this.prisma.withTenant(tenantId, async (tx) => {
      const now = new Date();
      const examinations = await tx.examination.findMany({
        where: {
          tenantId,
          status: 'LIVE',
          AND: [
            { OR: [{ startsAt: null }, { startsAt: { lte: now } }] },
            { OR: [{ endsAt: null }, { endsAt: { gt: now } }] },
            ...(!this.canManageMonitoring(principal)
              ? [{
                  monitorAssignments: {
                    some: { tenantId, userId: principal.userId, revokedAt: null },
                  },
                }]
              : []),
          ],
        },
        include: {
          attempts: {
            where: { tenantId, status: 'IN_PROGRESS' },
            include: {
              candidate: { select: { firstName: true, lastName: true, candidateCode: true } },
              securityEvents: {
                where: { severity: { in: ['HIGH', 'CRITICAL'] }, investigated: false },
                orderBy: { serverTime: 'desc' },
                take: 100,
              },
            },
            orderBy: { startedAt: 'asc' },
          },
          monitorAssignments: {
            where: { tenantId, revokedAt: null, user: { status: 'ACTIVE', deletedAt: null } },
            include: { user: { include: { profile: true } } },
            orderBy: { assignedAt: 'asc' },
          },
        },
        orderBy: { startsAt: 'asc' },
      });
      return examinations.map((examination) => ({
        examinationId: examination.id,
        title: examination.title,
        startsAt: examination.startsAt?.toISOString() ?? null,
        endsAt: examination.endsAt?.toISOString() ?? null,
        monitorAgents: examination.monitorAssignments.map((assignment) => ({
          userId: assignment.userId,
          email: assignment.user.email,
          name: `${assignment.user.profile?.firstName ?? ''} ${assignment.user.profile?.lastName ?? ''}`.trim() || assignment.user.email,
        })),
        attempts: examination.attempts.map((attempt) => ({
          attemptId: attempt.id,
          candidateName: `${attempt.candidate.firstName} ${attempt.candidate.lastName}`.trim(),
          candidateCode: attempt.candidate.candidateCode,
          status: attempt.status,
          riskScore: attempt.riskScore,
          suspendedUntil: attempt.suspendedUntil?.toISOString() ?? null,
          suspiciousActivities: attempt.securityEvents.map((event) => this.toEventView(event)),
        })),
      }));
    });
  }

  async assignMonitoringAgents(
    tenantId: string,
    examinationId: string,
    userIds: string[],
    principal: Principal,
    request: RequestWithContext,
  ) {
    if (!this.canManageMonitoring(principal)) {
      throw new ForbiddenException({ code: ERROR_CODES.FORBIDDEN, message: 'Only authorised administrators can assign monitors' });
    }
    const assigned = await this.prisma.withTenant(tenantId, async (tx) => {
      const examination = await tx.examination.findFirst({
        where: { id: examinationId, tenantId, status: 'LIVE' },
        select: { id: true },
      });
      if (!examination) throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Live examination not found' });
      const uniqueIds = [...new Set(userIds)];
      const users = await tx.user.findMany({
        where: {
          tenantId,
          id: { in: uniqueIds },
          status: 'ACTIVE',
          deletedAt: null,
          memberships: { some: { tenantId, status: 'ACTIVE' } },
          assignedRoles: {
            some: {
              tenantId,
              role: {
                permissions: {
                  some: {
                    permission: {
                      key: { in: [PERMISSIONS.ORG_LIVE_MONITORING, PERMISSIONS.ORG_PROCTORING_READ] },
                    },
                  },
                },
              },
            },
          },
        },
        select: { id: true },
      });
      if (users.length !== uniqueIds.length) {
        throw new BadRequestException({
          code: ERROR_CODES.VALIDATION_ERROR,
          message: 'Every assigned monitor must be an active organisation user with monitoring permissions',
        });
      }

      const now = new Date();
      await tx.examinationMonitorAssignment.updateMany({
        where: { tenantId, examinationId, revokedAt: null },
        data: { revokedAt: now },
      });
      if (uniqueIds.length) {
        await tx.examinationMonitorAssignment.createMany({
          data: uniqueIds.map((userId) => ({
            tenantId,
            examinationId,
            userId,
            assignedBy: principal.userId,
          })),
        });
      }
      return uniqueIds;
    });
    await this.audit.record({
      actorUserId: principal.userId,
      tenantId,
      action: 'proctoring.monitors_assigned',
      resourceType: 'examination',
      resourceId: examinationId,
      newValues: { userIds: assigned },
      request,
    });
    return { examinationId, userIds: assigned };
  }

  async suspendAttempt(
    tenantId: string,
    attemptId: string,
    reason: string,
    principal: Principal,
    request: RequestWithContext,
  ) {
    const result = await this.prisma.withTenant(tenantId, async (tx) => {
      const attempt = await tx.examinationAttempt.findFirst({
        where: { id: attemptId, tenantId },
        include: { examination: { select: { id: true, status: true } } },
      });
      if (!attempt || attempt.status !== 'IN_PROGRESS' || attempt.examination.status !== 'LIVE') {
        throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Live examination attempt not found' });
      }
      await this.assertMonitoringAccess(tx, tenantId, attempt.examinationId, principal);
      const now = new Date();
      const suspendedUntil = new Date(now.getTime() + 15 * 60_000);
      await tx.examinationAttempt.update({
        where: { id: attemptId },
        data: { suspendedUntil },
      });
      const event = await tx.examinationSecurityEvent.create({
        data: {
          tenantId,
          attemptId,
          eventType: 'MONITOR_SUSPENSION',
          category: 'SUSPENSION',
          severity: AlertSeverity.HIGH,
          evidence: { reason: reason.trim(), suspendedUntil: suspendedUntil.toISOString(), suspendedBy: principal.userId },
          riskWeight: 0,
          investigated: true,
        },
      });
      return { suspendedUntil, eventId: event.id };
    });
    await this.audit.record({
      actorUserId: principal.userId,
      tenantId,
      action: 'proctoring.attempt_suspended',
      resourceType: 'attempt',
      resourceId: attemptId,
      newValues: { reason: reason.trim(), suspendedUntil: result.suspendedUntil.toISOString(), durationMinutes: 15 },
      request,
    });
    return { attemptId, suspendedUntil: result.suspendedUntil.toISOString(), eventId: result.eventId };
  }

  async assess(
    tenantId: string,
    attemptId: string,
    principal: Principal,
    request: RequestWithContext,
  ): Promise<RiskAssessmentView> {
    return this.prisma.withTenant(tenantId, async (tx) => {
      const attempt = await tx.examinationAttempt.findUnique({ where: { id: attemptId } });
      if (!attempt) throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Attempt not found' });
      await this.assertMonitoringAccess(tx, tenantId, attempt.examinationId, principal);
      const assessment = await this.recompute(tx, tenantId, attemptId, principal.userId);
      await this.audit.record({
        actorUserId: principal.userId,
        tenantId,
        action: 'proctoring.risk_assessed',
        resourceType: 'attempt',
        resourceId: attemptId,
        newValues: { assessmentId: assessment.id, score: assessment.score, level: assessment.level },
        request,
      });
      return this.toRiskView(assessment);
    });
  }

  async investigateEvent(
    tenantId: string,
    eventId: string,
    dto: InvestigateEventDto,
    principal: Principal,
    request: RequestWithContext,
  ): Promise<SecurityEventView> {
    return this.prisma.withTenant(tenantId, async (tx) => {
      const existing = await tx.examinationSecurityEvent.findUnique({ where: { id: eventId } });
      if (!existing) throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Security event not found' });
      const attempt = await tx.examinationAttempt.findUnique({
        where: { id: existing.attemptId },
        select: { examinationId: true },
      });
      if (!attempt) throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Security event not found' });
      await this.assertMonitoringAccess(tx, tenantId, attempt.examinationId, principal);
      const updated = await tx.examinationSecurityEvent.update({
        where: { id: eventId },
        data: { investigated: dto.investigated },
      });
      await this.audit.record({
        actorUserId: principal.userId,
        tenantId,
        action: 'proctoring.event_investigation_changed',
        resourceType: 'security_event',
        resourceId: eventId,
        previousValues: { investigated: existing.investigated },
        newValues: { investigated: dto.investigated },
        request,
      });
      return this.toEventView(updated);
    });
  }

  async reviewAssessment(
    tenantId: string,
    assessmentId: string,
    dto: ReviewRiskDto,
    principal: Principal,
    request: RequestWithContext,
  ): Promise<RiskAssessmentView> {
    return this.prisma.withTenant(tenantId, async (tx) => {
      const existing = await tx.riskAssessment.findUnique({ where: { id: assessmentId } });
      if (!existing) throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Risk assessment not found' });
      const attempt = await tx.examinationAttempt.findUnique({
        where: { id: existing.attemptId },
        select: { examinationId: true },
      });
      if (!attempt) throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Risk assessment not found' });
      await this.assertMonitoringAccess(tx, tenantId, attempt.examinationId, principal);
      const reviewed = dto.investigated !== false;
      const updated = await tx.riskAssessment.update({
        where: { id: assessmentId },
        data: {
          reviewedBy: reviewed ? principal.userId : null,
          reviewedAt: reviewed ? new Date() : null,
          appealStatus: dto.appealStatus ?? existing.appealStatus,
        },
      });
      await this.audit.record({
        actorUserId: principal.userId,
        tenantId,
        action: 'proctoring.risk_reviewed',
        resourceType: 'risk_assessment',
        resourceId: assessmentId,
        previousValues: { appealStatus: existing.appealStatus, reviewedBy: existing.reviewedBy },
        newValues: { appealStatus: updated.appealStatus, investigated: reviewed, note: dto.note ?? null },
        request,
      });
      return this.toRiskView(updated);
    });
  }

  private async ownedAttempt(
    tx: Prisma.TransactionClient,
    tenantId: string,
    attemptId: string,
    principal: Principal,
  ) {
    const attempt = await tx.examinationAttempt.findUnique({
      where: { id: attemptId },
      include: { examination: { include: { securityPolicy: true } } },
    });
    if (!attempt) throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Attempt not found' });
    const candidate = await tx.candidate.findFirst({ where: { tenantId, userId: principal.userId } });
    const isOwner = Boolean(candidate && candidate.id === attempt.candidateId);
    const isReviewer = principal.permissions?.includes(REVIEW_PERMISSION) ?? false;
    if (!isOwner && !isReviewer) {
      throw new ForbiddenException({ code: ERROR_CODES.FORBIDDEN, message: 'You cannot submit events for this attempt' });
    }
    if (!isOwner) await this.assertMonitoringAccess(tx, tenantId, attempt.examinationId, principal);
    return attempt;
  }

  private canManageMonitoring(principal: Principal): boolean {
    return Boolean(
      principal.tenantRoles.includes('ORG_ADMIN') ||
        principal.permissions.includes(PERMISSIONS.ORG_MONITORING_ASSIGN) ||
        principal.permissions.includes('*'),
    );
  }

  private async assertMonitoringAccess(
    tx: Prisma.TransactionClient,
    tenantId: string,
    examinationId: string,
    principal: Principal,
  ): Promise<void> {
    if (this.canManageMonitoring(principal)) return;
    const assignment = await tx.examinationMonitorAssignment.findFirst({
      where: {
        tenantId,
        examinationId,
        userId: principal.userId,
        revokedAt: null,
        user: { status: 'ACTIVE', deletedAt: null, memberships: { some: { tenantId, status: 'ACTIVE' } } },
      },
      select: { id: true },
    });
    if (!assignment) {
      throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Monitored examination not found' });
    }
  }

  private async recompute(
    tx: Prisma.TransactionClient,
    tenantId: string,
    attemptId: string,
    actorUserId: string | null,
  ): Promise<RiskAssessment> {
    const attempt = await tx.examinationAttempt.findUnique({
      where: { id: attemptId },
      include: { examination: { include: { securityPolicy: true } } },
    });
    if (!attempt) throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Attempt not found' });
    const events = await tx.examinationSecurityEvent.findMany({
      where: { attemptId },
      orderBy: { serverTime: 'desc' },
      take: 200,
    });
    const thresholds = parseThresholds(attempt.examination.securityPolicy?.riskThresholds);
    const result = assessRisk(events, thresholds);
    const assessment = await tx.riskAssessment.create({
      data: {
        tenantId,
        attemptId,
        score: result.score,
        level: result.level,
        rules: result.rules as unknown as Prisma.InputJsonValue,
        modelVersion: result.modelVersion,
        reviewedBy: actorUserId,
        reviewedAt: actorUserId ? new Date() : null,
      },
    });
    await tx.examinationAttempt.update({ where: { id: attemptId }, data: { riskScore: result.score } });

    if (result.level === 'HIGH' || result.level === 'CRITICAL') {
      const existingAlert = await tx.securityAlert.findFirst({
        where: {
          tenantId,
          category: 'PROCTORING_RISK',
          source: 'risk-engine',
          evidenceRef: attemptId,
          status: 'OPEN',
        },
        orderBy: { createdAt: 'desc' },
      });
      const fields = {
        severity: result.level,
        title: `Proctoring risk ${result.level.toLowerCase()} on attempt`,
        description: `Explainable rule score ${result.score}; assessment ${assessment.id}. Requires human review; no automatic disqualification.`,
      };
      if (existingAlert) {
        await tx.securityAlert.update({ where: { id: existingAlert.id }, data: fields });
      } else {
        await tx.securityAlert.create({
          data: {
            tenantId,
            category: 'PROCTORING_RISK',
            evidenceRef: attemptId,
            status: 'OPEN',
            ...fields,
          },
        });
      }
    }
    return assessment;
  }

  private hashSessionToken(tenantId: string, token: string): string {
    return createHash('sha256').update(tenantId).update(':').update(token).digest('hex');
  }

  private parseDate(value: string): Date {
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) {
      throw new BadRequestException({ code: ERROR_CODES.VALIDATION_ERROR, message: 'clientTime must be an ISO timestamp' });
    }
    return parsed;
  }

  private safeEvidence(
    value: Record<string, unknown> | undefined,
  ): Prisma.NullableJsonNullValueInput | Prisma.InputJsonValue {
    if (!value) return Prisma.JsonNull;
    try {
      const serialised = JSON.stringify(value);
      if (serialised.length > 4000) return { truncated: true, preview: serialised.slice(0, 4000) } as Prisma.InputJsonValue;
      return value as Prisma.InputJsonValue;
    } catch {
      return { invalid: true } as Prisma.InputJsonValue;
    }
  }

  private toEventView(row: ExaminationSecurityEvent): SecurityEventView {
    return {
      id: row.id,
      attemptId: row.attemptId,
      eventType: row.eventType,
      category: row.category,
      severity: row.severity,
      riskWeight: row.riskWeight,
      investigated: row.investigated,
      clientTime: row.clientTime?.toISOString() ?? null,
      serverTime: row.serverTime.toISOString(),
      evidence: row.evidence,
    };
  }

  private toRiskView(row: RiskAssessment): RiskAssessmentView {
    return {
      id: row.id,
      attemptId: row.attemptId,
      score: row.score,
      level: row.level,
      rules: row.rules,
      modelVersion: row.modelVersion,
      reviewedBy: row.reviewedBy,
      reviewedAt: row.reviewedAt?.toISOString() ?? null,
      appealStatus: row.appealStatus,
      createdAt: row.createdAt.toISOString(),
    };
  }

  private toSessionView(
    row: ExamSession,
    deviceId: string | null,
    sessionToken: string | null = null,
    sessionTokenExpiresAt: Date | null = null,
  ): ProctorSessionView {
    return {
      id: row.id,
      attemptId: row.attemptId,
      deviceId,
      securityProfile: row.securityProfile,
      secureClientVersion: row.secureClientVersion,
      sessionToken,
      sessionTokenExpiresAt: sessionTokenExpiresAt?.toISOString() ?? null,
      heartbeatAt: row.heartbeatAt?.toISOString() ?? null,
      disconnectedAt: row.disconnectedAt?.toISOString() ?? null,
      terminatedAt: row.terminatedAt?.toISOString() ?? null,
    };
  }

  private toAttemptView(attempt: {
    id: string;
    riskScore: number;
    status: string;
    suspendedUntil: Date | null;
    candidate: { firstName: string; lastName: string; candidateCode: string };
    examination: { title: string };
    securityEvents: ExaminationSecurityEvent[];
    riskAssessments: RiskAssessment[];
    session: (ExamSession & { device: { deviceId: string } | null }) | null;
  }): ProctorAttemptView {
    return {
      attemptId: attempt.id,
      candidateName: `${attempt.candidate.firstName} ${attempt.candidate.lastName}`.trim() || attempt.candidate.candidateCode,
      candidateCode: attempt.candidate.candidateCode,
      examinationTitle: attempt.examination.title,
      riskScore: attempt.riskScore,
      status: attempt.status,
      suspendedUntil: attempt.suspendedUntil?.toISOString() ?? null,
      events: attempt.securityEvents.map((event) => this.toEventView(event)),
      assessments: attempt.riskAssessments.map((assessment) => this.toRiskView(assessment)),
      session: attempt.session ? this.toSessionView(attempt.session, attempt.session.device?.deviceId ?? null) : null,
    };
  }
}
