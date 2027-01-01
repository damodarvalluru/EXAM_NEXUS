import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { StudentResultSession } from '@prisma/client';
import {
  ERROR_CODES,
  type CreateStudentResultSessionDto,
  type Principal,
  type StudentResultSessionEffectiveStatus,
  type StudentResultSessionListResponse,
  type StudentResultSessionPortalView,
  type StudentResultSessionVerifyResponse,
  type StudentResultSessionView,
} from '@examnexus/shared';
import { PrismaService } from '../../database/prisma.service';
import { CryptoService } from '../../common/crypto/crypto.service';
import { AuditService } from '../../common/services/audit.service';
import { RateLimitService } from '../../common/services/rate-limit.service';
import type { RequestWithContext } from '../../common/middleware/request-context.middleware';

const MAX_SESSION_DURATION_MINUTES = 59;
const MAX_SESSIONS_PER_7_DAYS = 2;
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

interface ScopedSessionTokenPayload {
  typ: 'RESULT_SESSION_STUDENT';
  sid: string;
  tid: string;
  cid: string;
  uid: string;
  exp: number;
}

@Injectable()
export class StudentResultSessionsService {
  private readonly signingSecret: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
    private readonly audit: AuditService,
    private readonly rateLimit: RateLimitService,
    config: ConfigService,
  ) {
    this.signingSecret =
      config.get<string>('security.jwtAccessSecret') ||
      config.get<string>('security.encryptionMasterKey') ||
      '';
    if (!this.signingSecret) {
      throw new Error('Missing JWT signing secret for student result sessions');
    }
  }

  private assertOrgAdmin(principal: Principal): void {
    const isOrgAdmin =
      Boolean(principal.tenantId) &&
      Array.isArray(principal.tenantRoles) &&
      principal.tenantRoles.includes('ORG_ADMIN');
    if (!isOrgAdmin) {
      throw new ForbiddenException({
        code: ERROR_CODES.FORBIDDEN,
        message: 'Only Organisation Administrators can create or manage student result-access sessions.',
      });
    }
  }

  private effectiveStatus(session: Pick<StudentResultSession, 'status' | 'expiresAt'>, now: Date): {
    effectiveStatus: StudentResultSessionEffectiveStatus;
    remainingSeconds: number;
  } {
    if (session.status === 'REVOKED') {
      return { effectiveStatus: 'REVOKED', remainingSeconds: 0 };
    }
    const diffMs = session.expiresAt.getTime() - now.getTime();
    if (diffMs <= 0) {
      return { effectiveStatus: 'EXPIRED', remainingSeconds: 0 };
    }
    return { effectiveStatus: 'ACTIVE', remainingSeconds: Math.ceil(diffMs / 1000) };
  }

  private toView(session: StudentResultSession, now = new Date()): StudentResultSessionView {
    const { effectiveStatus, remainingSeconds } = this.effectiveStatus(session, now);
    return {
      id: session.id,
      title: session.title,
      durationMinutes: session.durationMinutes,
      startsAt: session.startsAt.toISOString(),
      expiresAt: session.expiresAt.toISOString(),
      status: session.status,
      effectiveStatus,
      remainingSeconds,
      revokedAt: session.revokedAt?.toISOString() ?? null,
      createdAt: session.createdAt.toISOString(),
      createdByUserId: session.createdByUserId,
      accessPath: `/result-session/${session.id}`,
    };
  }

  private signToken(payload: ScopedSessionTokenPayload): string {
    const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const sig = createHmac('sha256', this.signingSecret).update(encoded).digest('base64url');
    return `${encoded}.${sig}`;
  }

  private verifyToken(token: string): ScopedSessionTokenPayload {
    const parts = token.trim().split('.');
    if (parts.length !== 2 || !parts[0] || !parts[1]) {
      throw new UnauthorizedException({
        code: ERROR_CODES.UNAUTHENTICATED,
        message: 'Invalid result session access token.',
      });
    }
    const [encoded, sig] = parts;
    const expected = createHmac('sha256', this.signingSecret).update(encoded).digest('base64url');
    const sigBuf = Buffer.from(sig);
    const expBuf = Buffer.from(expected);
    if (sigBuf.length !== expBuf.length || !timingSafeEqual(sigBuf, expBuf)) {
      throw new UnauthorizedException({
        code: ERROR_CODES.UNAUTHENTICATED,
        message: 'Invalid result session access token signature.',
      });
    }
    let parsed: ScopedSessionTokenPayload;
    try {
      parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as ScopedSessionTokenPayload;
    } catch {
      throw new UnauthorizedException({
        code: ERROR_CODES.UNAUTHENTICATED,
        message: 'Malformed result session access token.',
      });
    }
    if (
      parsed.typ !== 'RESULT_SESSION_STUDENT' ||
      !parsed.sid ||
      !parsed.tid ||
      !parsed.cid ||
      !parsed.uid ||
      typeof parsed.exp !== 'number'
    ) {
      throw new UnauthorizedException({
        code: ERROR_CODES.UNAUTHENTICATED,
        message: 'Invalid result session access token payload.',
      });
    }
    if (Date.now() >= parsed.exp) {
      throw new UnauthorizedException({
        code: ERROR_CODES.UNAUTHENTICATED,
        message: 'This student result-access session has expired. Please request a new session from your organisation administrator.',
      });
    }
    return parsed;
  }

  async list(tenantId: string, principal: Principal): Promise<StudentResultSessionListResponse> {
    this.assertOrgAdmin(principal);
    const now = new Date();
    const sevenDaysAgo = new Date(now.getTime() - SEVEN_DAYS_MS);
    return this.prisma.withTenant(tenantId, async (tx) => {
      const [sessions, quotaUsedInLast7Days] = await Promise.all([
        tx.studentResultSession.findMany({
          where: { tenantId },
          orderBy: { createdAt: 'desc' },
          take: 100,
        }),
        tx.studentResultSession.count({
          where: {
            tenantId,
            createdByUserId: principal.userId,
            createdAt: { gte: sevenDaysAgo },
          },
        }),
      ]);
      return {
        sessions: sessions.map((session) => this.toView(session, now)),
        quotaUsedInLast7Days,
        quotaLimitPer7Days: MAX_SESSIONS_PER_7_DAYS,
        quotaRemaining: Math.max(0, MAX_SESSIONS_PER_7_DAYS - quotaUsedInLast7Days),
        maxDurationMinutes: MAX_SESSION_DURATION_MINUTES,
      };
    });
  }

  async create(
    tenantId: string,
    dto: CreateStudentResultSessionDto,
    principal: Principal,
    request: RequestWithContext,
  ): Promise<StudentResultSessionView> {
    this.assertOrgAdmin(principal);
    const title = dto.title.trim();
    if (title.length < 3 || title.length > 180) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Session title must be between 3 and 180 characters.',
      });
    }
    if (
      !Number.isInteger(dto.durationMinutes) ||
      dto.durationMinutes < 1 ||
      dto.durationMinutes > MAX_SESSION_DURATION_MINUTES
    ) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: `Session duration must be strictly below 60 minutes (1 to ${MAX_SESSION_DURATION_MINUTES} minutes).`,
      });
    }
    if (typeof dto.password !== 'string' || dto.password.trim().length < 8) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Common session password must be at least 8 characters long.',
      });
    }

    const now = new Date();
    const sevenDaysAgo = new Date(now.getTime() - SEVEN_DAYS_MS);
    const passwordHash = await this.crypto.hashSecret(dto.password);

    return this.prisma.withTenant(tenantId, async (tx) => {
      const recentCount = await tx.studentResultSession.count({
        where: {
          tenantId,
          createdByUserId: principal.userId,
          createdAt: { gte: sevenDaysAgo },
        },
      });
      if (recentCount >= MAX_SESSIONS_PER_7_DAYS) {
        throw new ConflictException({
          code: ERROR_CODES.CONFLICT,
          message:
            'Quota exceeded: an Organisation Administrator can create a maximum of 2 student result-access sessions within any rolling 7-day period.',
        });
      }

      const expiresAt = new Date(now.getTime() + dto.durationMinutes * 60_000);
      const created = await tx.studentResultSession.create({
        data: {
          tenantId,
          createdByUserId: principal.userId,
          title,
          passwordHash,
          durationMinutes: dto.durationMinutes,
          startsAt: now,
          expiresAt,
          status: 'ACTIVE',
        },
      });

      await this.audit.record({
        actorUserId: principal.userId,
        tenantId,
        action: 'result_session.created',
        resourceType: 'student_result_session',
        resourceId: created.id,
        newValues: {
          title: created.title,
          durationMinutes: created.durationMinutes,
          expiresAt: created.expiresAt.toISOString(),
        },
        request,
      });

      return this.toView(created, now);
    });
  }

  async revoke(
    tenantId: string,
    sessionId: string,
    principal: Principal,
    request: RequestWithContext,
  ): Promise<StudentResultSessionView> {
    this.assertOrgAdmin(principal);
    const now = new Date();
    return this.prisma.withTenant(tenantId, async (tx) => {
      const existing = await tx.studentResultSession.findFirst({
        where: { id: sessionId, tenantId },
      });
      if (!existing) {
        throw new NotFoundException({
          code: ERROR_CODES.NOT_FOUND,
          message: 'Student result-access session not found.',
        });
      }
      if (existing.status === 'REVOKED') {
        return this.toView(existing, now);
      }
      const updated = await tx.studentResultSession.update({
        where: { id: existing.id },
        data: { status: 'REVOKED', revokedAt: now, revokedBy: principal.userId },
      });
      await this.audit.record({
        actorUserId: principal.userId,
        tenantId,
        action: 'result_session.revoked',
        resourceType: 'student_result_session',
        resourceId: updated.id,
        previousValues: { status: existing.status },
        newValues: { status: 'REVOKED', revokedAt: now.toISOString() },
        request,
      });
      return this.toView(updated, now);
    });
  }

  /** Public metadata for rendering the session sign-in page without exposing sensitive info. */
  async getPublicSessionInfo(sessionId: string): Promise<{
    id: string;
    title: string;
    organisationName: string;
    effectiveStatus: StudentResultSessionEffectiveStatus;
    expiresAt: string;
    remainingSeconds: number;
  }> {
    const now = new Date();
    return this.prisma.withElevated(async (tx) => {
      const session = await tx.studentResultSession.findUnique({
        where: { id: sessionId },
        include: { organisation: { select: { name: true, status: true } } },
      });
      if (!session) {
        throw new NotFoundException({
          code: ERROR_CODES.NOT_FOUND,
          message: 'Result-access session not found.',
        });
      }
      const orgActive = session.organisation.status === 'APPROVED';
      const state = this.effectiveStatus(session, now);
      return {
        id: session.id,
        title: session.title,
        organisationName: session.organisation.name,
        effectiveStatus: orgActive ? state.effectiveStatus : 'REVOKED',
        expiresAt: session.expiresAt.toISOString(),
        remainingSeconds: orgActive ? state.remainingSeconds : 0,
      };
    });
  }

  /**
   * Verifies BOTH the common session password AND the student's own account credentials.
   * Returns a short-lived HMAC-signed token bound strictly to (sessionId, tenantId, candidateId, userId).
   */
  async verifyStudentAccess(
    sessionId: string,
    body: { identifier: string; studentPassword: string; sessionPassword: string },
    request: RequestWithContext,
  ): Promise<StudentResultSessionVerifyResponse> {
    const clientIp = request.ip ?? 'unknown';
    await this.rateLimit.consume('result-session-verify', `${clientIp}:${sessionId}`, 20, 600);

    const identifier = body.identifier.trim();
    if (!identifier || !body.studentPassword || !body.sessionPassword) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Student identifier, student password, and common session password are all required.',
      });
    }

    const now = new Date();
    return this.prisma.withElevated(async (tx) => {
      const session = await tx.studentResultSession.findUnique({
        where: { id: sessionId },
        include: { organisation: { select: { id: true, name: true, status: true } } },
      });
      if (!session) {
        throw new NotFoundException({
          code: ERROR_CODES.NOT_FOUND,
          message: 'Result-access session not found.',
        });
      }
      if (session.organisation.status !== 'APPROVED') {
        throw new ForbiddenException({
          code: ERROR_CODES.FORBIDDEN,
          message: 'This organisation is not currently active for student result access.',
        });
      }
      if (session.status !== 'ACTIVE' || session.expiresAt.getTime() <= now.getTime()) {
        throw new UnauthorizedException({
          code: ERROR_CODES.UNAUTHENTICATED,
          message: 'This result-access session has expired or been revoked and can no longer be used.',
        });
      }

      const sessionPasswordOk = await this.crypto.verifySecret(session.passwordHash, body.sessionPassword);
      if (!sessionPasswordOk) {
        throw new UnauthorizedException({
          code: ERROR_CODES.UNAUTHENTICATED,
          message: 'Invalid common session password.',
        });
      }

      const lowerId = identifier.toLowerCase();
      const candidate = await tx.candidate.findFirst({
        where: {
          tenantId: session.tenantId,
          OR: [
            { email: lowerId },
            { rollNumber: identifier },
            { studentId: identifier },
            { registrationNumber: identifier },
            { candidateCode: identifier },
            { username: identifier },
          ],
        },
      });
      if (!candidate || !candidate.userId) {
        throw new UnauthorizedException({
          code: ERROR_CODES.UNAUTHENTICATED,
          message: 'Invalid student credentials or account is not linked for this session.',
        });
      }

      const user = await tx.user.findUnique({
        where: { id: candidate.userId },
      });
      if (!user || !user.passwordHash || user.deletedAt) {
        throw new UnauthorizedException({
          code: ERROR_CODES.UNAUTHENTICATED,
          message: 'Invalid student credentials.',
        });
      }
      if (
        user.blacklistedAt ||
        (user.disabledUntil && user.disabledUntil.getTime() > now.getTime()) ||
        (user.restrictedUntil && user.restrictedUntil.getTime() > now.getTime()) ||
        user.status !== 'ACTIVE'
      ) {
        throw new ForbiddenException({
          code: ERROR_CODES.FORBIDDEN,
          message: 'Your student account is not currently permitted to access results.',
        });
      }

      const studentPasswordOk = await this.crypto.verifySecret(user.passwordHash, body.studentPassword);
      if (!studentPasswordOk) {
        throw new UnauthorizedException({
          code: ERROR_CODES.UNAUTHENTICATED,
          message: 'Invalid student credentials.',
        });
      }

      const exp = Math.min(session.expiresAt.getTime(), now.getTime() + MAX_SESSION_DURATION_MINUTES * 60_000);
      const accessToken = this.signToken({
        typ: 'RESULT_SESSION_STUDENT',
        sid: session.id,
        tid: session.tenantId,
        cid: candidate.id,
        uid: user.id,
        exp,
      });

      await this.audit.record({
        actorUserId: user.id,
        tenantId: session.tenantId,
        action: 'result_session.student_verified',
        resourceType: 'student_result_session',
        resourceId: session.id,
        newValues: { candidateId: candidate.id, expiresAt: new Date(exp).toISOString() },
        request,
      });

      return {
        accessToken,
        expiresAt: new Date(exp).toISOString(),
        sessionTitle: session.title,
        organisationName: session.organisation.name,
      };
    });
  }

  /**
   * Returns strictly the authenticated student's own profile, attempts, published results,
   * performance summary, and scoped activity. Accepts ZERO client-supplied student/result IDs.
   */
  async getStudentPortal(authHeader: string | undefined): Promise<StudentResultSessionPortalView> {
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      throw new UnauthorizedException({
        code: ERROR_CODES.UNAUTHENTICATED,
        message: 'A valid student result session token is required.',
      });
    }
    const token = authHeader.slice('Bearer '.length).trim();
    const claims = this.verifyToken(token);
    const now = new Date();

    return this.prisma.withElevated(async (tx) => {
      const session = await tx.studentResultSession.findFirst({
        where: { id: claims.sid, tenantId: claims.tid },
        include: { organisation: { select: { name: true, status: true } } },
      });
      if (!session || session.organisation.status !== 'APPROVED') {
        throw new UnauthorizedException({
          code: ERROR_CODES.UNAUTHENTICATED,
          message: 'Result-access session is no longer available.',
        });
      }
      if (session.status !== 'ACTIVE' || session.expiresAt.getTime() <= now.getTime()) {
        throw new UnauthorizedException({
          code: ERROR_CODES.UNAUTHENTICATED,
          message: 'This result-access session has expired or been revoked.',
        });
      }

      const candidate = await tx.candidate.findFirst({
        where: { id: claims.cid, tenantId: claims.tid, userId: claims.uid },
      });
      if (!candidate) {
        throw new ForbiddenException({
          code: ERROR_CODES.FORBIDDEN,
          message: 'Student record does not match this session token.',
        });
      }

      const [attempts, results, auditRows] = await Promise.all([
        tx.examinationAttempt.findMany({
          where: { tenantId: claims.tid, candidateId: candidate.id },
          include: { examination: { select: { title: true } } },
          orderBy: { createdAt: 'desc' },
          take: 100,
        }),
        tx.result.findMany({
          where: {
            tenantId: claims.tid,
            candidateId: candidate.id,
            status: 'PUBLISHED',
          },
          include: { examination: { select: { title: true } } },
          orderBy: { publishedAt: 'desc' },
          take: 100,
        }),
        tx.auditLog.findMany({
          where: {
            tenantId: claims.tid,
            actorUserId: claims.uid,
            action: {
              in: [
                'result_session.student_verified',
                'attempt.started',
                'attempt.submitted',
                'result.reevaluation_requested',
              ],
            },
          },
          orderBy: { createdAt: 'desc' },
          take: 40,
        }),
      ]);

      const completedAttempts = attempts.filter(
        (attempt) => attempt.status === 'SUBMITTED' || attempt.status === 'AUTO_SUBMITTED',
      ).length;
      const passedCount = results.filter((result) => result.passed).length;
      const averagePercentage =
        results.length > 0
          ? Number(
              (results.reduce((sum, result) => sum + Number(result.percentage ?? 0), 0) / results.length).toFixed(2),
            )
          : null;
      const passRate =
        results.length > 0 ? Number(((passedCount / results.length) * 100).toFixed(1)) : null;

      return {
        session: {
          id: session.id,
          title: session.title,
          organisationName: session.organisation.name,
          expiresAt: session.expiresAt.toISOString(),
          remainingSeconds: Math.max(0, Math.ceil((session.expiresAt.getTime() - now.getTime()) / 1000)),
        },
        student: {
          candidateId: candidate.id,
          candidateCode: candidate.candidateCode,
          fullName: `${candidate.firstName} ${candidate.lastName}`.trim() || candidate.candidateCode,
          email: candidate.email ?? null,
          rollNumber: candidate.rollNumber ?? null,
          status: candidate.status,
        },
        performance: {
          totalAttempts: attempts.length,
          completedAttempts,
          publishedResults: results.length,
          passedCount,
          averagePercentage,
          passRate,
        },
        attempts: attempts.map((attempt) => ({
          id: attempt.id,
          examinationId: attempt.examinationId,
          examinationTitle: attempt.examination.title,
          attemptNumber: attempt.attemptNumber,
          status: attempt.status,
          startedAt: attempt.startedAt?.toISOString() ?? null,
          submittedAt: attempt.submittedAt?.toISOString() ?? null,
        })),
        results: results.map((result) => ({
          id: result.id,
          attemptId: result.attemptId,
          examinationTitle: result.examination.title,
          score: result.score,
          maxScore: result.maxScore,
          percentage: result.percentage,
          grade: result.grade ?? null,
          passed: result.passed,
          status: result.status,
          publishedAt: result.publishedAt?.toISOString() ?? null,
        })),
        activity: auditRows.map((row) => ({
          id: row.id,
          action: row.action,
          description: row.action.replaceAll('.', ' ').replaceAll('_', ' '),
          createdAt: row.createdAt.toISOString(),
        })),
      };
    });
  }
}
