import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import {
  ERROR_CODES,
  type AdminUserActivityView,
  type AdminUserDetailView,
  type PlatformOverview,
} from '@examnexus/shared';
import { PrismaService } from '../../database/prisma.service';
import { CryptoService } from '../../common/crypto/crypto.service';
import { AuditService } from '../../common/services/audit.service';
import { NotificationDispatchService } from '../../common/services/notification-dispatch.service';
import { RateLimitService } from '../../common/services/rate-limit.service';
import { e164PhoneOnly } from '../../common/utils/phone';
import type { RequestWithContext } from '../../common/middleware/request-context.middleware';
import type {
  AdminQueryDto,
  BlacklistUserDto,
  CreatePlatformUserDto,
  DisableUserDto,
  RestrictUserDto,
  RotatePinDto,
  UpdatePlatformUserRoleDto,
  UserLifecycleActionDto,
} from './dto/admin.dto';

function computeRestrictionEnd(dto: RestrictUserDto): Date {
  if (dto.restrictedUntil) {
    const parsed = new Date(dto.restrictedUntil);
    if (!Number.isFinite(parsed.getTime()) || parsed.getTime() <= Date.now()) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Restriction expiry must be a valid future date and time',
      });
    }
    return parsed;
  }
  if (!dto.durationValue || !dto.durationUnit) {
    throw new BadRequestException({
      code: ERROR_CODES.VALIDATION_ERROR,
      message: 'Specify a restriction duration or end date before applying a restriction',
    });
  }
  const end = new Date();
  switch (dto.durationUnit) {
    case 'MINUTES':
      end.setMinutes(end.getMinutes() + dto.durationValue);
      break;
    case 'HOURS':
      end.setHours(end.getHours() + dto.durationValue);
      break;
    case 'DAYS':
      end.setDate(end.getDate() + dto.durationValue);
      break;
    case 'MONTHS':
      end.setMonth(end.getMonth() + dto.durationValue);
      break;
  }
  return end;
}

@Injectable()
export class AdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
    private readonly audit: AuditService,
    // Optional so unit tests and deployments without Redis can still construct
    // the service; the lockout reset itself is best-effort.
    @Optional() private readonly rateLimit?: RateLimitService,
    @Optional() private readonly notifications?: NotificationDispatchService,
    @Optional() private readonly config?: ConfigService,
  ) {}

  // Read-only platform dashboard loaders opt out of interactive transactions:
  // each statement is independent, and on a high-latency database a single
  // BEGIN/COMMIT serialises all of them onto one pooled connection.
  async overview(): Promise<PlatformOverview> {
    return this.prisma.withElevated(async (tx) => {
      const dayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
      const [
        orgTotal, orgByStatus, userTotal, activeUsers, superAdmins, examTotal,
        examByStatus, examByType, attempts, integrationByStatus, integrationByHealth,
        lastSync, candidateTotal, candidateActive, apiRequests, apiFailures,
        openAlerts, criticalAlerts, openIncidents, authLast24, authByOutcome,
        auditLast24,
      ] = await Promise.all([
        tx.organisation.count({ where: { deletedAt: null } }),
        tx.organisation.groupBy({ by: ['status'], _count: { _all: true } }),
        tx.user.count({ where: { deletedAt: null } }),
        tx.user.count({ where: { status: 'ACTIVE', deletedAt: null } }),
        tx.user.count({ where: { globalRole: 'SUPER_ADMIN', deletedAt: null } }),
        tx.examination.count(),
        tx.examination.groupBy({ by: ['status'], _count: { _all: true } }),
        tx.examination.groupBy({ by: ['type'], _count: { _all: true } }),
        tx.examinationAttempt.count(),
        tx.integration.groupBy({ by: ['status'], _count: { _all: true } }),
        tx.integration.groupBy({ by: ['healthStatus'], _count: { _all: true } }),
        tx.integration.aggregate({ _max: { lastSyncAt: true } }),
        tx.candidate.count(),
        tx.candidate.count({ where: { status: 'ACTIVE' } }),
        // Real gateway traffic, written by the API request logger; never hardcode these.
        tx.apiRequestLog.count({ where: { createdAt: { gte: dayAgo } } }),
        tx.apiRequestLog.count({ where: { createdAt: { gte: dayAgo }, outcome: { not: 'SUCCESS' } } }),
        tx.securityAlert.count({ where: { status: 'OPEN' } }),
        tx.securityAlert.count({ where: { status: 'OPEN', severity: 'CRITICAL' } }),
        tx.securityIncident.count({ where: { status: 'OPEN' } }),
        tx.authenticationEvent.count({ where: { createdAt: { gte: dayAgo } } }),
        tx.authenticationEvent.groupBy({
          by: ['outcome'],
          where: { createdAt: { gte: dayAgo } },
          _count: { _all: true },
        }),
        tx.auditLog.count({ where: { createdAt: { gte: dayAgo } } }),
      ]);

      const statusCount = (rows: Array<{ status: string; _count: { _all: number } }>, status: string) =>
        rows.find((row) => row.status === status)?._count._all ?? 0;

      return {
        organisations: {
          total: orgTotal,
          verified: statusCount(orgByStatus, 'APPROVED'),
          pending: orgByStatus
            .filter((row) => ['SUBMITTED', 'UNDER_REVIEW', 'VERIFICATION_REQUIRED'].includes(row.status))
            .reduce((sum, row) => sum + row._count._all, 0),
          suspended: statusCount(orgByStatus, 'SUSPENDED'),
          byStatus: orgByStatus.map((row) => ({ status: row.status, count: row._count._all })),
        },
        users: { total: userTotal, active: activeUsers, superAdmins },
        examinations: {
          total: examTotal,
          live: statusCount(examByStatus, 'LIVE'),
          scheduled: statusCount(examByStatus, 'SCHEDULED'),
          completed: statusCount(examByStatus, 'COMPLETED'),
          cancelled: statusCount(examByStatus, 'CANCELLED'),
          attempts,
        },
        integrations: {
          total: integrationByStatus.reduce((sum, row) => sum + row._count._all, 0),
          connected: statusCount(integrationByStatus, 'CONNECTED'),
          syncActive: statusCount(integrationByStatus, 'SYNC_ACTIVE'),
          pending: ['CONFIGURATION_PENDING', 'AUTHENTICATION_PENDING', 'VERIFICATION_PENDING'].reduce(
            (sum, status) => sum + statusCount(integrationByStatus, status),
            0,
          ),
          failed: statusCount(integrationByStatus, 'FAILED'),
          health: integrationByHealth.map((row) => ({ status: row.healthStatus, count: row._count._all })),
          lastSyncAt: lastSync._max.lastSyncAt?.toISOString() ?? null,
        },
        candidates: { total: candidateTotal, active: candidateActive },
        api: { requests24Hours: apiRequests, failures24Hours: apiFailures },
        security: { openAlerts, criticalAlerts, openIncidents },
        examinationsByType: examByType.map((row) => ({ type: row.type, count: row._count._all })),
        authentication: {
          last24Hours: authLast24,
          failedLast24Hours: authByOutcome.find((row) => row.outcome === 'FAILURE')?._count._all ?? 0,
          byOutcome: authByOutcome.map((row) => ({ outcome: row.outcome, count: row._count._all })),
        },
        audit: { last24Hours: auditLast24 },
      };
    }, { transaction: false });
  }

  async listUsers(query: AdminQueryDto): Promise<{ items: unknown[]; total: number; page: number; pageSize: number }> {
    return this.prisma.withElevated(async (tx) => {
      // Automatically lift expired individual user restrictions/disablements on read.
      const now = new Date();
      if ((tx as unknown as { user?: { updateMany?: (args: unknown) => Promise<unknown> } }).user?.updateMany) {
        await tx.user.updateMany({
          where: { status: 'RESTRICTED', restrictedUntil: { lte: now } },
          data: {
            status: 'ACTIVE',
            restrictedAt: null,
            restrictedUntil: null,
            restrictionReason: null,
            restrictedBy: null,
            failedLoginCount: 0,
            lockedUntil: null,
          },
        }).catch(() => undefined);
        await tx.user.updateMany({
          where: { status: 'DISABLED', disabledUntil: { lte: now } },
          data: {
            status: 'ACTIVE',
            disabledAt: null,
            disabledUntil: null,
            disableReason: null,
            disabledBy: null,
            failedLoginCount: 0,
            lockedUntil: null,
          },
        }).catch(() => undefined);
      }

      const where: Prisma.UserWhereInput = {
        deletedAt: null,
        ...(query.status ? { status: query.status as Prisma.UserWhereInput['status'] } : {}),
        ...(query.tenantId ? { tenantId: query.tenantId } : {}),
        ...(query.search
          ? {
              OR: [
                { email: { contains: query.search } },
                { username: { contains: query.search } },
                { profile: { firstName: { contains: query.search } } },
                { profile: { lastName: { contains: query.search } } },
              ],
            }
          : {}),
      };
      const [rows, total] = await Promise.all([
        tx.user.findMany({
          where,
          orderBy: { createdAt: 'desc' },
          skip: (query.page - 1) * query.pageSize,
          take: query.pageSize,
          select: {
            id: true,
            email: true,
            username: true,
            globalRole: true,
            status: true,
            tenantId: true,
            restrictedUntil: true,
            restrictionReason: true,
            disabledUntil: true,
            disableReason: true,
            blacklistedAt: true,
            blacklistReason: true,
            lastLoginAt: true,
            createdAt: true,
            mfaMethods: { where: { enabled: true }, select: { type: true } },
            profile: { select: { firstName: true, lastName: true, phone: true, designation: true } },
            memberships: {
              take: 1,
              orderBy: { isPrimary: 'desc' },
              select: {
                organisation: { select: { name: true, slug: true, status: true } },
                department: { select: { name: true } },
              },
            },
            assignedRoles: {
              select: { role: { select: { name: true } } },
            },
          },
        }),
        tx.user.count({ where }),
      ]);
      return {
        items: rows.map((row) => {
          const primaryMembership = row.memberships?.[0];
          return {
            id: row.id,
            email: row.email,
            username: row.username,
            globalRole: row.globalRole,
            status: row.status,
            tenantId: row.tenantId,
            organisationName: primaryMembership?.organisation?.name ?? null,
            organisationSlug: primaryMembership?.organisation?.slug ?? null,
            organisationStatus: primaryMembership?.organisation?.status ?? null,
            firstName: row.profile?.firstName ?? null,
            lastName: row.profile?.lastName ?? null,
            phone: row.profile?.phone ?? null,
            designation: row.profile?.designation ?? null,
            departmentName: primaryMembership?.department?.name ?? null,
            tenantRoles: (row.assignedRoles ?? []).map((r) => r.role.name),
            restrictedUntil: row.restrictedUntil?.toISOString() ?? null,
            restrictionReason: row.restrictionReason ?? null,
            disabledUntil: row.disabledUntil?.toISOString() ?? null,
            disableReason: row.disableReason ?? null,
            blacklistedAt: row.blacklistedAt?.toISOString() ?? null,
            blacklistReason: row.blacklistReason ?? null,
            lastLoginAt: row.lastLoginAt?.toISOString() ?? null,
            createdAt: row.createdAt.toISOString(),
            mfaEnabled: row.mfaMethods.length > 0,
          };
        }),
        total,
        page: query.page,
        pageSize: query.pageSize,
      };
    }, { transaction: false });
  }

  async getUserDetail(userId: string): Promise<AdminUserDetailView> {
    return this.prisma.withElevated(async (tx) => {
      const user = await tx.user.findFirst({
        where: { id: userId, deletedAt: null },
        include: {
          profile: true,
          mfaMethods: { where: { enabled: true }, select: { type: true } },
          memberships: {
            take: 1,
            orderBy: { isPrimary: 'desc' },
            include: {
              organisation: { select: { name: true, slug: true, status: true } },
              department: { select: { name: true } },
            },
          },
          assignedRoles: { include: { role: { select: { name: true } } } },
          statusHistories: { orderBy: { createdAt: 'desc' }, take: 50 },
        },
      });
      if (!user) throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'User not found' });
      const primaryMembership = user.memberships[0];
      return {
        id: user.id,
        email: user.email,
        username: user.username,
        globalRole: user.globalRole,
        status: user.status,
        tenantId: user.tenantId,
        organisationName: primaryMembership?.organisation?.name ?? null,
        organisationSlug: primaryMembership?.organisation?.slug ?? null,
        organisationStatus: primaryMembership?.organisation?.status ?? null,
        firstName: user.profile?.firstName ?? null,
        lastName: user.profile?.lastName ?? null,
        phone: user.profile?.phone ?? null,
        designation: user.profile?.designation ?? null,
        departmentName: primaryMembership?.department?.name ?? null,
        tenantRoles: user.assignedRoles.map((r) => r.role.name),
        mfaEnabled: user.mfaMethods.length > 0,
        emailVerifiedAt: user.emailVerifiedAt?.toISOString() ?? null,
        phoneVerifiedAt: user.phoneVerifiedAt?.toISOString() ?? null,
        lastLoginAt: user.lastLoginAt?.toISOString() ?? null,
        lastLoginIp: user.lastLoginIp ?? null,
        restrictedAt: user.restrictedAt?.toISOString() ?? null,
        restrictedUntil: user.restrictedUntil?.toISOString() ?? null,
        restrictionReason: user.restrictionReason ?? null,
        disabledAt: user.disabledAt?.toISOString() ?? null,
        disabledUntil: user.disabledUntil?.toISOString() ?? null,
        disableReason: user.disableReason ?? null,
        blacklistedAt: user.blacklistedAt?.toISOString() ?? null,
        blacklistReason: user.blacklistReason ?? null,
        failedLoginCount: user.failedLoginCount,
        lockedUntil: user.lockedUntil?.toISOString() ?? null,
        createdAt: user.createdAt.toISOString(),
        history: user.statusHistories.map((h) => ({
          id: h.id,
          action: h.action,
          previousStatus: h.previousStatus,
          newStatus: h.newStatus,
          reason: h.reason,
          effectiveFrom: h.effectiveFrom.toISOString(),
          effectiveUntil: h.effectiveUntil?.toISOString() ?? null,
          notifyEmail: h.notifyEmail,
          notifySms: h.notifySms,
          actorEmail: h.actorEmail,
          createdAt: h.createdAt.toISOString(),
        })),
      };
    }, { transaction: false });
  }

  async getUserActivity(userId: string): Promise<AdminUserActivityView> {
    return this.prisma.withElevated(async (tx) => {
      const user = await tx.user.findFirst({ where: { id: userId, deletedAt: null }, select: { id: true } });
      if (!user) throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'User not found' });

      const [authEvents, auditLogs] = await Promise.all([
        tx.authenticationEvent.findMany({
          where: { userId },
          orderBy: { createdAt: 'desc' },
          take: 50,
          select: { id: true, method: true, outcome: true, ip: true, location: true, createdAt: true },
        }),
        tx.auditLog.findMany({
          where: { actorUserId: userId },
          orderBy: { createdAt: 'desc' },
          take: 100,
          select: { id: true, action: true, resourceType: true, resourceId: true, outcome: true, createdAt: true },
        }),
      ]);

      const attemptIds = auditLogs
        .filter((log) => log.resourceType === 'attempt' && log.resourceId)
        .map((log) => log.resourceId!);
      const attempts = attemptIds.length
        ? await tx.examinationAttempt.findMany({
            where: { id: { in: attemptIds } },
            select: {
              id: true,
              examination: { select: { title: true } },
              candidate: { select: { firstName: true, lastName: true, candidateCode: true } },
            },
          })
        : [];
      const attemptMap = new Map(attempts.map((a) => [a.id, a]));

      return {
        authEvents: authEvents.map((e) => ({
          id: e.id,
          method: e.method,
          outcome: e.outcome,
          ip: e.ip,
          location: e.location,
          createdAt: e.createdAt.toISOString(),
        })),
        auditLogs: auditLogs.map((log) => {
          const attempt = log.resourceId ? attemptMap.get(log.resourceId) : undefined;
          return {
            id: log.id,
            action: log.action,
            resourceType: log.resourceType,
            resourceId: log.resourceId,
            outcome: log.outcome,
            examTitle: attempt?.examination?.title ?? null,
            studentName: attempt ? `${attempt.candidate.firstName} ${attempt.candidate.lastName}`.trim() : null,
            studentCode: attempt?.candidate?.candidateCode ?? null,
            createdAt: log.createdAt.toISOString(),
          };
        }),
      };
    }, { transaction: false });
  }

  async restrictUser(
    userId: string,
    dto: RestrictUserDto,
    principal: RequestWithContext['principal'],
    request: RequestWithContext,
  ): Promise<{ success: true; restrictedUntil: string; notificationDelivery: { attempted: number; sent: number } }> {
    if (principal?.userId === userId) {
      throw new ForbiddenException({ code: ERROR_CODES.FORBIDDEN, message: 'You cannot restrict your own account' });
    }
    const restrictedUntil = computeRestrictionEnd(dto);
    const now = new Date();
    const user = await this.prisma.withElevated((tx) =>
      tx.user.findFirst({ where: { id: userId, deletedAt: null }, include: { profile: true } }),
    );
    if (!user) throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'User not found' });
    if (user.status === 'RESTRICTED' && user.restrictedUntil && user.restrictedUntil > now) {
      throw new ConflictException({
        code: ERROR_CODES.CONFLICT,
        message: `User is already restricted until ${user.restrictedUntil.toLocaleString()}. Active restrictions cannot be modified or removed early.`,
      });
    }

    await this.prisma.withElevated(async (tx) => {
      await tx.user.update({
        where: { id: userId },
        data: {
          status: 'RESTRICTED',
          restrictedAt: now,
          restrictedUntil,
          restrictionReason: dto.reason.trim(),
          restrictedBy: principal?.userId ?? null,
          // Clear any non-restrict status markers while keeping blacklist isolated
        },
      });
      await tx.userSession.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: now },
      });
      await tx.userStatusHistory.create({
        data: {
          userId,
          tenantId: user.tenantId,
          action: 'RESTRICT',
          previousStatus: user.status,
          newStatus: 'RESTRICTED',
          reason: dto.reason.trim(),
          effectiveFrom: now,
          effectiveUntil: restrictedUntil,
          notifyEmail: Boolean(dto.notifyEmail),
          notifySms: Boolean(dto.notifySms),
          actorUserId: principal?.userId ?? null,
          actorEmail: principal?.email ?? null,
        },
      });
    });

    const appUrl = this.config?.get<string>('app.webPublicUrl') || 'https://examnexus.app';
    const messageBody = `Your ExamNexus account access has been restricted due to account activity until ${restrictedUntil.toLocaleString()}.\nReason: ${dto.reason.trim()}\nNote: This restriction cannot be removed early and will automatically lift once the period expires (provided no other restriction applies).\nExamNexus: ${appUrl}`;
    const delivery = await this.notifyUser(
      user,
      'ExamNexus Account Access Restricted',
      messageBody,
      Boolean(dto.notifyEmail),
      Boolean(dto.notifySms),
      'user.lifecycle.restricted',
      request,
    );

    await this.audit.record({
      actorUserId: principal?.userId,
      actorEmail: principal?.email,
      tenantId: user.tenantId,
      action: 'platform.user.restricted',
      resourceType: 'user',
      resourceId: userId,
      previousValues: { status: user.status },
      newValues: { status: 'RESTRICTED', restrictedUntil: restrictedUntil.toISOString(), reason: dto.reason.trim() },
      request,
    });
    return { success: true, restrictedUntil: restrictedUntil.toISOString(), notificationDelivery: delivery };
  }

  async disableUser(
    userId: string,
    dto: DisableUserDto,
    principal: RequestWithContext['principal'],
    request: RequestWithContext,
  ): Promise<{ success: true; disabledUntil: string; notificationDelivery: { attempted: number; sent: number } }> {
    if (principal?.userId === userId) {
      throw new ForbiddenException({ code: ERROR_CODES.FORBIDDEN, message: 'You cannot disable your own account' });
    }
    const now = new Date();
    const disabledUntil = new Date(now);
    disabledUntil.setMonth(disabledUntil.getMonth() + 6);

    const user = await this.prisma.withElevated((tx) =>
      tx.user.findFirst({ where: { id: userId, deletedAt: null }, include: { profile: true } }),
    );
    if (!user) throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'User not found' });
    if (user.status === 'RESTRICTED' && user.restrictedUntil && user.restrictedUntil > now) {
      throw new ConflictException({
        code: ERROR_CODES.CONFLICT,
        message: `User is under a non-removable restriction until ${user.restrictedUntil.toLocaleString()}.`,
      });
    }

    await this.prisma.withElevated(async (tx) => {
      await tx.user.update({
        where: { id: userId },
        data: {
          status: 'DISABLED',
          disabledAt: now,
          disabledUntil,
          disableReason: dto.reason.trim(),
          disabledBy: principal?.userId ?? null,
        },
      });
      await tx.userSession.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: now },
      });
      await tx.userStatusHistory.create({
        data: {
          userId,
          tenantId: user.tenantId,
          action: 'DISABLE_6_MONTHS',
          previousStatus: user.status,
          newStatus: 'DISABLED',
          reason: dto.reason.trim(),
          effectiveFrom: now,
          effectiveUntil: disabledUntil,
          notifyEmail: Boolean(dto.notifyEmail),
          notifySms: Boolean(dto.notifySms),
          actorUserId: principal?.userId ?? null,
          actorEmail: principal?.email ?? null,
        },
      });
    });

    const appUrl = this.config?.get<string>('app.webPublicUrl') || 'https://examnexus.app';
    const messageBody = `Your ExamNexus account has been disabled for six (6) months until ${disabledUntil.toLocaleString()}.\nReason: ${dto.reason.trim()}\nNote: An application administrator may re-enable your account before expiry; otherwise access restores automatically after six months if no other restriction applies.\nExamNexus: ${appUrl}`;
    const delivery = await this.notifyUser(
      user,
      'ExamNexus Account Disabled (6 Months)',
      messageBody,
      Boolean(dto.notifyEmail),
      Boolean(dto.notifySms),
      'user.lifecycle.disabled',
      request,
    );

    await this.audit.record({
      actorUserId: principal?.userId,
      actorEmail: principal?.email,
      tenantId: user.tenantId,
      action: 'platform.user.disabled',
      resourceType: 'user',
      resourceId: userId,
      previousValues: { status: user.status },
      newValues: { status: 'DISABLED', disabledUntil: disabledUntil.toISOString(), reason: dto.reason.trim() },
      request,
    });
    return { success: true, disabledUntil: disabledUntil.toISOString(), notificationDelivery: delivery };
  }

  async enableUser(
    userId: string,
    dto: UserLifecycleActionDto,
    principal: RequestWithContext['principal'],
    request: RequestWithContext,
  ): Promise<{ success: true }> {
    const now = new Date();
    const user = await this.prisma.withElevated((tx) =>
      tx.user.findFirst({ where: { id: userId, deletedAt: null }, include: { profile: true } }),
    );
    if (!user) throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'User not found' });
    if (user.status === 'RESTRICTED' && user.restrictedUntil && user.restrictedUntil > now) {
      throw new ForbiddenException({
        code: ERROR_CODES.FORBIDDEN,
        message: `Cannot enable user before their non-removable restriction expires at ${user.restrictedUntil.toLocaleString()}.`,
      });
    }
    if (user.status === 'BLACKLISTED') {
      throw new ConflictException({
        code: ERROR_CODES.CONFLICT,
        message: 'Remove the user from the blacklist before enabling their account.',
      });
    }

    await this.prisma.withElevated(async (tx) => {
      await tx.user.update({
        where: { id: userId },
        data: {
          status: 'ACTIVE',
          disabledAt: null,
          disabledUntil: null,
          disableReason: null,
          disabledBy: null,
          restrictedAt: null,
          restrictedUntil: null,
          restrictionReason: null,
          restrictedBy: null,
          failedLoginCount: 0,
          lockedUntil: null,
        },
      });
      await tx.userStatusHistory.create({
        data: {
          userId,
          tenantId: user.tenantId,
          action: 'ENABLE',
          previousStatus: user.status,
          newStatus: 'ACTIVE',
          reason: dto.reason?.trim() || 'Enabled by platform administrator.',
          effectiveFrom: now,
          notifyEmail: Boolean(dto.notifyEmail),
          notifySms: Boolean(dto.notifySms),
          actorUserId: principal?.userId ?? null,
          actorEmail: principal?.email ?? null,
        },
      });
    });
    await this.clearLockoutCounters({ userId, email: user.email, username: user.username });
    if (dto.notifyEmail || dto.notifySms) {
      const appUrl = this.config?.get<string>('app.webPublicUrl') || 'https://examnexus.app';
      await this.notifyUser(
        user,
        'ExamNexus Account Re-enabled',
        `Your ExamNexus account has been re-enabled.${dto.reason?.trim() ? ` Note: ${dto.reason.trim()}` : ''}\nExamNexus: ${appUrl}`,
        Boolean(dto.notifyEmail),
        Boolean(dto.notifySms),
        'user.lifecycle.enabled',
        request,
      );
    }
    await this.audit.record({
      actorUserId: principal?.userId,
      actorEmail: principal?.email,
      tenantId: user.tenantId,
      action: 'platform.user.enabled',
      resourceType: 'user',
      resourceId: userId,
      previousValues: { status: user.status },
      newValues: { status: 'ACTIVE' },
      request,
    });
    return { success: true };
  }

  async blacklistUser(
    userId: string,
    dto: BlacklistUserDto,
    principal: RequestWithContext['principal'],
    request: RequestWithContext,
  ): Promise<{ success: true }> {
    if (principal?.userId === userId) {
      throw new ForbiddenException({ code: ERROR_CODES.FORBIDDEN, message: 'You cannot blacklist your own account' });
    }
    const now = new Date();
    const user = await this.prisma.withElevated((tx) =>
      tx.user.findFirst({ where: { id: userId, deletedAt: null }, include: { profile: true } }),
    );
    if (!user) throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'User not found' });

    await this.prisma.withElevated(async (tx) => {
      await tx.user.update({
        where: { id: userId },
        data: {
          status: 'BLACKLISTED',
          blacklistedAt: now,
          blacklistReason: dto.reason.trim(),
          blacklistedBy: principal?.userId ?? null,
        },
      });
      await tx.userSession.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: now },
      });
      await tx.userStatusHistory.create({
        data: {
          userId,
          tenantId: user.tenantId,
          action: 'BLACKLIST',
          previousStatus: user.status,
          newStatus: 'BLACKLISTED',
          reason: dto.reason.trim(),
          effectiveFrom: now,
          notifyEmail: Boolean(dto.notifyEmail),
          notifySms: Boolean(dto.notifySms),
          actorUserId: principal?.userId ?? null,
          actorEmail: principal?.email ?? null,
        },
      });
    });

    if (dto.notifyEmail || dto.notifySms) {
      const appUrl = this.config?.get<string>('app.webPublicUrl') || 'https://examnexus.app';
      await this.notifyUser(
        user,
        'ExamNexus Account Blacklisted',
        `Your ExamNexus account has been blacklisted and access has been revoked.\nReason: ${dto.reason.trim()}\nExamNexus: ${appUrl}`,
        Boolean(dto.notifyEmail),
        Boolean(dto.notifySms),
        'user.lifecycle.blacklisted',
        request,
      );
    }
    await this.audit.record({
      actorUserId: principal?.userId,
      actorEmail: principal?.email,
      tenantId: user.tenantId,
      action: 'platform.user.blacklisted',
      resourceType: 'user',
      resourceId: userId,
      previousValues: { status: user.status },
      newValues: { status: 'BLACKLISTED', reason: dto.reason.trim() },
      request,
    });
    return { success: true };
  }

  async unblacklistUser(
    userId: string,
    dto: UserLifecycleActionDto,
    principal: RequestWithContext['principal'],
    request: RequestWithContext,
  ): Promise<{ success: true; newStatus: string }> {
    const now = new Date();
    const user = await this.prisma.withElevated((tx) =>
      tx.user.findFirst({ where: { id: userId, deletedAt: null }, include: { profile: true } }),
    );
    if (!user) throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'User not found' });
    if (user.status !== 'BLACKLISTED') {
      throw new ConflictException({ code: ERROR_CODES.CONFLICT, message: 'User is not currently blacklisted' });
    }

    // Restore access ONLY if no other restriction/disablement applies.
    let newStatus: 'ACTIVE' | 'RESTRICTED' | 'DISABLED' = 'ACTIVE';
    if (user.restrictedUntil && user.restrictedUntil > now) {
      newStatus = 'RESTRICTED';
    } else if (user.disabledUntil && user.disabledUntil > now) {
      newStatus = 'DISABLED';
    }

    await this.prisma.withElevated(async (tx) => {
      await tx.user.update({
        where: { id: userId },
        data: {
          status: newStatus,
          blacklistedAt: null,
          blacklistReason: null,
          blacklistedBy: null,
          ...(newStatus === 'ACTIVE' ? { failedLoginCount: 0, lockedUntil: null } : {}),
        },
      });
      await tx.userStatusHistory.create({
        data: {
          userId,
          tenantId: user.tenantId,
          action: 'REMOVE_FROM_BLACKLIST',
          previousStatus: 'BLACKLISTED',
          newStatus,
          reason: dto.reason?.trim() || 'Removed from blacklist by platform administrator.',
          effectiveFrom: now,
          effectiveUntil: newStatus === 'RESTRICTED' ? user.restrictedUntil : newStatus === 'DISABLED' ? user.disabledUntil : null,
          notifyEmail: Boolean(dto.notifyEmail),
          notifySms: Boolean(dto.notifySms),
          actorUserId: principal?.userId ?? null,
          actorEmail: principal?.email ?? null,
        },
      });
    });
    if (newStatus === 'ACTIVE') {
      await this.clearLockoutCounters({ userId, email: user.email, username: user.username });
    }
    if (dto.notifyEmail || dto.notifySms) {
      const appUrl = this.config?.get<string>('app.webPublicUrl') || 'https://examnexus.app';
      await this.notifyUser(
        user,
        'ExamNexus Blacklist Status Updated',
        `Your account has been removed from the blacklist. Current account status: ${newStatus}.\nExamNexus: ${appUrl}`,
        Boolean(dto.notifyEmail),
        Boolean(dto.notifySms),
        'user.lifecycle.unblacklisted',
        request,
      );
    }
    await this.audit.record({
      actorUserId: principal?.userId,
      actorEmail: principal?.email,
      tenantId: user.tenantId,
      action: 'platform.user.unblacklisted',
      resourceType: 'user',
      resourceId: userId,
      previousValues: { status: 'BLACKLISTED' },
      newValues: { status: newStatus },
      request,
    });
    return { success: true, newStatus };
  }

  private async notifyUser(
    user: { id: string; tenantId: string | null; email: string; profile?: { phone: string | null } | null },
    subject: string,
    body: string,
    notifyEmail: boolean,
    notifySms: boolean,
    templatePrefix: string,
    request: RequestWithContext,
  ): Promise<{ attempted: number; sent: number }> {
    if (!this.notifications || (!notifyEmail && !notifySms)) return { attempted: 0, sent: 0 };
    let attempted = 0;
    let sent = 0;
    if (notifyEmail && user.email) {
      attempted += 1;
      const row = await this.prisma.withElevated((tx) =>
        tx.notification.create({
          data: {
            tenantId: user.tenantId,
            userId: user.id,
            channel: 'EMAIL',
            templateKey: `${templatePrefix}.email`,
            recipient: user.email,
            subject,
            body,
          },
        }),
      );
      if (await this.notifications.dispatch(row, request)) sent += 1;
    }
    const phone = e164PhoneOnly(user.profile?.phone);
    if (notifySms && phone) {
      attempted += 1;
      const row = await this.prisma.withElevated((tx) =>
        tx.notification.create({
          data: {
            tenantId: user.tenantId,
            userId: user.id,
            channel: 'SMS',
            templateKey: `${templatePrefix}.sms`,
            recipient: phone,
            subject: null,
            body,
          },
        }),
      );
      if (await this.notifications.dispatch(row, request)) sent += 1;
    }
    return { attempted, sent };
  }

  async updateUserStatus(
    userId: string,
    status: string,
    principal: RequestWithContext['principal'],
    request: RequestWithContext,
  ): Promise<{ success: true }> {
    if (principal?.userId === userId) {
      throw new ForbiddenException({ code: ERROR_CODES.FORBIDDEN, message: 'You cannot change your own status' });
    }
    const user = await this.prisma.withElevated((tx) =>
      tx.user.findFirst({ where: { id: userId, deletedAt: null } }),
    );
    if (!user) throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'User not found' });
    if (user.status === 'RESTRICTED' && user.restrictedUntil && user.restrictedUntil > new Date() && status !== 'RESTRICTED') {
      throw new ForbiddenException({
        code: ERROR_CODES.FORBIDDEN,
        message: `Cannot change status while an active non-removable restriction is in effect until ${user.restrictedUntil.toLocaleString()}.`,
      });
    }

    await this.prisma.withElevated(async (tx) => {
      await tx.user.update({
        where: { id: userId },
        data: {
          status: status as Prisma.UserUpdateInput['status'],
          // Reactivating an admin-unlocked account must also clear the login
          // lockout state left behind by failed attempts; otherwise auth would
          // immediately re-lock or reject the next sign-in.
          ...(status === 'ACTIVE'
            ? { failedLoginCount: 0, lockedUntil: null }
            : {}),
        },
      });
      if (['SUSPENDED', 'LOCKED', 'RESTRICTED', 'DISABLED', 'BLACKLISTED'].includes(status)) {
        await tx.userSession.updateMany({
          where: { userId, revokedAt: null },
          data: { revokedAt: new Date() },
        });
      }
    });
    if (status === 'ACTIVE') {
      await this.clearLockoutCounters({ userId, email: user.email, username: user.username });
    }
    await this.audit.record({
      actorUserId: principal?.userId,
      actorEmail: principal?.email,
      tenantId: user.tenantId,
      action: 'platform.user.status.update',
      resourceType: 'user',
      resourceId: userId,
      previousValues: { status: user.status },
      newValues: { status },
      request,
    });
    return { success: true };
  }

  async permissions() {
    return this.prisma.withElevated(
      (tx) => tx.permission.findMany({ orderBy: [{ category: 'asc' }, { key: 'asc' }] }),
      { transaction: false },
    );
  }

  async roles(query: AdminQueryDto): Promise<{ items: unknown[]; total: number }> {
    return this.prisma.withElevated(async (tx) => {
      const [rows, total] = await Promise.all([
        tx.role.findMany({
          orderBy: { createdAt: 'desc' },
          skip: (query.page - 1) * query.pageSize,
          take: query.pageSize,
          include: {
            organisation: { select: { name: true, slug: true } },
            _count: { select: { users: true, permissions: true } },
          },
        }),
        tx.role.count(),
      ]);
      return {
        total,
        items: rows.map((role) => ({
          id: role.id,
          name: role.name,
          description: role.description,
          isSystem: role.isSystem,
          organisation: role.organisation.name,
          organisationSlug: role.organisation.slug,
          memberCount: role._count.users,
          permissionCount: role._count.permissions,
          createdAt: role.createdAt.toISOString(),
        })),
      };
    }, { transaction: false });
  }

  async authEvents(query: AdminQueryDto) {
    return this.prisma.withElevated(async (tx) => {
      const where: Prisma.AuthenticationEventWhereInput = {
        ...(query.outcome ? { outcome: query.outcome as Prisma.AuthenticationEventWhereInput['outcome'] } : {}),
        ...(query.method ? { method: query.method as Prisma.AuthenticationEventWhereInput['method'] } : {}),
        ...(query.tenantId ? { tenantId: query.tenantId } : {}),
        ...(query.search ? { email: { contains: query.search } } : {}),
        ...(query.from || query.to
          ? {
              createdAt: {
                ...(query.from ? { gte: new Date(query.from) } : {}),
                ...(query.to ? { lte: new Date(query.to) } : {}),
              },
            }
          : {}),
      };
      const [rows, total] = await Promise.all([
        tx.authenticationEvent.findMany({
          where,
          orderBy: { createdAt: 'desc' },
          skip: (query.page - 1) * query.pageSize,
          take: query.pageSize,
        }),
        tx.authenticationEvent.count({ where }),
      ]);
      return {
        total,
        page: query.page,
        pageSize: query.pageSize,
        items: rows.map((row) => ({
          id: row.id,
          email: row.email,
          method: row.method,
          outcome: row.outcome,
          ip: row.ip,
          location: row.location,
          metadata: row.metadata,
          createdAt: row.createdAt.toISOString(),
        })),
      };
    }, { transaction: false });
  }

  async auditLogs(query: AdminQueryDto) {
    return this.prisma.withElevated(async (tx) => {
      const where: Prisma.AuditLogWhereInput = {
        ...(query.outcome ? { outcome: query.outcome as Prisma.AuditLogWhereInput['outcome'] } : {}),
        ...(query.action ? { action: { contains: query.action } } : {}),
        ...(query.tenantId ? { tenantId: query.tenantId } : {}),
        ...(query.search ? { actorEmail: { contains: query.search } } : {}),
        ...(query.from || query.to
          ? {
              createdAt: {
                ...(query.from ? { gte: new Date(query.from) } : {}),
                ...(query.to ? { lte: new Date(query.to) } : {}),
              },
            }
          : {}),
      };
      const [rows, total] = await Promise.all([
        tx.auditLog.findMany({
          where,
          orderBy: { createdAt: 'desc' },
          skip: (query.page - 1) * query.pageSize,
          take: query.pageSize,
        }),
        tx.auditLog.count({ where }),
      ]);
      return {
        total,
        page: query.page,
        pageSize: query.pageSize,
        items: rows.map((row) => ({
          id: row.id,
          tenantId: row.tenantId,
          actorEmail: row.actorEmail,
          action: row.action,
          resourceType: row.resourceType,
          resourceId: row.resourceId,
          outcome: row.outcome,
          ip: row.ip,
          correlationId: row.correlationId,
          createdAt: row.createdAt.toISOString(),
        })),
      };
    }, { transaction: false });
  }

  async createPlatformUser(
    dto: CreatePlatformUserDto,
    principal: RequestWithContext['principal'],
    request: RequestWithContext,
  ) {
    const passwordHash = await this.crypto.hashSecret(dto.password);
    let user;
    try {
      user = await this.prisma.withElevated((tx) =>
        tx.user.create({
          data: {
            email: dto.email.trim().toLowerCase(),
            username: dto.username?.trim() || null,
            passwordHash,
            globalRole: dto.globalRole,
            status: 'ACTIVE',
            emailVerifiedAt: new Date(),
            passwordChangedAt: new Date(),
          },
          select: {
            id: true,
            email: true,
            username: true,
            globalRole: true,
            status: true,
            createdAt: true,
          },
        }),
      );
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException({ code: ERROR_CODES.CONFLICT, message: 'Email or username already exists' });
      }
      throw error;
    }
    await this.audit.record({
      actorUserId: principal?.userId,
      actorEmail: principal?.email,
      action: 'platform.user.created',
      resourceType: 'user',
      resourceId: user.id,
      newValues: { email: user.email, globalRole: user.globalRole },
      request,
    });
    return user;
  }

  async updatePlatformUserRole(
    userId: string,
    dto: UpdatePlatformUserRoleDto,
    principal: RequestWithContext['principal'],
    request: RequestWithContext,
  ) {
    const existing = await this.prisma.withElevated((tx) =>
      tx.user.findFirst({
        where: { id: userId, globalRole: { not: null }, deletedAt: null },
        select: { id: true, globalRole: true },
      }),
    );
    if (!existing) throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Platform user not found' });
    const user = await this.prisma.withElevated(async (tx) => {
      return tx.user.update({
        where: { id: userId },
        data: { globalRole: dto.globalRole },
        select: { id: true, email: true, globalRole: true, status: true },
      });
    });
    await this.audit.record({
      actorUserId: principal?.userId,
      actorEmail: principal?.email,
      action: 'platform.user.role_changed',
      resourceType: 'user',
      resourceId: user.id,
      previousValues: { globalRole: existing.globalRole },
      newValues: { globalRole: dto.globalRole },
      request,
    });
    return user;
  }

  async rotatePin(userId: string, dto: RotatePinDto, principal: RequestWithContext['principal'], request: RequestWithContext) {
    const pinHash = await this.crypto.hashSecret(dto.newPin);
    const unlockedUser: Array<{ email: string; username: string | null }> = [];
    await this.prisma.withElevated(async (tx) => {
      const user = await tx.user.findFirst({ where: { id: userId, globalRole: 'SUPER_ADMIN', deletedAt: null } });
      if (!user) throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Super Admin not found' });
      unlockedUser.push({ email: user.email, username: user.username });
      await tx.superAdminCredential.upsert({
        where: { userId },
        update: { pinHash, pinUpdatedAt: new Date(), rotationRequired: false, failedAttempts: 0, lockedUntil: null },
        create: { userId, pinHash },
      });
    });
    // A PIN rotation also lifts a PIN lockout; drop the matching Redis counter.
    await this.clearLockoutCounters({ userId, ...unlockedUser[0] });
    await this.audit.record({
      actorUserId: principal?.userId,
      actorEmail: principal?.email,
      action: 'platform.super_admin.pin_rotated',
      resourceType: 'super_admin_credential',
      resourceId: userId,
      newValues: { rotated: true },
      request,
    });
    return { success: true };
  }

  /** Best-effort; a missing Redis dependency must never fail an unlock. */
  private async clearLockoutCounters(identity: { userId: string; email?: string | null; username?: string | null }) {
    await this.rateLimit?.clearUserFailures?.(identity);
  }
}
