import ExcelJS from 'exceljs';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { basename } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Prisma, type Organisation } from '@prisma/client';
import {
  ERROR_CODES,
  ORGANISATION_DEPARTMENTS,
  PERMISSIONS,
  TENANT_ROLE_PERMISSIONS,
  isStrongPassword,
  type CandidateImportCredential,
  type CandidateImportPreview,
  type CandidateImportResult,
  type CandidateImportRowError,
  type CandidateView,
  type MemberView,
  type OrganisationDetail,
  type OrganisationView,
  type Principal,
  type PublicOrganisationOption,
  type RegisterOrganisationResult,
  type ResultDisplayConfig,
  type ReviewDecision,
  type RoleView,
  type StudentLoginConfig,
  type VerificationCriterion,
} from '@examnexus/shared';
import { PrismaService } from '../../database/prisma.service';
import { RedisService } from '../../database/redis.service';
import { CryptoService } from '../../common/crypto/crypto.service';
import { AuditService } from '../../common/services/audit.service';
import { RateLimitService } from '../../common/services/rate-limit.service';
import { NotificationDispatchService } from '../../common/services/notification-dispatch.service';
import { getStorageAdapter } from '../../common/storage/storage.factory';
import { STORAGE_ADAPTER, type StorageAdapter } from '../../common/storage/storage.types';
import { decodeProfileImage, profileImageMimeType } from '../../common/storage/profile-image';
import type { ProfileImageUploadDto } from '../../common/dto/profile-image.dto';
import { AuthService } from '../auth/auth.service';
import { e164PhoneOnly, normaliseMobileNumber } from '../../common/utils/phone';
import type { RequestWithContext } from '../../common/middleware/request-context.middleware';
import type {
  AcceptInvitationDto,
  AssignRolesDto,
  CandidateImportDto,
  CandidateImportPreviewDto,
  CreateCandidateDto,
  CreateDepartmentDto,
  CreateRoleDto,
  DocumentUploadDto,
  InviteUserDto,
  OrganisationQueryDto,
  PermanentlyDeleteOrganisationDto,
  RegisterDocumentDto,
  RegisterOrganisationDto,
  ReviewOrganisationDto,
  UpdateDepartmentDto,
  UpdateOrganisationDto,
  UpdateResultDisplayConfigDto,
  UpdateStudentLoginConfigDto,
  UpdateUserStatusDto,
  UpdateOrganisationUserDto,
  VerificationDocumentType,
} from './dto/organisation.dto';
import { VERIFICATION_DOCUMENT_TYPES } from './dto/organisation.dto';
import { assessOrganisationVerification } from './verification-policy';
import {
  normalizeCandidateImportRows,
  parseCandidateSpreadsheet,
  previewCandidateImport as buildCandidateImportPreview,
} from './candidate-import';
import {
  normalizeResultDisplayConfig,
  normalizeStudentLoginConfig,
} from '../examinations/result-config';
import {
  deriveExaminationPassword,
  examinationLoginConfigHash,
  normalizeExaminationStudentLoginConfig,
} from '../examinations/student-login-config';

const STATUS_BY_DECISION: Record<ReviewDecision, string> = {
  APPROVE: 'APPROVED',
  REJECT: 'REJECTED',
  REQUEST_INFO: 'VERIFICATION_REQUIRED',
  SUSPEND: 'SUSPENDED',
  REACTIVATE: 'APPROVED',
  RE_REGISTER: 'RE_REGISTRATION_REQUIRED',
  BLACKLIST: 'BLACKLISTED',
  DISABLE: 'DISABLED',
};

const DECISION_LABELS: Record<ReviewDecision, string> = {
  APPROVE: 'Approved',
  REJECT: 'Rejected',
  REQUEST_INFO: 'More Information Requested',
  SUSPEND: 'Suspended',
  REACTIVATE: 'Reactivated',
  RE_REGISTER: 'Re-registration Required',
  BLACKLIST: 'Blacklisted',
  DISABLE: 'Disabled',
};

const DECISION_NEXT_STEPS: Record<ReviewDecision, string> = {
  APPROVE: 'You can now sign in to ExamNexus and start configuring departments, staff, and examinations.',
  REJECT: 'Your organisation application was rejected and access has been disabled. Contact support if you need clarification.',
  REQUEST_INFO: 'Please provide the requested verification details so our review team can continue processing your application.',
  SUSPEND: 'Organisation access is temporarily suspended until review and manual reinstatement by the platform administrator.',
  REACTIVATE: 'Organisation access has been restored. All existing organisation data remains intact.',
  RE_REGISTER: 'Please submit a fresh organisation registration with updated and accurate verification details.',
  BLACKLIST: 'Organisation access has been blacklisted across all admin and staff accounts until lifted by the platform administrator.',
  DISABLE: 'Organisation access has been disabled across all admin and staff accounts. Existing data is preserved.',
};

/** MySQL stores the former Postgres `String[]` columns as JSON. */
function readDocumentKeys(value: Prisma.JsonValue | null | undefined): string[] {
  return Array.isArray(value) ? value.filter((key): key is string => typeof key === 'string') : [];
}

function readCriteria(value: Prisma.JsonValue | null | undefined): VerificationCriterion[] {
  if (!Array.isArray(value)) return [];
  const criteria: VerificationCriterion[] = [];
  for (const item of value) {
    const record = item as Record<string, unknown>;
    if (typeof record.key === 'string' && typeof record.passed === 'boolean') {
      criteria.push({
        key: record.key,
        passed: record.passed,
        detail: typeof record.detail === 'string' ? record.detail : '',
      });
    }
  }
  return criteria;
}

/** Providers require E.164 numbers; anything else is skipped rather than guessed. */
function e164(value: string | null | undefined): string | null {
  return e164PhoneOnly(value);
}

const VERIFICATION_TEMPLATE_KEYS = {
  submitted: 'verification.submitted.email',
  approved: {
    EMAIL: 'verification.approved.email',
    SMS: 'verification.approved.sms',
    WHATSAPP: 'verification.approved.whatsapp',
  },
  reactivated: {
    EMAIL: 'verification.reactivated.email',
    SMS: 'verification.reactivated.sms',
    WHATSAPP: 'verification.reactivated.whatsapp',
  },
} as const;

/** Tenant roles must never be able to carry platform-wide permissions. */
function assertTenantPermissionKeys(keys: readonly string[]): void {
  const unique = [...new Set(keys)];
  if (unique.some((key) => !key.startsWith('org.'))) {
    throw new BadRequestException({
      code: ERROR_CODES.VALIDATION_ERROR,
      message: 'Tenant roles may only contain organisation-scoped permissions',
    });
  }
}

/** Belt-and-braces guard for callers that bypass the DTO validation pipe. */
function assertVerificationDocumentType(documentType: string): void {
  if (!VERIFICATION_DOCUMENT_TYPES.includes(documentType as VerificationDocumentType)) {
    throw new BadRequestException({
      code: ERROR_CODES.VALIDATION_ERROR,
      message: `documentType must be one of ${VERIFICATION_DOCUMENT_TYPES.join(', ')}`,
    });
  }
}

/** Belt-and-braces check for callers that bypass DTO validation. */
function parseRestrictionEnd(value: string | undefined): Date {
  const parsed = value ? new Date(value) : null;
  if (!parsed || !Number.isFinite(parsed.getTime()) || parsed.getTime() <= Date.now()) {
    throw new BadRequestException({
      code: ERROR_CODES.VALIDATION_ERROR,
      message: 'A temporary restriction requires a future end time',
    });
  }
  return parsed;
}

function isSafeFileName(value: string): boolean {
  return (
    Boolean(value) &&
    value !== '.' &&
    value !== '..' &&
    !value.includes('/') &&
    !value.includes('\\') &&
    !value.includes('..') &&
    !value.includes('\0') &&
    !/^[A-Za-z]:/.test(value) &&
    basename(value) === value
  );
}

/** Object keys are single path segments: separators and traversal are never accepted. */
function assertSafeObjectKey(objectKey: string): void {
  if (!isSafeFileName(objectKey)) {
    throw new BadRequestException({
      code: ERROR_CODES.VALIDATION_ERROR,
      message: 'Invalid document key',
    });
  }
}

/** Keep the download filename equal to the stored UUID portion of the key. */
function documentFileName(objectKey: string): string {
  const prefix = VERIFICATION_DOCUMENT_TYPES.find((type) => objectKey.startsWith(`${type}_`));
  return prefix ? objectKey.slice(prefix.length + 1) : objectKey;
}

/**
 * Historical uploads stored `<prefix>/<uuid>` as the object key but wrote the
 * file as `<prefix>_<uuid>`. Only these exact prefixes are grandfathered for
 * downloads; new uploads must keep using single-segment keys.
 */
const LEGACY_DOCUMENT_PREFIXES = [...VERIFICATION_DOCUMENT_TYPES, 'verification'] as const;

interface ResolvedDocumentKey {
  /** Filename inside the tenant's storage directory. */
  fileName: string;
  /** Name returned to the client. */
  downloadName: string;
}

interface DeletionStorageTarget {
  tenantId: string;
  fileName: string;
}

function readDeletionStorageTargets(value: Prisma.JsonValue): DeletionStorageTarget[] {
  if (!Array.isArray(value)) throw new Error('Organisation deletion storage targets are invalid');
  return value.map((item) => {
    if (
      typeof item !== 'object' ||
      item === null ||
      Array.isArray(item) ||
      typeof item.tenantId !== 'string' ||
      typeof item.fileName !== 'string'
    ) {
      throw new Error('Organisation deletion storage target is invalid');
    }
    return { tenantId: item.tenantId, fileName: item.fileName };
  });
}

function toDeletionJsonTargets(targets: DeletionStorageTarget[]): Prisma.InputJsonArray {
  return targets.map((target): Prisma.InputJsonObject => ({
    tenantId: target.tenantId,
    fileName: target.fileName,
  }));
}

function legacyDocumentKey(objectKey: string): ResolvedDocumentKey | null {
  if (typeof objectKey !== 'string' || !objectKey) return null;
  const separator = objectKey.indexOf('/');
  if (separator <= 0 || separator !== objectKey.lastIndexOf('/')) return null;
  const prefix = objectKey.slice(0, separator);
  const tail = objectKey.slice(separator + 1);
  if (!LEGACY_DOCUMENT_PREFIXES.includes(prefix as (typeof LEGACY_DOCUMENT_PREFIXES)[number]))
    return null;
  if (!isSafeFileName(tail) || !isSafeFileName(prefix)) return null;
  return { fileName: `${prefix}_${tail}`, downloadName: tail };
}

function resolveDocumentKey(objectKey: string): ResolvedDocumentKey {
  const legacy = legacyDocumentKey(objectKey);
  if (legacy) return legacy;
  assertSafeObjectKey(objectKey);
  return { fileName: objectKey, downloadName: documentFileName(objectKey) };
}

@Injectable()
export class OrganisationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly crypto: CryptoService,
    private readonly audit: AuditService,
    private readonly auth: AuthService,
    private readonly config: ConfigService,
    // Optional so Redis-less unit tests can construct the service; all
    // failure-counter resets are best-effort.
    @Optional() private readonly rateLimit?: RateLimitService,
    // Optional for legacy unit-test constructors; DI supplies the configured
    // local/S3 adapter in the application and health check paths.
    @Inject(STORAGE_ADAPTER) @Optional() private readonly storageAdapter?: StorageAdapter,
    // Optional in focused tests; production DI supplies the shared dispatcher.
    @Optional() private readonly notifications?: NotificationDispatchService,
  ) {}

  /** Public aggregate used by the landing page. No contact or tenant data is exposed. */
  async topExamProviders(): Promise<Array<{ id: string; name: string; examsConducted: number }>> {
    return this.prisma.withElevated(async (tx) => {
      const organisations = await tx.organisation.findMany({
        where: { status: 'APPROVED', deletedAt: null },
        select: {
          id: true,
          name: true,
          _count: { select: { examinations: { where: { status: 'COMPLETED' } } } },
        },
      });
      return organisations
        .map((organisation) => ({
          id: organisation.id,
          name: organisation.name,
          examsConducted: organisation._count.examinations,
        }))
        .filter((organisation) => organisation.examsConducted > 0)
        .sort((a, b) => b.examsConducted - a.examsConducted || a.name.localeCompare(b.name))
        .slice(0, 6);
    });
  }

  private get storage(): StorageAdapter {
    return this.storageAdapter ?? getStorageAdapter(this.config);
  }

  // -------------------------------------------------------------------------
  // Registration and verification
  // -------------------------------------------------------------------------

  async register(dto: RegisterOrganisationDto): Promise<RegisterOrganisationResult> {
    const officialEmail = dto.officialEmail.toLowerCase().trim();
    const adminEmail = (dto.admin.email ?? dto.officialEmail).toLowerCase().trim();
    const documents = dto.documents ?? [];
    this.assertRegistrationDocuments(documents);
    const trimmedPhone = dto.contactPhone.trim();
    const normalisedPhone =
      normaliseMobileNumber(trimmedPhone, dto.contactCountryCode) ??
      normaliseMobileNumber(trimmedPhone, dto.address?.country);
    if (dto.contactCountryCode && !normalisedPhone) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Enter a valid mobile number for the selected country code',
      });
    }
    const storedPhone = normalisedPhone ?? trimmedPhone;

    const conflict = await this.prisma.withElevated(async (tx) => {
      const org = await tx.organisation.findFirst({
        where: {
          OR: [
            { officialEmail },
            ...(dto.registrationNumber ? [{ registrationNumber: dto.registrationNumber }] : []),
          ],
        },
      });
      const user = await tx.user.findUnique({ where: { email: adminEmail } });
      return Boolean(org || user);
    });
    if (conflict) {
      throw new ConflictException({
        code: ERROR_CODES.CONFLICT,
        message: 'An organisation or administrator with these details already exists',
      });
    }

    const passwordHash = await this.crypto.hashSecret(dto.admin.password);
    const organisation = await this.prisma.withElevated(async (tx) => {
      // The slug is derived server-side; registration no longer requires one.
      const slug = await this.generateUniqueSlug(tx, dto.name);
      const created = await tx.organisation.create({
        data: {
          name: dto.name.trim(),
          legalName: dto.legalName.trim(),
          slug,
          officialEmail,
          contactPhone: storedPhone,
          registrationNumber: dto.registrationNumber,
          website: dto.website.trim(),
          totalStudents: dto.totalStudents,
          address: dto.address as unknown as Prisma.InputJsonValue,
          status: 'DRAFT',
        },
      });
      const departments = await this.seedDepartments(tx, created.id);
      const admin = await tx.user.create({
        data: {
          tenantId: created.id,
          email: adminEmail,
          passwordHash,
          status: 'PENDING_VERIFICATION',
        },
      });
      await tx.userProfile.create({
        data: {
          tenantId: created.id,
          userId: admin.id,
          firstName: dto.admin.firstName,
          lastName: dto.admin.lastName,
          phone: storedPhone,
          designation: 'Organisation Administrator',
        },
      });
      await tx.organisationMembership.create({
        data: {
          tenantId: created.id,
          userId: admin.id,
          isPrimary: true,
          status: 'ACTIVE',
          joinedAt: new Date(),
          departmentId: departments.get('MANAGEMENT') ?? null,
        },
      });
      await tx.subscription.create({
        data: {
          tenantId: created.id,
          plan: 'TRIAL',
          status: 'TRIAL',
          trialEndsAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
        },
      });
      const roleIds = await this.seedRoles(tx, created.id, admin.id);
      const adminRoleId = roleIds.get('ORG_ADMIN');
      if (!adminRoleId) throw new Error('ORG_ADMIN role seed failed');
      await tx.userRole.create({
        data: { tenantId: created.id, userId: admin.id, roleId: adminRoleId },
      });
      return created;
    });

    // Uploaded object keys are the only accepted evidence. Client-supplied
    // document keys are deliberately ignored.
    try {
      const documentKeys = documents.length
        ? await this.storeRegistrationDocuments(organisation.id, documents)
        : [];
      const assessment = assessOrganisationVerification({
        name: organisation.name,
        legalName: organisation.legalName,
        officialEmail,
        registrationNumber: dto.registrationNumber ?? null,
        contactPhone: dto.contactPhone,
        website: dto.website,
        totalStudents: dto.totalStudents,
        documentKeys,
        adminName: `${dto.admin.firstName} ${dto.admin.lastName}`.trim(),
      });
      const status: 'UNDER_REVIEW' | 'SUBMITTED' = assessment.manualReviewRequired
        ? 'UNDER_REVIEW'
        : 'SUBMITTED';

      await this.prisma.withElevated(async (tx) => {
        await tx.organisation.update({
          where: { id: organisation.id },
          data: { status, verificationSubmittedAt: new Date() },
        });
        await tx.organisationVerification.create({
          data: {
            tenantId: organisation.id,
            stage: 'INITIAL',
            status: 'PENDING',
            decisionSource: 'DETERMINISTIC_SUPPORT',
            riskLevel: assessment.riskLevel,
            manualReviewRequired: assessment.manualReviewRequired,
            criteria: assessment.criteria as unknown as Prisma.InputJsonValue,
            documentKeys: documentKeys as unknown as Prisma.InputJsonValue,
            notes: 'Submitted through the public onboarding form',
          },
        });
        const primaryMembership = await tx.organisationMembership.findFirst({
          where: { tenantId: organisation.id, isPrimary: true },
          select: { userId: true },
        });
        await tx.notification.create({
          data: {
            tenantId: organisation.id,
            userId: primaryMembership?.userId ?? null,
            channel: 'EMAIL',
            templateKey: VERIFICATION_TEMPLATE_KEYS.submitted,
            recipient: adminEmail,
            subject: 'ExamNexus organisation registration received',
            body: `Organisation ${organisation.name} (${organisation.slug}) was submitted for verification. Risk level: ${assessment.riskLevel}. Reviewer action is recorded in the admin verification queue.`,
          },
        });
      });

      await this.audit.record({
        actorUserId: null,
        actorEmail: adminEmail,
        tenantId: organisation.id,
        action: 'organisation.register',
        resourceType: 'organisation',
        resourceId: organisation.id,
        newValues: { name: organisation.name, slug: organisation.slug, status },
      });

      let emailToken: string | undefined;
      try {
        emailToken = await this.auth.issueEmailVerification(
          await this.primaryAdminId(organisation.id),
          organisation.id,
        );
      } catch {
        // Registration is already persisted; a missing dev token must not block onboarding.
      }
      const dev = this.config.get<string>('app.environment') !== 'production';
      return {
        organisationId: organisation.id,
        slug: organisation.slug,
        status,
        ...(dev && emailToken ? { emailVerificationToken: emailToken } : {}),
        ...(dev
          ? {}
          : { note: 'Registration recorded for verification. You will be notified after review.' }),
      };
    } catch (error) {
      // Avoid leaving a partially-created organisation that blocks retries with a conflict.
      await this.prisma
        .withElevated((tx) => tx.organisation.delete({ where: { id: organisation.id } }))
        .catch(() => undefined);
      throw error;
    }
  }

  /**
   * Derives a URL-safe slug from the organisation name. Slugs are an internal
   * routing concern, so registration never asks the applicant for one.
   */
  private async generateUniqueSlug(tx: Prisma.TransactionClient, name: string): Promise<string> {
    const base =
      name
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 100) || 'organisation';

    for (let suffix = 1; suffix <= 1_000; suffix += 1) {
      const candidate = (suffix === 1 ? base : `${base}-${suffix}`).slice(0, 120);
      const existing = await tx.organisation.findFirst({
        where: { slug: candidate },
        select: { id: true },
      });
      if (!existing) return candidate;
    }
    throw new ConflictException({
      code: ERROR_CODES.CONFLICT,
      message: 'Could not allocate a unique organisation slug',
    });
  }

  async acceptInvitation(dto: AcceptInvitationDto): Promise<{ success: true }> {
    const key = `invite:${this.crypto.sha256(dto.token)}`;
    const raw = await this.redis.client.get(key);
    if (!raw) {
      throw new ForbiddenException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Invitation is invalid or expired',
      });
    }
    const { userId, tenantId } = JSON.parse(raw) as { userId: string; tenantId: string };
    const passwordHash = await this.crypto.hashSecret(dto.password);
    const activated = await this.prisma.withElevated((tx) =>
      tx.user.update({
        where: { id: userId },
        data: {
          passwordHash,
          status: 'ACTIVE',
          emailVerifiedAt: new Date(),
          passwordChangedAt: new Date(),
        },
      }),
    );
    await this.clearLockoutCounters({
      userId,
      email: activated.email,
      username: activated.username,
    });
    await this.audit.record({
      actorUserId: userId,
      tenantId,
      action: 'user.accept_invitation',
      resourceType: 'user',
      resourceId: userId,
    });
    await this.redis.client.del(key);
    return { success: true };
  }

  async findBySlug(slug: string): Promise<OrganisationView> {
    const organisation = await this.prisma.withElevated((tx) =>
      tx.organisation.findFirst({ where: { slug: slug.toLowerCase(), deletedAt: null } }),
    );
    if (!organisation)
      throw new NotFoundException({
        code: ERROR_CODES.NOT_FOUND,
        message: 'Organisation not found',
      });
    return this.toOrganisationView(organisation);
  }

  async listPublicApprovedOrganisations(): Promise<Array<{ id: string; name: string; slug: string }>> {
    return this.prisma.withElevated((tx) =>
      tx.organisation.findMany({
        where: { status: 'APPROVED', deletedAt: null },
        orderBy: { name: 'asc' },
        select: { id: true, name: true, slug: true },
      }),
    );
  }

  async listPublicOrganisationDepartments(slugOrId: string): Promise<{
    organisationId: string;
    organisationName: string;
    organisationSlug: string;
    departments: Array<{ id: string; code: string | null; name: string }>;
    roles: Array<{ id: string; name: string }>;
  }> {
    const clean = slugOrId.trim();
    const organisation = await this.prisma.withElevated((tx) =>
      tx.organisation.findFirst({
        where: {
          status: 'APPROVED',
          deletedAt: null,
          OR: [{ slug: clean.toLowerCase() }, { id: clean }],
        },
        select: { id: true, name: true, slug: true },
      }),
    );
    if (!organisation) {
      throw new NotFoundException({
        code: ERROR_CODES.NOT_FOUND,
        message: 'Approved organisation not found',
      });
    }
    const [departments, roles] = await this.prisma.withTenant(organisation.id, (tx) =>
      Promise.all([
        tx.department.findMany({
          where: { tenantId: organisation.id },
          orderBy: { name: 'asc' },
          select: { id: true, code: true, name: true },
        }),
        tx.role.findMany({
          where: {
            tenantId: organisation.id,
            name: { notIn: ['CANDIDATE', 'ORG_ADMIN'] },
          },
          orderBy: { name: 'asc' },
          select: { id: true, name: true },
        }),
      ]),
    );
    return {
      organisationId: organisation.id,
      organisationName: organisation.name,
      organisationSlug: organisation.slug,
      departments,
      roles,
    };
  }

  async list(
    query: OrganisationQueryDto,
  ): Promise<{ items: OrganisationView[]; total: number; page: number; pageSize: number }> {
    const where: Prisma.OrganisationWhereInput = {
      deletedAt: null,
      ...(query.status ? { status: query.status as Prisma.OrganisationWhereInput['status'] } : {}),
      ...(query.search
        ? {
            OR: [
              { name: { contains: query.search } },
              { slug: { contains: query.search } },
              { officialEmail: { contains: query.search } },
              { registrationNumber: { contains: query.search } },
            ],
          }
        : {}),
    };
    return this.prisma.withElevated(async (tx) => {
      const [rows, total] = await Promise.all([
        tx.organisation.findMany({
          where,
          orderBy: { createdAt: 'desc' },
          skip: (query.page - 1) * query.pageSize,
          take: query.pageSize,
        }),
        tx.organisation.count({ where }),
      ]);
      return {
        items: rows.map((row) => this.toOrganisationView(row)),
        total,
        page: query.page,
        pageSize: query.pageSize,
      };
    });
  }

  async detail(id: string): Promise<OrganisationDetail> {
    const organisation = await this.prisma.withElevated(async (tx) => {
      const row = await tx.organisation.findFirst({
        where: { id, deletedAt: null },
        include: {
          verifications: { orderBy: { createdAt: 'desc' } },
          statusHistories: { orderBy: { createdAt: 'desc' }, take: 50 },
        },
      });
      if (!row) return null;
      const [users, members, candidates, examinations, integrations] = await Promise.all([
        tx.user.count({ where: { tenantId: id } }),
        tx.organisationMembership.count({ where: { tenantId: id } }),
        tx.candidate.count({ where: { tenantId: id } }),
        tx.examination.count({ where: { tenantId: id } }),
        tx.integration.count({ where: { tenantId: id } }),
      ]);
      return { row, counts: { users, members, candidates, examinations, integrations } };
    });
    if (!organisation)
      throw new NotFoundException({
        code: ERROR_CODES.NOT_FOUND,
        message: 'Organisation not found',
      });
    return {
      ...this.toOrganisationView(organisation.row),
      verifications: organisation.row.verifications.map((item) => ({
        id: item.id,
        stage: item.stage,
        status: item.status,
        decision: item.decision,
        decisionSource: item.decisionSource,
        reason: item.reason,
        riskLevel: item.riskLevel,
        manualReviewRequired: item.manualReviewRequired,
        criteria: readCriteria(item.criteria),
        documentKeys: readDocumentKeys(item.documentKeys),
        notes: item.notes,
        reviewerId: item.reviewerId,
        reviewedAt: item.reviewedAt?.toISOString() ?? null,
        createdAt: item.createdAt.toISOString(),
      })),
      statusHistory: (organisation.row.statusHistories ?? []).map((entry) => ({
        id: entry.id,
        decision: entry.decision,
        previousStatus: entry.previousStatus,
        newStatus: entry.newStatus,
        reason: entry.reason,
        suspendedUntil: entry.suspendedUntil?.toISOString() ?? null,
        actorEmail: entry.actorEmail,
        createdAt: entry.createdAt.toISOString(),
      })),
      counts: organisation.counts,
    };
  }

  async permanentlyDelete(
    id: string,
    dto: PermanentlyDeleteOrganisationDto,
    principal: Principal,
    request: RequestWithContext,
  ): Promise<{ deletionJobId: string; status: 'COMPLETED' }> {
    if (!dto.backupVerified || dto.confirmationPhrase !== 'PERMANENTLY DELETE') {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Confirm the verified backup and enter the required deletion phrase',
      });
    }

    const preparedJob = await this.prisma.withElevated(async (tx) => {
      const organisation = await tx.organisation
        .update({
          where: { id },
          data: { updatedAt: new Date() },
          select: { id: true, slug: true, status: true, logoKey: true },
        })
        .catch((error: unknown) => {
          if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
            throw new NotFoundException({
              code: ERROR_CODES.NOT_FOUND,
              message: 'Organisation not found',
            });
          }
          throw error;
        });

      if (!['REJECTED', 'BLACKLISTED', 'DISABLED', 'RE_REGISTRATION_REQUIRED'].includes(organisation.status)) {
        throw new ConflictException({
          code: ERROR_CODES.CONFLICT,
          message: 'Reject, disable, blacklist, or mark the organisation for re-registration before permanent deletion',
        });
      }
      if (organisation.slug !== dto.confirmedSlug.trim()) {
        throw new BadRequestException({
          code: ERROR_CODES.VALIDATION_ERROR,
          message: 'The confirmation slug does not match this organisation',
        });
      }

      const existing = await tx.organisationDeletionJob.findFirst({
        where: { tenantId: id, status: { not: 'COMPLETED' } },
        orderBy: { requestedAt: 'desc' },
      });
      if (existing) {
        return tx.organisationDeletionJob.update({
          where: { id: existing.id },
          data: {
            backupReference: dto.backupReference.trim(),
            requestedBy: principal.userId,
          },
        });
      }

      const storageTargets = await this.collectDeletionStorageTargets(tx, id, organisation.logoKey);
      return tx.organisationDeletionJob.create({
        data: {
          tenantId: id,
          organisationSlug: organisation.slug,
          requestedBy: principal.userId,
          backupReference: dto.backupReference.trim(),
          storageTargets: toDeletionJsonTargets(storageTargets),
        },
      });
    });

    await this.audit.record({
      actorUserId: principal.userId,
      actorEmail: principal.email,
      tenantId: null,
      action: 'organisation.permanent_delete.requested',
      resourceType: 'organisation',
      resourceId: id,
      newValues: {
        deletionJobId: preparedJob.id,
        slug: preparedJob.organisationSlug,
        backupReference: preparedJob.backupReference,
      },
      request,
    });

    await this.processOrganisationDeletion(preparedJob.id, principal, request);
    return { deletionJobId: preparedJob.id, status: 'COMPLETED' };
  }

  async organisationDeletionStatus(tenantId: string): Promise<{
    deletionJobId: string;
    status: string;
    attemptCount: number;
    lastError: string | null;
    requestedAt: string;
    updatedAt: string;
    completedAt: string | null;
  } | null> {
    const job = await this.prisma.withElevated((tx) =>
      tx.organisationDeletionJob.findFirst({
        where: { tenantId },
        orderBy: { requestedAt: 'desc' },
        select: {
          id: true,
          status: true,
          attemptCount: true,
          lastError: true,
          requestedAt: true,
          updatedAt: true,
          completedAt: true,
        },
      }),
    );
    if (!job) return null;
    return {
      deletionJobId: job.id,
      status: job.status,
      attemptCount: job.attemptCount,
      lastError: job.lastError,
      requestedAt: job.requestedAt.toISOString(),
      updatedAt: job.updatedAt.toISOString(),
      completedAt: job.completedAt?.toISOString() ?? null,
    };
  }

  private async collectDeletionStorageTargets(
    tx: Prisma.TransactionClient,
    tenantId: string,
    logoKey: string | null,
  ): Promise<DeletionStorageTarget[]> {
    const [fileObjects, verifications, candidates, certificates, profiles, roles, identities] =
      await Promise.all([
      tx.fileObject.findMany({ where: { tenantId }, select: { objectKey: true } }),
      tx.organisationVerification.findMany({ where: { tenantId }, select: { documentKeys: true } }),
      tx.candidate.findMany({ where: { tenantId }, select: { photoIdKey: true, userId: true } }),
      tx.certificate.findMany({ where: { tenantId }, select: { pdfKey: true } }),
      tx.userProfile.findMany({ where: { tenantId }, select: { userId: true } }),
      tx.userRole.findMany({ where: { tenantId }, select: { userId: true } }),
      tx.userIdentity.findMany({ where: { tenantId }, select: { userId: true } }),
    ]);

    const relatedUserIds = [
      ...new Set([
        ...candidates.flatMap((candidate) => (candidate.userId ? [candidate.userId] : [])),
        ...profiles.map((profile) => profile.userId),
        ...roles.map((role) => role.userId),
        ...identities.map((identity) => identity.userId),
      ]),
    ];
    const users = await tx.user.findMany({
      where: {
        OR: [
          { tenantId },
          { memberships: { some: { tenantId } } },
          ...(relatedUserIds.length ? [{ id: { in: relatedUserIds } }] : []),
        ],
      },
      select: {
        id: true,
        tenantId: true,
        globalRole: true,
        profile: { select: { avatarKey: true } },
      },
    });
    const memberships = users.length
      ? await tx.organisationMembership.findMany({
          where: { userId: { in: users.map((user) => user.id) }, tenantId: { not: tenantId } },
          orderBy: [{ isPrimary: 'desc' }, { createdAt: 'asc' }],
          select: { userId: true, tenantId: true, isPrimary: true },
        })
      : [];
    const otherCandidates = users.length
      ? await tx.candidate.findMany({
          where: { userId: { in: users.map((user) => user.id) }, tenantId: { not: tenantId } },
          select: { userId: true, tenantId: true },
        })
      : [];
    const sharedUserIds = new Set([
      ...memberships.map((membership) => membership.userId),
      ...otherCandidates.flatMap((candidate) => (candidate.userId ? [candidate.userId] : [])),
      ...users.filter((user) => user.tenantId && user.tenantId !== tenantId).map((user) => user.id),
    ]);

    const targets = new Map<string, DeletionStorageTarget>();
    const addTarget = (scopeId: string, key: string | null | undefined) => {
      if (!key) return;
      const fileName = resolveDocumentKey(key).fileName;
      targets.set(`${scopeId}\0${fileName}`, { tenantId: scopeId, fileName });
    };

    addTarget(tenantId, logoKey);
    for (const file of fileObjects) addTarget(tenantId, file.objectKey);
    for (const verification of verifications) {
      for (const key of readDocumentKeys(verification.documentKeys)) addTarget(tenantId, key);
    }
    for (const candidate of candidates) addTarget(tenantId, candidate.photoIdKey);
    for (const certificate of certificates) addTarget(tenantId, certificate.pdfKey);

    for (const user of users) {
      if (user.globalRole === null && !sharedUserIds.has(user.id)) {
        addTarget(user.id, user.profile?.avatarKey);
      }
    }
    return [...targets.values()];
  }

  private async processOrganisationDeletion(
    jobId: string,
    principal: Principal,
    request: RequestWithContext,
  ): Promise<void> {
    const staleBefore = new Date(Date.now() - 10 * 60_000);
    const claimed = await this.prisma.withElevated((tx) =>
      tx.organisationDeletionJob.updateMany({
        where: {
          id: jobId,
          OR: [
            { status: { in: ['PENDING', 'FAILED'] } },
            { status: 'PROCESSING', updatedAt: { lt: staleBefore } },
          ],
        },
        data: { status: 'PROCESSING', attemptCount: { increment: 1 }, lastError: null },
      }),
    );
    if (claimed.count !== 1) {
      const job = await this.prisma.withElevated((tx) =>
        tx.organisationDeletionJob.findUnique({ where: { id: jobId }, select: { status: true } }),
      );
      if (job?.status === 'COMPLETED') return;
      throw new ConflictException({
        code: ERROR_CODES.CONFLICT,
        message: 'This deletion is already processing; wait before retrying',
      });
    }

    const job = await this.prisma.withElevated((tx) =>
      tx.organisationDeletionJob.findUnique({ where: { id: jobId } }),
    );
    if (!job)
      throw new NotFoundException({
        code: ERROR_CODES.NOT_FOUND,
        message: 'Deletion job not found',
      });
    let remainingTargets = readDeletionStorageTargets(job.storageTargets);
    while (remainingTargets.length) {
      const batch = remainingTargets.slice(0, 25);
      let failedIndex = -1;
      for (let index = 0; index < batch.length; index += 1) {
        try {
          await this.storage.delete(batch[index].tenantId, batch[index].fileName);
        } catch {
          failedIndex = index;
          break;
        }
      }

      if (failedIndex !== -1) {
        remainingTargets = [...batch.slice(failedIndex), ...remainingTargets.slice(batch.length)];
        await this.prisma.withElevated((tx) =>
          tx.organisationDeletionJob.update({
            where: { id: jobId },
            data: {
              status: 'FAILED',
              storageTargets: toDeletionJsonTargets(remainingTargets),
              lastError:
                'Object storage cleanup failed. Organisation records were retained; retry the deletion.',
            },
          }),
        );
        await this.audit.record({
          actorUserId: principal.userId,
          actorEmail: principal.email,
          tenantId: null,
          action: 'organisation.permanent_delete.failed',
          resourceType: 'organisation_deletion_job',
          resourceId: jobId,
          outcome: 'FAILURE',
          newValues: { remainingStorageObjects: remainingTargets.length },
          request,
        });
        throw new ServiceUnavailableException({
          code: ERROR_CODES.INTERNAL_ERROR,
          message:
            'Object storage cleanup failed. Organisation data is retained; retry using the same confirmation.',
          details: { deletionJobId: jobId },
        });
      }

      remainingTargets = remainingTargets.slice(batch.length);
      await this.prisma.withElevated((tx) =>
        tx.organisationDeletionJob.update({
          where: { id: jobId },
          data: { storageTargets: toDeletionJsonTargets(remainingTargets) },
        }),
      );
    }

    const restoredSharedUsers: Array<{ userId: string; email: string; username: string | null }> =
      [];
    try {
      await this.prisma.withElevated(
        async (tx) => {
          const currentJob = await tx.organisationDeletionJob.findUnique({ where: { id: jobId } });
          const organisation = await tx.organisation.findUnique({
            where: { id: job.tenantId },
            select: { id: true, slug: true, status: true },
          });
          if (
            !currentJob ||
            readDeletionStorageTargets(currentJob.storageTargets).length > 0 ||
            !organisation ||
            organisation.status !== 'REJECTED'
          ) {
            throw new ConflictException({
              code: ERROR_CODES.CONFLICT,
              message: 'Organisation deletion stopped because its status changed',
            });
          }

          const [tenantCandidates, tenantProfiles, tenantRoles, tenantIdentities] = await Promise.all([
            tx.candidate.findMany({
              where: { tenantId: job.tenantId },
              select: { id: true, userId: true },
            }),
            tx.userProfile.findMany({ where: { tenantId: job.tenantId }, select: { userId: true } }),
            tx.userRole.findMany({ where: { tenantId: job.tenantId }, select: { userId: true } }),
            tx.userIdentity.findMany({ where: { tenantId: job.tenantId }, select: { userId: true } }),
          ]);
          const tenantCandidateIds = tenantCandidates.map((candidate) => candidate.id);
          const relatedUserIds = [
            ...new Set([
              ...tenantCandidates.flatMap((candidate) => (candidate.userId ? [candidate.userId] : [])),
              ...tenantProfiles.map((profile) => profile.userId),
              ...tenantRoles.map((role) => role.userId),
              ...tenantIdentities.map((identity) => identity.userId),
            ]),
          ];
          const tenantUsers = await tx.user.findMany({
            where: {
              OR: [
                { tenantId: job.tenantId },
                { memberships: { some: { tenantId: job.tenantId } } },
                ...(relatedUserIds.length ? [{ id: { in: relatedUserIds } }] : []),
              ],
            },
            select: {
              id: true,
              tenantId: true,
              globalRole: true,
              status: true,
              organisationSuspensionPreviousStatus: true,
              email: true,
              username: true,
            },
          });
          const tenantUserIds = tenantUsers.map((user) => user.id);
          const otherMemberships = tenantUserIds.length
            ? await tx.organisationMembership.findMany({
                where: { userId: { in: tenantUserIds }, tenantId: { not: job.tenantId } },
                orderBy: [{ isPrimary: 'desc' }, { createdAt: 'asc' }],
                select: { userId: true, tenantId: true },
              })
            : [];
          const fallbackTenantByUser = new Map<string, string>();
          for (const user of tenantUsers) {
            if (user.tenantId && user.tenantId !== job.tenantId) {
              fallbackTenantByUser.set(user.id, user.tenantId);
            }
          }
          for (const membership of otherMemberships) {
            if (!fallbackTenantByUser.has(membership.userId)) {
              fallbackTenantByUser.set(membership.userId, membership.tenantId);
            }
          }
          const otherCandidates = tenantUserIds.length
            ? await tx.candidate.findMany({
                where: { userId: { in: tenantUserIds }, tenantId: { not: job.tenantId } },
                select: { userId: true, tenantId: true },
              })
            : [];
          for (const candidate of otherCandidates) {
            if (candidate.userId && !fallbackTenantByUser.has(candidate.userId)) {
              fallbackTenantByUser.set(candidate.userId, candidate.tenantId);
            }
          }
          const orphanUserIds = tenantUsers
            .filter((user) => user.globalRole === null && !fallbackTenantByUser.has(user.id))
            .map((user) => user.id);
          const notificationFilters: Prisma.NotificationWhereInput[] = [
            { tenantId: job.tenantId },
            ...(tenantCandidateIds.length ? [{ candidateId: { in: tenantCandidateIds } }] : []),
            ...(orphanUserIds.length ? [{ userId: { in: orphanUserIds } }] : []),
          ];

          await tx.authenticationEvent.deleteMany({ where: { tenantId: job.tenantId } });
          await tx.apiRequestLog.deleteMany({ where: { tenantId: job.tenantId } });
          await tx.apiKey.deleteMany({ where: { tenantId: job.tenantId } });
          await tx.webhookEvent.deleteMany({ where: { tenantId: job.tenantId } });
          await tx.notificationTemplate.deleteMany({ where: { tenantId: job.tenantId } });
          await tx.notification.deleteMany({ where: { OR: notificationFilters } });
          await tx.securityIncident.deleteMany({ where: { tenantId: job.tenantId } });
          await tx.securityAlert.deleteMany({ where: { tenantId: job.tenantId } });
          await tx.supportTicket.deleteMany({ where: { tenantId: job.tenantId } });
          await tx.auditLog.deleteMany({ where: { tenantId: job.tenantId } });
          await tx.userSession.deleteMany({ where: { tenantId: job.tenantId } });
          await tx.userRole.deleteMany({ where: { tenantId: job.tenantId } });
          await tx.rolePermission.deleteMany({ where: { tenantId: job.tenantId } });
          await tx.question.deleteMany({ where: { tenantId: job.tenantId } });
          if (orphanUserIds.length) {
            await tx.authenticationEvent.deleteMany({ where: { userId: { in: orphanUserIds } } });
            await tx.auditLog.updateMany({
              where: { tenantId: null, actorUserId: { in: orphanUserIds } },
              data: { actorUserId: null, actorEmail: null },
            });
          }

          for (const user of tenantUsers) {
            const fallbackTenant = fallbackTenantByUser.get(user.id);
            const preserveAccount = user.globalRole !== null || Boolean(fallbackTenant);
            if (!preserveAccount) continue;

            const tenantId = user.globalRole !== null ? null : fallbackTenant!;
            const restoredStatus =
              user.organisationSuspensionPreviousStatus === 'ACTIVE' ||
              user.organisationSuspensionPreviousStatus === 'PENDING_VERIFICATION'
                ? user.organisationSuspensionPreviousStatus
                : null;
            if (user.status === 'SUSPENDED' && restoredStatus) {
              restoredSharedUsers.push({
                userId: user.id,
                email: user.email,
                username: user.username,
              });
            }
            await tx.user.update({
              where: { id: user.id },
              data: {
                ...(user.tenantId === job.tenantId ? { tenantId } : {}),
                ...(user.status === 'SUSPENDED' && restoredStatus
                  ? {
                      status: restoredStatus,
                      organisationSuspensionPreviousStatus: null,
                      lockedUntil: null,
                      failedLoginCount: 0,
                    }
                  : {}),
              },
            });
            await tx.userProfile.updateMany({
              where: { userId: user.id, tenantId: job.tenantId },
              data: { tenantId },
            });
            await tx.userIdentity.updateMany({
              where: { userId: user.id, tenantId: job.tenantId },
              data: { tenantId },
            });
            await tx.mfaMethod.updateMany({
              where: { userId: user.id, tenantId: job.tenantId },
              data: { tenantId },
            });
            await tx.recoveryCode.updateMany({
              where: { userId: user.id, tenantId: job.tenantId },
              data: { tenantId },
            });
          }

          await tx.organisation.delete({ where: { id: job.tenantId } });

          if (orphanUserIds.length) {
            await tx.user.deleteMany({ where: { id: { in: orphanUserIds } } });
          }

          await this.audit.record({
            actorUserId: principal.userId,
            actorEmail: principal.email,
            tenantId: null,
            action: 'organisation.permanent_delete.completed',
            resourceType: 'organisation',
            resourceId: job.tenantId,
            newValues: {
              deletionJobId: jobId,
              slug: organisation.slug,
              backupReference: currentJob.backupReference,
            },
            request,
          });
          await tx.organisationDeletionJob.update({
            where: { id: jobId },
            data: {
              status: 'COMPLETED',
              storageTargets: toDeletionJsonTargets([]),
              lastError: null,
              completedAt: new Date(),
            },
          });
        },
        { timeout: 120_000 },
      );
    } catch (error) {
      await this.prisma.withElevated((tx) =>
        tx.organisationDeletionJob.updateMany({
          where: { id: jobId, status: 'PROCESSING' },
          data: {
            status: 'FAILED',
            lastError:
              'Database cleanup failed. Some storage objects may already be removed; retry the deletion.',
          },
        }),
      );
      await this.audit.record({
        actorUserId: principal.userId,
        actorEmail: principal.email,
        tenantId: null,
        action: 'organisation.permanent_delete.failed',
        resourceType: 'organisation_deletion_job',
        resourceId: jobId,
        outcome: 'FAILURE',
        newValues: { reason: 'database_cleanup_failed' },
        request,
      });
      throw error;
    }
    for (const user of restoredSharedUsers) {
      await this.clearLockoutCounters(user);
    }
  }

  async review(
    id: string,
    dto: ReviewOrganisationDto,
    principal: RequestWithContext['principal'],
    request: RequestWithContext,
  ): Promise<OrganisationDetail> {
    const current = await this.detail(id);
    const nextStatus = STATUS_BY_DECISION[dto.decision];
    const approved = dto.decision === 'APPROVE' || dto.decision === 'REACTIVATE';
    const blocksOrgAccess = ['SUSPEND', 'REJECT', 'DISABLE', 'BLACKLIST', 'RE_REGISTER'].includes(dto.decision);
    let suspendedUntil: Date | null = null;
    if (dto.decision === 'SUSPEND') {
      if (!dto.reason?.trim()) {
        throw new BadRequestException({
          code: ERROR_CODES.VALIDATION_ERROR,
          message: 'Record a reviewer reason before applying a temporary restriction',
        });
      }
      suspendedUntil = parseRestrictionEnd(dto.suspendedUntil);
    } else if (dto.suspendedUntil) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'An end time may only be supplied for a temporary restriction',
      });
    }
    if (['DISABLE', 'BLACKLIST', 'RE_REGISTER'].includes(dto.decision) && !dto.reason?.trim()) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: `Record a reviewer reason before marking this organisation as ${DECISION_LABELS[dto.decision].toLowerCase()}`,
      });
    }
    const admin = await this.prisma.withElevated((tx) =>
      tx.user.findFirst({
        where: { tenantId: id, deletedAt: null },
        orderBy: { createdAt: 'asc' },
        select: { profile: { select: { firstName: true, lastName: true } } },
      }),
    );
    const assessment = assessOrganisationVerification({
      name: current.name,
      legalName: current.legalName,
      officialEmail: current.officialEmail,
      registrationNumber: current.registrationNumber,
      contactPhone: current.contactPhone,
      website: current.website,
      totalStudents: current.totalStudents,
      documentKeys: current.verifications[0]?.documentKeys ?? [],
      adminName: admin?.profile
        ? `${admin.profile.firstName ?? ''} ${admin.profile.lastName ?? ''}`.trim()
        : null,
    });
    if (approved && assessment.manualReviewRequired && !dto.reason?.trim()) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Manual review is required for this risk level; record a reason before approving',
      });
    }

    const reactivatedUsers: Array<{ id: string; email: string; username: string | null }> = [];
    const notificationIds = await this.prisma.withElevated(async (tx) => {
      const now = new Date();
      await tx.organisation.update({
        where: { id },
        data: {
          status: nextStatus as Prisma.OrganisationUpdateInput['status'],
          approvedAt: approved
            ? now
            : current.approvedAt
              ? new Date(current.approvedAt)
              : null,
          suspendedAt: dto.decision === 'SUSPEND' ? now : null,
          suspendedUntil,
          disabledAt: dto.decision === 'DISABLE' ? now : approved ? null : undefined,
          blacklistedAt: dto.decision === 'BLACKLIST' ? now : approved ? null : undefined,
          statusReason: dto.reason?.trim() || null,
        },
      });
      await tx.organisationStatusHistory.create({
        data: {
          tenantId: id,
          decision: dto.decision,
          previousStatus: current.status,
          newStatus: nextStatus,
          reason: dto.reason?.trim() || null,
          suspendedUntil,
          actorUserId: principal?.userId ?? null,
          actorEmail: principal?.email ?? null,
        },
      });
      const activeDeletion = await tx.organisationDeletionJob.findFirst({
        where: { tenantId: id, status: { not: 'COMPLETED' } },
        select: { id: true },
      });
      if (activeDeletion) {
        throw new ConflictException({
          code: ERROR_CODES.CONFLICT,
          message:
            'Organisation status cannot change while permanent deletion is pending or failed',
        });
      }
      // Close any unresolved prior verification alerts so approved/decided orgs
      // immediately disappear from Organisation Review Alerts.
      await tx.organisationVerification.updateMany({
        where: { tenantId: id, decision: null, reviewedAt: null },
        data: {
          status: dto.decision,
          decision: dto.decision,
          decisionSource: 'MANUAL_REVIEW',
          reason: dto.reason ?? null,
          reviewerId: principal?.userId ?? null,
          reviewedAt: now,
        },
      });
      await tx.organisationVerification.create({
        data: {
          tenantId: id,
          stage: 'REVIEW',
          status: dto.decision,
          decision: dto.decision,
          decisionSource: 'MANUAL_REVIEW',
          reason: dto.reason ?? null,
          riskLevel: assessment.riskLevel,
          manualReviewRequired: assessment.manualReviewRequired,
          criteria: assessment.criteria as unknown as Prisma.InputJsonValue,
          documentKeys: [],
          notes: dto.reason ?? null,
          reviewerId: principal?.userId ?? null,
          reviewedAt: now,
        },
      });
      if (approved) {
        if (dto.decision === 'APPROVE') {
          reactivatedUsers.push(
            ...(await tx.user.findMany({
              where: { tenantId: id, status: 'PENDING_VERIFICATION' },
              select: { id: true, email: true, username: true },
            })),
          );
          await tx.user.updateMany({
            where: { tenantId: id, status: 'PENDING_VERIFICATION' },
            data: { status: 'ACTIVE' },
          });
        }
        // Only lift organisation-level suspension flags; never remove an
        // individual user's own RESTRICTED / DISABLED / BLACKLISTED status.
        const organisationSuspendedUsers = await tx.user.findMany({
          where: {
            tenantId: id,
            status: 'SUSPENDED',
            organisationSuspensionPreviousStatus: { not: null },
          },
          select: { id: true, email: true, username: true },
        });
        reactivatedUsers.push(...organisationSuspendedUsers);
        for (const previousStatus of ['ACTIVE', 'PENDING_VERIFICATION'] as const) {
          await tx.user.updateMany({
            where: {
              tenantId: id,
              status: 'SUSPENDED',
              organisationSuspensionPreviousStatus: previousStatus,
            },
            data: {
              status: previousStatus,
              organisationSuspensionPreviousStatus: null,
              lockedUntil: null,
              failedLoginCount: 0,
            },
          });
        }
      }
      if (blocksOrgAccess) {
        // Only snapshot ACTIVE / PENDING_VERIFICATION users so individual
        // RESTRICTED, DISABLED, or BLACKLISTED statuses are preserved separately.
        for (const previousStatus of ['ACTIVE', 'PENDING_VERIFICATION'] as const) {
          await tx.user.updateMany({
            where: { tenantId: id, status: previousStatus },
            data: {
              status: 'SUSPENDED',
              organisationSuspensionPreviousStatus: previousStatus,
            },
          });
        }
        await this.sessionsRevocationForTenant(id);
      }
      const drafts = this.organisationDecisionNotificationDrafts(
        current,
        dto.decision,
        nextStatus,
        dto.reason,
        suspendedUntil,
      );
      const ids: string[] = [];
      for (const draft of drafts) {
        const row = await tx.notification.create({
          data: {
            tenantId: id,
            channel: draft.channel as never,
            templateKey: draft.templateKey,
            recipient: draft.recipient,
            subject: draft.subject,
            body: draft.body,
          },
        });
        ids.push(row.id);
      }
      return ids;
    });
    for (const user of reactivatedUsers) {
      await this.clearLockoutCounters({
        userId: user.id,
        email: user.email,
        username: user.username,
      });
    }
    const notificationDelivery = await this.dispatchCreatedNotifications(notificationIds);
    await this.audit.record({
      actorUserId: principal?.userId ?? null,
      actorEmail: principal?.email ?? null,
      tenantId: id,
      action: `organisation.review.${dto.decision.toLowerCase()}`,
      resourceType: 'organisation',
      resourceId: id,
      previousValues: { status: current.status, suspendedUntil: current.suspendedUntil },
      newValues: {
        status: nextStatus,
        suspendedUntil: suspendedUntil?.toISOString() ?? null,
        reason: dto.reason ?? null,
        decision: dto.decision,
        riskLevel: assessment.riskLevel,
        manualReviewRequired: assessment.manualReviewRequired,
        notificationIds,
        notificationDelivery,
      },
      request,
    });
    return this.detail(id);
  }

  private organisationDecisionNotificationDrafts(
    organisation: OrganisationDetail,
    decision: ReviewDecision,
    nextStatus: string,
    reason: string | undefined,
    suspendedUntil: Date | null,
  ): Array<{
    channel: 'EMAIL' | 'SMS' | 'WHATSAPP';
    templateKey: string;
    recipient: string;
    subject: string;
    body: string;
  }> {
    const label = DECISION_LABELS[decision];
    const nextSteps = DECISION_NEXT_STEPS[decision];
    const appUrl = this.config.get<string>('app.webPublicUrl') || 'https://examnexus.app';
    const subject = `ExamNexus Organisation Update: ${label} — ${organisation.name}`;
    const lines = [
      `Organisation: ${organisation.name} (${organisation.slug})`,
      `Decision: ${label}`,
      `Current Status: ${nextStatus}`,
      ...(suspendedUntil ? [`Restriction Ends: ${suspendedUntil.toISOString()}`] : []),
      ...(reason?.trim() ? [`Reason / Instructions: ${reason.trim()}`] : []),
      `Next Steps: ${nextSteps}`,
      `Application Link: ${appUrl}`,
    ];
    const body = lines.join('\n');
    const templatePrefix =
      decision === 'APPROVE'
        ? VERIFICATION_TEMPLATE_KEYS.approved
        : decision === 'REACTIVATE'
          ? VERIFICATION_TEMPLATE_KEYS.reactivated
          : null;
    const drafts: Array<{
      channel: 'EMAIL' | 'SMS' | 'WHATSAPP';
      templateKey: string;
      recipient: string;
      subject: string;
      body: string;
    }> = [
      {
        channel: 'EMAIL',
        templateKey: templatePrefix?.EMAIL ?? `organisation.decision.${decision.toLowerCase()}.email`,
        recipient: organisation.officialEmail,
        subject,
        body,
      },
    ];
    const phone = e164(organisation.contactPhone);
    if (phone) {
      drafts.push({
        channel: 'SMS',
        templateKey: templatePrefix?.SMS ?? `organisation.decision.${decision.toLowerCase()}.sms`,
        recipient: phone,
        subject,
        body,
      });
      drafts.push({
        channel: 'WHATSAPP',
        templateKey: templatePrefix?.WHATSAPP ?? `organisation.decision.${decision.toLowerCase()}.whatsapp`,
        recipient: phone,
        subject,
        body,
      });
    }
    return drafts;
  }

  private async dispatchCreatedNotifications(
    ids: string[],
  ): Promise<{ attempted: number; sent: number; failed: number }> {
    if (!this.notifications || ids.length === 0) return { attempted: 0, sent: 0, failed: 0 };
    const rows = await this.prisma.withElevated((tx) =>
      tx.notification.findMany({ where: { id: { in: ids } } }),
    );
    let sent = 0;
    for (const row of rows) {
      if (await this.notifications.dispatch(row)) sent += 1;
    }
    return { attempted: rows.length, sent, failed: rows.length - sent };
  }

  private async sessionsRevocationForTenant(tenantId: string): Promise<void> {
    await this.prisma.withElevated((tx) =>
      tx.userSession.updateMany({
        where: { tenantId, revokedAt: null },
        data: { revokedAt: new Date() },
      }),
    );
  }

  // -------------------------------------------------------------------------
  // Organisation administrator
  // -------------------------------------------------------------------------

  /** Profile-only contract for the tenant settings screen (OrganisationView). */
  async profile(tenantId: string): Promise<OrganisationView> {
    const organisation = await this.prisma.withTenant(tenantId, (tx) =>
      tx.organisation.findUniqueOrThrow({ where: { id: tenantId } }),
    );
    return this.toOrganisationView(organisation);
  }

  async dashboard(tenantId: string) {
    return this.prisma.withTenant(tenantId, async (tx) => {
      const organisation = await tx.organisation.findUnique({ where: { id: tenantId } });
      if (!organisation) {
        throw new NotFoundException({
          code: ERROR_CODES.NOT_FOUND,
          message: 'Organisation not found',
        });
      }

      // Run sequentially: Prisma interactive transactions do not support concurrent queries on the same tx.
      const safe = async <T>(work: () => Promise<T>, fallback: T): Promise<T> => {
        try {
          return await work();
        } catch {
          return fallback;
        }
      };

      const users = await safe(() => tx.user.count({ where: { tenantId, deletedAt: null } }), 0);
      const activeUsers = await safe(
        () => tx.user.count({ where: { tenantId, deletedAt: null, status: 'ACTIVE' } }),
        0,
      );
      const candidates = await safe(() => tx.candidate.count({ where: { tenantId } }), 0);
      const verifiedCandidates = await safe(
        () => tx.candidate.count({ where: { tenantId, verifiedAt: { not: null } } }),
        0,
      );
      const examinations = await safe(() => tx.examination.count({ where: { tenantId } }), 0);
      const scheduledExaminations = await safe(
        () => tx.examination.count({ where: { tenantId, status: 'SCHEDULED' } }),
        0,
      );
      const liveExaminations = await safe(
        () => tx.examination.count({ where: { tenantId, status: 'LIVE' } }),
        0,
      );
      const completedExaminations = await safe(
        () => tx.examination.count({ where: { tenantId, status: 'COMPLETED' } }),
        0,
      );
      const integrations = await safe(() => tx.integration.count({ where: { tenantId } }), 0);
      const connectedIntegrations = await safe(
        () =>
          tx.integration.count({
            where: { tenantId, status: { in: ['CONNECTED', 'SYNC_ACTIVE'] } },
          }),
        0,
      );
      const failedIntegrations = await safe(
        () => tx.integration.count({ where: { tenantId, status: 'FAILED' } }),
        0,
      );
      const attempts = await safe(() => tx.examinationAttempt.count({ where: { tenantId } }), 0);
      const questionBanks = await safe(() => tx.questionBank.count({ where: { tenantId } }), 0);
      const questions = await safe(
        () => tx.question.count({ where: { tenantId, isActive: true } }),
        0,
      );
      const publishedResults = await safe(
        () => tx.result.count({ where: { tenantId, status: 'PUBLISHED' } }),
        0,
      );
      const pendingEvaluations = await safe(
        () =>
          tx.result.count({
            where: { tenantId, status: { in: ['PENDING', 'UNDER_REVIEW', 'REVISION'] } },
          }),
        0,
      );
      const activeResultLinks = await safe(() => {
        const delegate = (
          tx as unknown as { resultLink?: { count?: (args: unknown) => Promise<number> } }
        ).resultLink;
        if (!delegate?.count) return Promise.resolve(0);
        return delegate.count({
          where: { tenantId, status: 'ACTIVE', closedAt: null, expiresAt: { gt: new Date() } },
        });
      }, 0);
      const recentExaminations = await safe(
        () =>
          tx.examination.findMany({
            where: { tenantId },
            orderBy: { createdAt: 'desc' },
            take: 5,
            select: { id: true, title: true, status: true, startsAt: true },
          }),
        [] as Array<{ id: string; title: string; status: string; startsAt: Date | null }>,
      );
      const roles = await safe(
        () =>
          tx.role.findMany({
            where: { tenantId },
            include: { _count: { select: { users: true } } },
            orderBy: { name: 'asc' },
          }),
        [] as Array<{ name: string; _count: { users: number } }>,
      );
      return {
        organisation: this.toOrganisationView(organisation),
        counts: {
          users,
          activeUsers,
          candidates,
          verifiedCandidates,
          examinations,
          scheduledExaminations,
          liveExaminations,
          completedExaminations,
          integrations,
          connectedIntegrations,
          failedIntegrations,
          attempts,
          questionBanks,
          questions,
          publishedResults,
          pendingEvaluations,
          activeResultLinks,
        },
        recentExaminations: recentExaminations.map((exam) => ({
          id: exam.id,
          title: exam.title,
          status: exam.status,
          startsAt: exam.startsAt?.toISOString() ?? null,
        })),
        roleDistribution: roles.map((role) => ({ role: role.name, count: role._count.users })),
      };
    });
  }

  async updateProfile(
    tenantId: string,
    dto: UpdateOrganisationDto,
    principal: RequestWithContext['principal'],
    request: RequestWithContext,
  ) {
    const before = await this.prisma.withTenant(tenantId, (tx) =>
      tx.organisation.findUniqueOrThrow({ where: { id: tenantId } }),
    );
    let nextContactPhone: string | undefined;
    if (dto.contactPhone !== undefined) {
      const trimmed = dto.contactPhone.trim();
      if (trimmed) {
        const parsed = normaliseMobileNumber(trimmed, dto.contactCountryCode);
        if (!parsed) {
          throw new BadRequestException({
            code: ERROR_CODES.VALIDATION_ERROR,
            message: 'Enter a valid mobile number with country code',
          });
        }
        nextContactPhone = parsed;
      }
    }
    const updated = await this.prisma.withTenant(tenantId, async (tx) => {
      const saved = await tx.organisation.update({
        where: { id: tenantId },
        data: {
          ...(dto.name ? { name: dto.name } : {}),
          ...(nextContactPhone !== undefined ? { contactPhone: nextContactPhone } : {}),
          ...(dto.website !== undefined ? { website: dto.website } : {}),
          ...(dto.primaryColour !== undefined ? { primaryColour: dto.primaryColour } : {}),
          ...(dto.address !== undefined ? { address: dto.address as Prisma.InputJsonValue } : {}),
        },
      });
      if (nextContactPhone !== undefined) {
        const membershipDelegate = tx as unknown as {
          organisationMembership?: {
            findFirst?: (args: unknown) => Promise<{ userId: string } | null>;
          };
          userProfile?: { updateMany?: (args: unknown) => Promise<unknown> };
        };
        if (
          membershipDelegate.organisationMembership?.findFirst &&
          membershipDelegate.userProfile?.updateMany
        ) {
          const primary = await membershipDelegate.organisationMembership.findFirst({
            where: { tenantId, isPrimary: true, status: 'ACTIVE' },
            select: { userId: true },
          });
          if (primary) {
            await membershipDelegate.userProfile.updateMany({
              where: { tenantId, userId: primary.userId },
              data: { phone: nextContactPhone },
            });
          }
        }
      }
      return saved;
    });
    await this.audit.record({
      actorUserId: principal?.userId,
      actorEmail: principal?.email,
      tenantId,
      action: 'organisation.profile.update',
      resourceType: 'organisation',
      resourceId: tenantId,
      previousValues: { name: before.name, website: before.website },
      newValues: { name: updated.name, website: updated.website },
      request,
    });
    return this.toOrganisationView(updated);
  }

  async uploadLogo(
    tenantId: string,
    dto: ProfileImageUploadDto,
    principal: RequestWithContext['principal'],
    request: RequestWithContext,
  ): Promise<OrganisationView> {
    const image = decodeProfileImage(dto.contentBase64, dto.mimeType);
    const before = await this.prisma.withTenant(tenantId, (tx) =>
      tx.organisation.findUniqueOrThrow({ where: { id: tenantId } }),
    );
    const objectKey = `logo_${randomUUID()}.${image.extension}`;
    const storage = this.storage;
    await storage.put(tenantId, objectKey, image.bytes);

    let updated: Organisation;
    try {
      updated = await this.prisma.withTenant(tenantId, async (tx) => {
        await tx.fileObject.create({
          data: {
            tenantId,
            objectKey,
            bucket: storage.bucket,
            mimeType: image.mimeType,
            sizeBytes: BigInt(image.bytes.byteLength),
            purpose: 'profile:logo',
            uploadedBy: principal?.userId ?? null,
          },
        });
        return tx.organisation.update({
          where: { id: tenantId },
          data: { logoKey: objectKey },
        });
      });
    } catch (error) {
      await storage.delete(tenantId, objectKey);
      throw error;
    }

    let oldObjectDeleted = false;
    try {
      if (before.logoKey && before.logoKey !== objectKey) {
        const oldFile = await this.prisma.withElevated((tx) =>
          tx.fileObject.findFirst({
            where: { tenantId, objectKey: before.logoKey!, purpose: 'profile:logo' },
          }),
        );
        try {
          await storage.delete(tenantId, before.logoKey);
        } catch (deleteError) {
          const missing = deleteError instanceof NotFoundException;
          if (!missing) throw deleteError;
        }
        oldObjectDeleted = true;
        if (oldFile) {
          await this.prisma.withTenant(tenantId, (tx) =>
            tx.fileObject.delete({ where: { id: oldFile.id } }),
          );
        }
      }
    } catch (error) {
      if (!oldObjectDeleted) {
        await this.prisma.withTenant(tenantId, async (tx) => {
          await tx.organisation.update({
            where: { id: tenantId },
            data: { logoKey: before.logoKey },
          });
          await tx.fileObject.deleteMany({ where: { tenantId, objectKey } });
        });
        try {
          await storage.delete(tenantId, objectKey);
        } catch {
          // best effort rollback
        }
      }
      throw error;
    }

    await this.audit.record({
      actorUserId: principal?.userId,
      actorEmail: principal?.email,
      tenantId,
      action: 'organisation.profile.logo.update',
      resourceType: 'file_object',
      resourceId: objectKey,
      previousValues: { logoKey: before.logoKey },
      newValues: {
        logoKey: objectKey,
        mimeType: image.mimeType,
        sizeBytes: image.bytes.byteLength,
      },
      request,
    });
    return this.toOrganisationView(updated);
  }

  async deleteLogo(
    tenantId: string,
    principal: RequestWithContext['principal'],
    request: RequestWithContext,
  ): Promise<OrganisationView> {
    const before = await this.prisma.withTenant(tenantId, (tx) =>
      tx.organisation.findUniqueOrThrow({ where: { id: tenantId } }),
    );
    if (!before.logoKey) return this.toOrganisationView(before);

    const oldFile = await this.prisma.withElevated((tx) =>
      tx.fileObject.findFirst({
        where: { tenantId, objectKey: before.logoKey!, purpose: 'profile:logo' },
      }),
    );
    const updated = await this.prisma.withTenant(tenantId, (tx) =>
      tx.organisation.update({ where: { id: tenantId }, data: { logoKey: null } }),
    );
    let oldObjectDeleted = false;
    try {
      try {
        await this.storage.delete(tenantId, before.logoKey);
      } catch (deleteError) {
        const missing = deleteError instanceof NotFoundException;
        if (!missing) throw deleteError;
      }
      oldObjectDeleted = true;
      if (oldFile) {
        await this.prisma.withTenant(tenantId, (tx) =>
          tx.fileObject.delete({ where: { id: oldFile.id } }),
        );
      }
    } catch (error) {
      if (!oldObjectDeleted) {
        await this.prisma.withTenant(tenantId, (tx) =>
          tx.organisation.update({ where: { id: tenantId }, data: { logoKey: before.logoKey } }),
        );
      }
      throw error;
    }

    await this.audit.record({
      actorUserId: principal?.userId,
      actorEmail: principal?.email,
      tenantId,
      action: 'organisation.profile.logo.delete',
      resourceType: 'organisation',
      resourceId: tenantId,
      previousValues: { logoKey: before.logoKey },
      newValues: { logoKey: null },
      request,
    });
    return this.toOrganisationView(updated);
  }

  async readLogo(tenantId: string): Promise<{ bytes: Buffer; mimeType: string }> {
    const organisation = await this.prisma.withElevated((tx) =>
      tx.organisation.findUnique({
        where: { id: tenantId },
        select: { logoKey: true },
      }),
    );
    if (!organisation?.logoKey) {
      throw new NotFoundException({
        code: ERROR_CODES.NOT_FOUND,
        message: 'Organisation logo not found',
      });
    }
    const bytes = await this.storage.get(tenantId, organisation.logoKey);
    return { bytes, mimeType: profileImageMimeType(organisation.logoKey) };
  }

  async listMembers(
    tenantId: string,
    query: { page: number; pageSize: number; search?: string },
  ): Promise<{ items: MemberView[]; total: number }> {
    return this.prisma.withTenant(tenantId, async (tx) => {
      const where: Prisma.OrganisationMembershipWhereInput = {
        tenantId,
        ...(query.search
          ? {
              user: {
                OR: [
                  { email: { contains: query.search } },
                  { profile: { firstName: { contains: query.search } } },
                ],
              },
            }
          : {}),
      };
      const [rows, total] = await Promise.all([
        tx.organisationMembership.findMany({
          where,
          orderBy: { createdAt: 'desc' },
          skip: (query.page - 1) * query.pageSize,
          take: query.pageSize,
          include: {
            user: {
              include: {
                profile: true,
                assignedRoles: { where: { tenantId }, include: { role: true } },
              },
            },
            department: true,
          },
        }),
        tx.organisationMembership.count({ where }),
      ]);
      return {
        total,
        items: rows.map((row) => ({
          id: row.id,
          userId: row.userId,
          email: row.user.email,
          username: row.user.username ?? null,
          firstName: row.user.profile?.firstName ?? null,
          lastName: row.user.profile?.lastName ?? null,
          phone: row.user.profile?.phone ?? null,
          designation: row.user.profile?.designation ?? null,
          departmentCode: row.department?.code ?? null,
          departmentName: row.department?.name ?? null,
          status: row.user.status,
          roles: row.user.assignedRoles.map((assignment) => assignment.role.name),
          isPrimary: row.isPrimary,
          joinedAt: row.joinedAt?.toISOString() ?? null,
          createdAt: row.createdAt.toISOString(),
        })),
      };
    });
  }

  async listDepartments(tenantId: string) {
    await this.ensureOrganisationDefaults(tenantId);
    const rows = await this.prisma.withTenant(tenantId, (tx) =>
      tx.department.findMany({
        where: { tenantId },
        orderBy: { name: 'asc' },
        select: {
          id: true,
          code: true,
          name: true,
          _count: { select: { memberships: true } },
        },
      }),
    );
    return rows.map((row) => ({
      id: row.id,
      code: row.code,
      name: row.name,
      memberCount: row._count?.memberships ?? 0,
    }));
  }

  private normaliseDepartmentCode(name: string, explicitCode?: string): string {
    const source = explicitCode?.trim() || name.trim();
    const cleaned = source
      .toUpperCase()
      .replace(/[^A-Z0-9_-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 40);
    if (!cleaned) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Provide a valid department name or code',
      });
    }
    return cleaned;
  }

  async createDepartment(
    tenantId: string,
    dto: CreateDepartmentDto,
    principal: RequestWithContext['principal'],
    request: RequestWithContext,
  ): Promise<{ id: string; code: string | null; name: string; memberCount: number }> {
    const name = dto.name.trim();
    const code = this.normaliseDepartmentCode(name, dto.code);
    try {
      const created = await this.prisma.withTenant(tenantId, (tx) =>
        tx.department.create({
          data: { tenantId, name, code },
          select: { id: true, code: true, name: true },
        }),
      );
      await this.audit.record({
        actorUserId: principal?.userId,
        actorEmail: principal?.email,
        tenantId,
        action: 'department.create',
        resourceType: 'department',
        resourceId: created.id,
        newValues: { code: created.code, name: created.name },
        request,
      });
      return { ...created, memberCount: 0 };
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException({
          code: ERROR_CODES.CONFLICT,
          message: `Department code "${code}" already exists in this organisation`,
        });
      }
      throw error;
    }
  }

  async updateDepartment(
    tenantId: string,
    departmentId: string,
    dto: UpdateDepartmentDto,
    principal: RequestWithContext['principal'],
    request: RequestWithContext,
  ): Promise<{ id: string; code: string | null; name: string }> {
    const name = dto.name?.trim();
    const code = dto.code ? this.normaliseDepartmentCode(name ?? dto.code, dto.code) : undefined;
    if (!name && !code) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Provide a department name or code to update',
      });
    }
    try {
      const updated = await this.prisma.withTenant(tenantId, async (tx) => {
        const existing = await tx.department.findFirst({
          where: { id: departmentId, tenantId },
          select: { id: true, code: true, name: true },
        });
        if (!existing) {
          throw new NotFoundException({
            code: ERROR_CODES.NOT_FOUND,
            message: 'Department not found',
          });
        }
        return tx.department.update({
          where: { id: existing.id },
          data: {
            ...(name ? { name } : {}),
            ...(code ? { code } : {}),
          },
          select: { id: true, code: true, name: true },
        });
      });
      await this.audit.record({
        actorUserId: principal?.userId,
        actorEmail: principal?.email,
        tenantId,
        action: 'department.update',
        resourceType: 'department',
        resourceId: updated.id,
        newValues: { code: updated.code, name: updated.name },
        request,
      });
      return updated;
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException({
          code: ERROR_CODES.CONFLICT,
          message: `Department code "${code}" already exists in this organisation`,
        });
      }
      throw error;
    }
  }

  async deleteDepartment(
    tenantId: string,
    departmentId: string,
    principal: RequestWithContext['principal'],
    request: RequestWithContext,
  ): Promise<{ deleted: true; id: string }> {
    await this.prisma.withTenant(tenantId, async (tx) => {
      const existing = await tx.department.findFirst({
        where: { id: departmentId, tenantId },
        include: { _count: { select: { memberships: true } } },
      });
      if (!existing) {
        throw new NotFoundException({
          code: ERROR_CODES.NOT_FOUND,
          message: 'Department not found',
        });
      }
      if ((existing._count?.memberships ?? 0) > 0) {
        throw new ConflictException({
          code: ERROR_CODES.CONFLICT,
          message: 'Reassign or remove members in this department before deleting it',
        });
      }
      await tx.department.delete({ where: { id: existing.id } });
    });
    await this.audit.record({
      actorUserId: principal?.userId,
      actorEmail: principal?.email,
      tenantId,
      action: 'department.delete',
      resourceType: 'department',
      resourceId: departmentId,
      request,
    });
    return { deleted: true, id: departmentId };
  }

  async inviteUser(
    tenantId: string,
    dto: InviteUserDto,
    principal: RequestWithContext['principal'],
    request: RequestWithContext,
  ): Promise<{
    userId: string;
    inviteToken?: string;
    notificationStatus: 'SENT' | 'QUEUED' | 'FAILED';
  }> {
    await this.ensureOrganisationDefaults(tenantId);
    const dev = this.config.get<string>('app.environment') !== 'production';
    const webPublicUrl = this.config.get<string>('app.webPublicUrl') ?? '';
    const directPassword = dto.password?.trim() ? dto.password : null;
    if (!directPassword && !webPublicUrl) {
      throw new ServiceUnavailableException({
        code: ERROR_CODES.INTERNAL_ERROR,
        message: 'WEB_PUBLIC_URL must be configured before organisation invitations can be sent',
      });
    }
    if (!dto.roleNames.length) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Assign at least one role to the user',
      });
    }
    const email = dto.email.toLowerCase().trim();
    const username = dto.username?.trim().toLowerCase() || null;
    const trimmedPhone = dto.phone.trim();
    const normalisedPhone =
      normaliseMobileNumber(trimmedPhone, dto.phoneCountryCode) ??
      normaliseMobileNumber(trimmedPhone, null);
    if (!normalisedPhone) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Enter a valid mobile number with country code (e.g. +919876543210)',
      });
    }
    // users.email / users.username are globally unique; a tenant-scoped duplicate check cannot
    // see an account owned by another organisation and would surface as a 500.
    const duplicate = await this.prisma.withElevated((tx) =>
      tx.user.findUnique({ where: { email }, select: { id: true } }),
    );
    if (duplicate) {
      throw new ConflictException({
        code: ERROR_CODES.CONFLICT,
        message:
          'A user with this email already exists. Use a different address or ask the existing account holder to join.',
      });
    }
    if (username) {
      const usernameDuplicate = await this.prisma.withElevated((tx) =>
        tx.user.findUnique({ where: { username }, select: { id: true } }),
      );
      if (usernameDuplicate) {
        throw new ConflictException({
          code: ERROR_CODES.CONFLICT,
          message: 'A user with this username already exists.',
        });
      }
    }

    const rawDeptCode = dto.departmentCode.trim();
    const upperDeptCode = rawDeptCode.toUpperCase();
    let user: { id: string };
    try {
      user = await this.prisma.withTenant(tenantId, async (tx) => {
        const roles = await tx.role.findMany({ where: { tenantId, name: { in: dto.roleNames } } });
        if (roles.length !== new Set(dto.roleNames).size) {
          throw new BadRequestException({
            code: ERROR_CODES.VALIDATION_ERROR,
            message: 'One or more roles do not exist',
          });
        }
        const department = await tx.department.findFirst({
          where: {
            tenantId,
            OR: [{ code: rawDeptCode }, { code: upperDeptCode }],
          },
          select: { id: true },
        });
        if (!department) {
          throw new BadRequestException({
            code: ERROR_CODES.VALIDATION_ERROR,
            message: 'Select a department belonging to this organisation',
          });
        }
        const created = await tx.user.create({
          data: {
            tenantId,
            email,
            ...(username ? { username } : {}),
            passwordHash: await this.crypto.hashSecret(
              directPassword ?? this.crypto.randomToken(32),
            ),
            status: directPassword ? (dto.status === 'INACTIVE' ? 'INACTIVE' : 'ACTIVE') : 'PENDING_VERIFICATION',
            ...(directPassword && dto.mustChangePassword !== undefined
              ? { mustChangePassword: dto.mustChangePassword }
              : {}),
          },
        });
        await tx.userProfile.create({
          data: {
            tenantId,
            userId: created.id,
            firstName: dto.firstName,
            lastName: dto.lastName,
            phone: normalisedPhone,
            designation: dto.designation.trim(),
          },
        });
        await tx.organisationMembership.create({
          data: {
            tenantId,
            userId: created.id,
            status: 'ACTIVE',
            joinedAt: directPassword ? new Date() : null,
            invitedBy: principal?.userId ?? null,
            departmentId: department.id,
          },
        });
        await tx.userRole.createMany({
          data: roles.map((role) => ({ tenantId, userId: created.id, roleId: role.id })),
        });
        return created;
      });
    } catch (error) {
      // Close the check-then-insert race without leaking a raw Prisma 500.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException({
          code: ERROR_CODES.CONFLICT,
          message:
            'A user with this email or username already exists. Use a different credential.',
        });
      }
      throw error;
    }

    if (directPassword) {
      await this.audit.record({
        actorUserId: principal?.userId,
        actorEmail: principal?.email,
        tenantId,
        action: 'user.create',
        resourceType: 'user',
        resourceId: user.id,
        newValues: { email, username, departmentCode: upperDeptCode, roles: dto.roleNames },
        request,
      });
      return {
        userId: user.id,
        notificationStatus: 'QUEUED',
      };
    }

    const token = this.crypto.randomToken(32);
    await this.redis.client.set(
      `invite:${this.crypto.sha256(token)}`,
      JSON.stringify({ userId: user.id, tenantId }),
      'EX',
      7 * 24 * 60 * 60,
    );
    const invitationUrl = new URL('/invitations/accept', webPublicUrl);
    invitationUrl.searchParams.set('token', token);
    const notification = await this.prisma.withTenant(tenantId, (tx) =>
      tx.notification.create({
        data: {
          tenantId,
          userId: user.id,
          channel: 'EMAIL',
          templateKey: 'organisation.user.invitation.email',
          recipient: email,
          subject: 'You have been invited to ExamNexus',
          body: `Hello ${dto.firstName} ${dto.lastName},\n\nYou have been invited to join your organisation on ExamNexus. Set your password and activate your account using this secure link:\n${invitationUrl.toString()}\n\nThis invitation expires in seven days.`,
        },
      }),
    );
    const sent = this.notifications
      ? await this.notifications.dispatch(notification, request)
      : false;
    await this.audit.record({
      actorUserId: principal?.userId,
      actorEmail: principal?.email,
      tenantId,
      action: 'user.invite',
      resourceType: 'user',
      resourceId: user.id,
      newValues: { email, roles: dto.roleNames },
      request,
    });
    return {
      userId: user.id,
      notificationStatus: this.notifications ? (sent ? 'SENT' : 'FAILED') : 'QUEUED',
      ...(dev ? { inviteToken: token } : {}),
    };
  }

  async updateMember(
    tenantId: string,
    userId: string,
    dto: UpdateOrganisationUserDto,
    principal: RequestWithContext['principal'],
    request: RequestWithContext,
  ): Promise<{
    userId: string;
    departmentCode: string | null;
    designation: string | null;
    roles: string[];
  }> {
    if (!Object.values(dto).some((value) => value !== undefined)) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Provide at least one user change',
      });
    }
    const updated = await this.prisma.withTenant(tenantId, async (tx) => {
      await this.assertActiveMembership(tx, tenantId, userId);
      const membership = await tx.organisationMembership.findFirst({
        where: { tenantId, userId },
        include: {
          department: true,
          user: {
            include: {
              profile: true,
              assignedRoles: { where: { tenantId }, include: { role: true } },
            },
          },
        },
      });
      if (!membership)
        throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'User not found' });

      let departmentId = membership.departmentId;
      if (dto.departmentCode !== undefined) {
        const department = await tx.department.findFirst({
          where: { tenantId, code: dto.departmentCode },
          select: { id: true },
        });
        if (!department) {
          throw new BadRequestException({
            code: ERROR_CODES.VALIDATION_ERROR,
            message: 'Select a department belonging to this organisation',
          });
        }
        departmentId = department.id;
      }

      const roles =
        dto.roleNames === undefined
          ? membership.user.assignedRoles.map((assignment) => assignment.role.name)
          : dto.roleNames;
      if (dto.roleNames !== undefined) {
        const roleRows = await tx.role.findMany({
          where: { tenantId, name: { in: dto.roleNames } },
        });
        if (roleRows.length !== new Set(dto.roleNames).size) {
          throw new BadRequestException({
            code: ERROR_CODES.VALIDATION_ERROR,
            message: 'One or more roles do not exist',
          });
        }
        await tx.userRole.deleteMany({ where: { tenantId, userId } });
        await tx.userRole.createMany({
          data: roleRows.map((role) => ({ tenantId, userId, roleId: role.id })),
        });
      }

      await tx.organisationMembership.update({
        where: { id: membership.id },
        data: { departmentId },
      });
      let normalizedPhone: string | undefined;
      if (dto.phone !== undefined) {
        normalizedPhone =
          normaliseMobileNumber(dto.phone.trim(), dto.phoneCountryCode) ??
          normaliseMobileNumber(dto.phone.trim(), null) ??
          undefined;
        if (!normalizedPhone) {
          throw new BadRequestException({
            code: ERROR_CODES.VALIDATION_ERROR,
            message: 'Enter a valid mobile number with country code',
          });
        }
      }
      await tx.userProfile.upsert({
        where: { userId },
        create: {
          tenantId,
          userId,
          firstName: dto.firstName ?? null,
          lastName: dto.lastName ?? null,
          phone: normalizedPhone ?? null,
          designation: dto.designation?.trim() ?? null,
        },
        update: {
          ...(dto.firstName !== undefined ? { firstName: dto.firstName } : {}),
          ...(dto.lastName !== undefined ? { lastName: dto.lastName } : {}),
          ...(normalizedPhone !== undefined ? { phone: normalizedPhone } : {}),
          ...(dto.designation !== undefined ? { designation: dto.designation.trim() } : {}),
        },
      });
      return {
        userId,
        departmentCode: dto.departmentCode ?? membership.department?.code ?? null,
        designation: dto.designation?.trim() ?? membership.user.profile?.designation ?? null,
        roles,
      };
    });

    await this.audit.record({
      actorUserId: principal?.userId,
      actorEmail: principal?.email,
      tenantId,
      action: 'user.profile.update',
      resourceType: 'user',
      resourceId: userId,
      newValues: {
        departmentCode: dto.departmentCode,
        designation: dto.designation,
        roleNames: dto.roleNames,
      },
      request,
    });
    return updated;
  }

  async updateUserStatus(
    tenantId: string,
    userId: string,
    dto: UpdateUserStatusDto,
    principal: RequestWithContext['principal'],
    request: RequestWithContext,
  ): Promise<{ success: true }> {
    if (principal?.userId === userId) {
      throw new ForbiddenException({
        code: ERROR_CODES.FORBIDDEN,
        message: 'You cannot change your own status',
      });
    }
    const target: Array<{ email: string; username: string | null }> = [];
    await this.prisma.withTenant(tenantId, async (tx) => {
      await this.assertActiveMembership(tx, tenantId, userId);
      target.push(
        ...(await tx.user.findMany({
          where: { id: userId, tenantId },
          select: { email: true, username: true },
          take: 1,
        })),
      );
      const updated = await tx.user.updateMany({
        where: { id: userId, tenantId },
        data: {
          status: dto.status as 'ACTIVE' | 'INACTIVE' | 'SUSPENDED',
          organisationSuspensionPreviousStatus: null,
          // A reactivated account must not inherit a stale lockout.
          ...(dto.status === 'ACTIVE' ? { lockedUntil: null, failedLoginCount: 0 } : {}),
        },
      });
      if (updated.count === 0) {
        throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'User not found' });
      }
    });
    if (dto.status === 'ACTIVE' && target[0]) {
      await this.clearLockoutCounters({ userId, ...target[0] });
    }
    await this.audit.record({
      actorUserId: principal?.userId,
      actorEmail: principal?.email,
      tenantId,
      action: 'user.status.update',
      resourceType: 'user',
      resourceId: userId,
      newValues: { status: dto.status },
      request,
    });
    return { success: true };
  }

  async assignRoles(
    tenantId: string,
    userId: string,
    dto: AssignRolesDto,
    principal: RequestWithContext['principal'],
    request: RequestWithContext,
  ): Promise<{ roles: string[] }> {
    await this.prisma.withTenant(tenantId, async (tx) => {
      await this.assertActiveMembership(tx, tenantId, userId);
      const roles = await tx.role.findMany({ where: { tenantId, name: { in: dto.roleNames } } });
      if (roles.length !== new Set(dto.roleNames).size) {
        throw new BadRequestException({
          code: ERROR_CODES.VALIDATION_ERROR,
          message: 'One or more roles do not exist',
        });
      }
      await tx.userRole.deleteMany({ where: { tenantId, userId } });
      await tx.userRole.createMany({
        data: roles.map((role) => ({ tenantId, userId, roleId: role.id })),
      });
    });
    await this.audit.record({
      actorUserId: principal?.userId,
      actorEmail: principal?.email,
      tenantId,
      action: 'user.roles.update',
      resourceType: 'user',
      resourceId: userId,
      newValues: { roles: dto.roleNames },
      request,
    });
    return { roles: dto.roleNames };
  }

  // -------------------------------------------------------------------------
  // Roles and permissions
  // -------------------------------------------------------------------------

  async permissions() {
    return this.prisma.withElevated((tx) =>
      tx.permission.findMany({ orderBy: [{ category: 'asc' }, { key: 'asc' }] }),
    );
  }

  async listRoles(tenantId: string): Promise<RoleView[]> {
    await this.ensureOrganisationDefaults(tenantId);
    return this.prisma.withTenant(tenantId, async (tx) => {
      const roles = await tx.role.findMany({
        where: { tenantId },
        orderBy: { name: 'asc' },
        include: {
          permissions: { include: { permission: true } },
          _count: { select: { users: true } },
        },
      });
      return roles.map((role) => ({
        id: role.id,
        name: role.name,
        description: role.description,
        isSystem: role.isSystem,
        permissions: role.permissions.map((link) => link.permission.key),
        memberCount: role._count.users,
        createdAt: role.createdAt.toISOString(),
      }));
    });
  }

  async createRole(
    tenantId: string,
    dto: CreateRoleDto,
    principal: RequestWithContext['principal'],
    request: RequestWithContext,
  ): Promise<RoleView> {
    const role = await this.prisma.withTenant(tenantId, async (tx) => {
      const existing = await tx.role.findFirst({ where: { tenantId, name: dto.name } });
      if (existing)
        throw new ConflictException({
          code: ERROR_CODES.CONFLICT,
          message: 'Role name already exists',
        });
      assertTenantPermissionKeys(dto.permissions);
      const permissions = await tx.permission.findMany({ where: { key: { in: dto.permissions } } });
      if (permissions.length !== new Set(dto.permissions).size) {
        throw new BadRequestException({
          code: ERROR_CODES.VALIDATION_ERROR,
          message: 'Unknown permission key',
        });
      }
      const created = await tx.role.create({
        data: {
          tenantId,
          name: dto.name,
          description: dto.description,
          createdBy: principal?.userId ?? null,
          permissions: {
            create: permissions.map((permission) => ({ tenantId, permissionId: permission.id })),
          },
        },
      });
      return created;
    });
    await this.audit.record({
      actorUserId: principal?.userId,
      actorEmail: principal?.email,
      tenantId,
      action: 'role.create',
      resourceType: 'role',
      resourceId: role.id,
      newValues: { name: role.name, permissions: dto.permissions },
      request,
    });
    return (await this.listRoles(tenantId)).find((item) => item.id === role.id)!;
  }

  async updateRole(
    tenantId: string,
    roleId: string,
    dto: CreateRoleDto,
    principal: RequestWithContext['principal'],
    request: RequestWithContext,
  ): Promise<RoleView> {
    await this.prisma.withTenant(tenantId, async (tx) => {
      const role = await tx.role.findFirst({ where: { id: roleId, tenantId } });
      if (!role)
        throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Role not found' });
      if (role.isSystem)
        throw new ForbiddenException({
          code: ERROR_CODES.FORBIDDEN,
          message: 'System roles cannot be modified',
        });
      assertTenantPermissionKeys(dto.permissions);
      const permissions = await tx.permission.findMany({ where: { key: { in: dto.permissions } } });
      if (permissions.length !== new Set(dto.permissions).size) {
        throw new BadRequestException({
          code: ERROR_CODES.VALIDATION_ERROR,
          message: 'Unknown permission key',
        });
      }
      await tx.role.update({
        where: { id: roleId },
        data: { name: dto.name, description: dto.description },
      });
      await tx.rolePermission.deleteMany({ where: { roleId } });
      await tx.rolePermission.createMany({
        data: permissions.map((permission) => ({ tenantId, roleId, permissionId: permission.id })),
      });
    });
    await this.audit.record({
      actorUserId: principal?.userId,
      actorEmail: principal?.email,
      tenantId,
      action: 'role.update',
      resourceType: 'role',
      resourceId: roleId,
      newValues: { name: dto.name, permissions: dto.permissions },
      request,
    });
    return (await this.listRoles(tenantId)).find((item) => item.id === roleId)!;
  }

  async deleteRole(
    tenantId: string,
    roleId: string,
    principal: RequestWithContext['principal'],
    request: RequestWithContext,
  ): Promise<{ success: true }> {
    await this.prisma.withTenant(tenantId, async (tx) => {
      const role = await tx.role.findFirst({ where: { id: roleId, tenantId } });
      if (!role)
        throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Role not found' });
      if (role.isSystem)
        throw new ForbiddenException({
          code: ERROR_CODES.FORBIDDEN,
          message: 'System roles cannot be deleted',
        });
      await tx.role.delete({ where: { id: roleId } });
    });
    await this.audit.record({
      actorUserId: principal?.userId,
      actorEmail: principal?.email,
      tenantId,
      action: 'role.delete',
      resourceType: 'role',
      resourceId: roleId,
      request,
    });
    return { success: true };
  }

  // -------------------------------------------------------------------------
  // Candidates
  // -------------------------------------------------------------------------

  async listCandidates(
    tenantId: string,
    query: { page: number; pageSize: number; search?: string },
  ): Promise<{ items: CandidateView[]; total: number }> {
    return this.prisma.withTenant(tenantId, async (tx) => {
      const where: Prisma.CandidateWhereInput = {
        tenantId,
        ...(query.search
          ? {
              OR: [
                { id: { contains: query.search } },
                { candidateCode: { contains: query.search } },
                { studentId: { contains: query.search } },
                { rollNumber: { contains: query.search } },
                { registrationNumber: { contains: query.search } },
                { username: { contains: query.search } },
                { customIdentifier: { contains: query.search } },
                { email: { contains: query.search } },
                { firstName: { contains: query.search } },
                { lastName: { contains: query.search } },
              ],
            }
          : {}),
      };
      const rows = await tx.candidate.findMany({
        where,
        include: {
          exams: { where: { eligible: true }, select: { examinationId: true } },
        },
        orderBy: { createdAt: 'desc' },
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      });
      const total = await tx.candidate.count({ where });
      const userIds = rows.map((row) => row.userId).filter((id): id is string => Boolean(id));
      const users = userIds.length
        ? await this.prisma.withElevated((elevatedTx) =>
            elevatedTx.user.findMany({
              where: { id: { in: userIds }, deletedAt: null },
              select: { id: true, email: true, mustChangePassword: true },
            }),
          )
        : [];
      const userMap = new Map(users.map((u) => [u.id, u]));
      return {
        total,
        items: rows.map((row) => {
          const portalUser = row.userId ? userMap.get(row.userId) : undefined;
          return {
            id: row.id,
            candidateCode: row.candidateCode,
            studentId: row.studentId ?? null,
            rollNumber: row.rollNumber ?? null,
            registrationNumber: row.registrationNumber ?? null,
            username: row.username ?? null,
            customIdentifier:
              (row as { customIdentifier?: string | null }).customIdentifier ?? null,
            firstName: row.firstName,
            lastName: row.lastName,
            email: row.email,
            phone: row.phone,
            status: row.status,
            portalEnabled: Boolean(portalUser),
            portalEmail: portalUser?.email ?? null,
            mustChangePassword: Boolean(portalUser?.mustChangePassword),
            assignedExamIds: row.exams.map((exam) => exam.examinationId),
            verifiedAt: row.verifiedAt?.toISOString() ?? null,
            createdAt: row.createdAt.toISOString(),
          };
        }),
      };
    });
  }

  async createCandidate(
    tenantId: string,
    dto: CreateCandidateDto,
    principal: RequestWithContext['principal'],
    request: RequestWithContext,
  ): Promise<CandidateView> {
    if (dto.generateCredentials && !dto.password) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message:
          'Enter a unique candidate password to enable portal access. Temporary passwords are not generated.',
      });
    }
    const email = dto.email.toLowerCase().trim();
    const username = dto.username?.trim().toLowerCase() || null;
    const shouldProvisionCredentials = Boolean(dto.generateCredentials || dto.password);
    const org = shouldProvisionCredentials
      ? await this.prisma.withTenant(tenantId, (tx) =>
          tx.organisation.findUnique({
            where: { id: tenantId },
            select: { name: true, slug: true, studentLoginConfig: true },
          }),
        )
      : null;
    const loginCfg = normalizeStudentLoginConfig(org?.studentLoginConfig);
    let pendingCredentialNotification: {
      id: string;
      tenantId: string | null;
      channel: string;
      templateKey: string | null;
      recipient: string;
      subject: string | null;
      body: string;
      status: string;
    } | null = null;
    const candidate = await this.prisma.withTenant(tenantId, async (tx) => {
      const created = await tx.candidate.create({
        data: {
          tenantId,
          candidateCode: dto.candidateCode.trim(),
          studentId: dto.studentId?.trim() || null,
          rollNumber: dto.rollNumber?.trim() || null,
          registrationNumber: dto.registrationNumber?.trim() || null,
          username,
          customIdentifier: dto.customIdentifier?.trim() || null,
          firstName: dto.firstName.trim(),
          lastName: dto.lastName.trim(),
          email,
          phone: dto.phone?.trim() || null,
        },
      });
      if (dto.examinationIds?.length) {
        await this.linkCandidateToExamsTx(tx, tenantId, created.id, dto.examinationIds);
      }
      let registered = await tx.candidate.findUniqueOrThrow({ where: { id: created.id } });
      if (shouldProvisionCredentials) {
        const provisioned = await this.provisionCandidatePortalAccount({
          tenantId,
          candidateId: registered.id,
          email,
          username,
          firstName: registered.firstName,
          lastName: registered.lastName,
          organisationName: org?.name ?? 'ExamNexus',
          organisationSlug: org?.slug ?? '',
          allowedIdentifiers: loginCfg.allowedIdentifiers,
          manualPassword: dto.password,
          existingUserId: registered.userId ?? undefined,
          requirePasswordChange: loginCfg.requirePasswordChangeOnFirstLogin,
          sendEmail: true,
          request,
          transaction: tx,
          deferNotificationDispatch: true,
        });
        pendingCredentialNotification = provisioned.pendingNotification ?? null;
        registered = await tx.candidate.findUniqueOrThrow({ where: { id: created.id } });
      }
      return registered;
    });

    if (pendingCredentialNotification && this.notifications) {
      await this.notifications.dispatch(pendingCredentialNotification, request);
    }

    await this.audit.record({
      actorUserId: principal?.userId,
      actorEmail: principal?.email,
      tenantId,
      action: 'candidate.create',
      resourceType: 'candidate',
      resourceId: candidate.id,
      newValues: { candidateCode: candidate.candidateCode, email: candidate.email },
      request,
    });
    const refreshed = await this.listCandidates(tenantId, {
      page: 1,
      pageSize: 1,
      search: candidate.candidateCode,
    });
    const matched = refreshed.items.find((item) => item.id === candidate.id);
    return (
      matched ?? {
        id: candidate.id,
        candidateCode: candidate.candidateCode,
        studentId: candidate.studentId ?? null,
        rollNumber: candidate.rollNumber ?? null,
        registrationNumber: candidate.registrationNumber ?? null,
        username: candidate.username ?? null,
        firstName: candidate.firstName,
        lastName: candidate.lastName,
        email: candidate.email,
        phone: candidate.phone,
        status: candidate.status,
        portalEnabled: Boolean(dto.generateCredentials || dto.password),
        portalEmail: dto.generateCredentials || dto.password ? email : null,
        mustChangePassword: Boolean(dto.generateCredentials || dto.password),
        assignedExamIds: dto.examinationIds ?? [],
        verifiedAt: null,
        createdAt: candidate.createdAt.toISOString(),
      }
    );
  }

  async buildCandidateImportTemplate(): Promise<{ buffer: Buffer; fileName: string }> {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Students');
    sheet.columns = [
      { header: 'Candidate Code', key: 'candidateCode', width: 18 },
      { header: 'Student ID', key: 'studentId', width: 16 },
      { header: 'Roll Number', key: 'rollNumber', width: 16 },
      { header: 'Registration Number', key: 'registrationNumber', width: 20 },
      { header: 'First Name', key: 'firstName', width: 18 },
      { header: 'Last Name', key: 'lastName', width: 18 },
      { header: 'Email', key: 'email', width: 28 },
      { header: 'Phone', key: 'phone', width: 16 },
      { header: 'Department', key: 'department', width: 16 },
      { header: 'Branch', key: 'branch', width: 16 },
      { header: 'Password', key: 'password', width: 20 },
    ];
    sheet.getRow(1).font = { bold: true };
    sheet.addRow({
      candidateCode: 'STU-001',
      studentId: 'S2027001',
      rollNumber: 'ROLL-001',
      registrationNumber: 'REG-2027-001',
      firstName: 'Ada',
      lastName: 'Lovelace',
      email: 'ada.lovelace@example.com',
      phone: '+919876543210',
      department: 'CSE',
      branch: 'Main',
      password: 'UniquePass#2027',
    });

    const guide = workbook.addWorksheet('Instructions');
    guide.columns = [{ header: 'Validation Rule', key: 'rule', width: 92 }];
    guide.getRow(1).font = { bold: true };
    [
      'Required: Email + at least one of Candidate Code, Student ID, Roll Number, or Registration Number.',
      'Names: Provide First Name and Last Name (or a single Student Name / Full Name column).',
      'No duplicates: Email, Candidate Code, Student ID, Roll Number, and Registration Number must be unique inside the file.',
      'Exam enrolment: Select the target published examination before clicking Import.',
      'Portal login: If enabling candidate portal login, provide a UNIQUE Password per row (shared passwords are rejected).',
      'Accepted file types: .xlsx, .xls, or .csv (max 10 MB).',
    ].forEach((rule) => guide.addRow({ rule }));

    const arrayBuffer = await workbook.xlsx.writeBuffer();
    return {
      buffer: Buffer.from(arrayBuffer),
      fileName: 'examnexus-bulk-student-import-template.xlsx',
    };
  }

  async previewCandidateImport(dto: CandidateImportPreviewDto): Promise<CandidateImportPreview> {
    const buffer = Buffer.from(dto.contentBase64, 'base64');
    if (!buffer.byteLength || buffer.byteLength > 10 * 1024 * 1024) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Import file must be between 1 byte and 10 MB',
      });
    }
    try {
      const table = await parseCandidateSpreadsheet(dto.fileName, buffer);
      if (!table.headers.length || !table.rows.length) {
        throw new Error('The uploaded spreadsheet contains no candidate rows');
      }
      return buildCandidateImportPreview(table);
    } catch (error) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: error instanceof Error ? error.message : 'Unable to parse candidate spreadsheet',
      });
    }
  }

  async importCandidates(
    tenantId: string,
    dto: CandidateImportDto,
    principal: RequestWithContext['principal'],
    request: RequestWithContext,
  ): Promise<CandidateImportResult> {
    const buffer = Buffer.from(dto.contentBase64, 'base64');
    if (!buffer.byteLength || buffer.byteLength > 10 * 1024 * 1024) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Import file must be between 1 byte and 10 MB',
      });
    }

    let table;
    try {
      table = await parseCandidateSpreadsheet(dto.fileName, buffer);
    } catch (error) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: error instanceof Error ? error.message : 'Unable to parse candidate spreadsheet',
      });
    }

    const { records, errors: parseErrors } = normalizeCandidateImportRows(table, dto.mapping ?? {});
    const duplicateStrategy = dto.duplicateStrategy ?? 'SKIP';
    const errors: CandidateImportRowError[] = [...parseErrors];
    const credentials: CandidateImportCredential[] = [];

    const org = await this.prisma.withTenant(tenantId, (tx) =>
      tx.organisation.findUnique({
        where: { id: tenantId },
        select: { name: true, slug: true, studentLoginConfig: true },
      }),
    );
    const loginCfg = normalizeStudentLoginConfig(org?.studentLoginConfig);
    const requirePasswordChange =
      dto.requirePasswordChange ?? loginCfg.requirePasswordChangeOnFirstLogin;

    if (dto.generateCredentials && dto.manualPassword) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message:
          'A shared password is not permitted. Supply a unique password in each candidate row.',
      });
    }

    let importedCount = 0;
    let updatedCount = 0;
    let skippedCount = 0;

    const [existingCandidates, departments, branches] = await this.prisma.withTenant(
      tenantId,
      (tx) =>
        Promise.all([
          tx.candidate.findMany({
            where: { tenantId },
            select: { id: true, candidateCode: true, email: true, userId: true },
          }),
          tx.department.findMany({
            where: { tenantId },
            select: { id: true, name: true, code: true },
          }),
          tx.branch.findMany({ where: { tenantId }, select: { id: true, name: true, code: true } }),
        ]),
    );

    const byCode = new Map(existingCandidates.map((c) => [c.candidateCode.toLowerCase(), c]));
    const byEmail = new Map(existingCandidates.map((c) => [c.email.toLowerCase(), c]));

    const findDeptId = (val: string | null): string | null => {
      if (!val) return null;
      const lower = val.toLowerCase();
      return (
        departments.find((d) => d.name.toLowerCase() === lower || d.code?.toLowerCase() === lower)
          ?.id ?? null
      );
    };
    const findBranchId = (val: string | null): string | null => {
      if (!val) return null;
      const lower = val.toLowerCase();
      return (
        branches.find((b) => b.name.toLowerCase() === lower || b.code?.toLowerCase() === lower)
          ?.id ?? null
      );
    };

    for (const record of records) {
      const existing =
        byCode.get(record.candidateCode.toLowerCase()) ?? byEmail.get(record.email.toLowerCase());
      if (existing) {
        if (duplicateStrategy === 'FAIL') {
          errors.push({
            row: record.row,
            identifier: record.candidateCode,
            reason: `Candidate "${record.candidateCode}" (${record.email}) already exists`,
          });
          continue;
        }
        if (duplicateStrategy === 'SKIP') {
          skippedCount += 1;
          if (dto.examinationIds?.length) {
            await this.prisma.withTenant(tenantId, (tx) =>
              this.linkCandidateToExamsTx(tx, tenantId, existing.id, dto.examinationIds!),
            );
          }
          continue;
        }
        // UPDATE strategy
        await this.prisma.withTenant(tenantId, async (tx) => {
          await tx.candidate.update({
            where: { id: existing.id },
            data: {
              firstName: record.firstName,
              lastName: record.lastName,
              phone: record.phone,
              studentId: record.studentId,
              rollNumber: record.rollNumber,
              registrationNumber: record.registrationNumber,
              username: record.username,
              customIdentifier: record.customIdentifier,
              departmentId: findDeptId(record.department),
              branchId: findBranchId(record.branch),
            },
          });
          if (dto.examinationIds?.length) {
            await this.linkCandidateToExamsTx(tx, tenantId, existing.id, dto.examinationIds);
          }
        });
        updatedCount += 1;
        if (dto.generateCredentials && !existing.userId) {
          try {
            const cred = await this.provisionCandidatePortalAccount({
              tenantId,
              candidateId: existing.id,
              email: record.email,
              username: record.username,
              firstName: record.firstName,
              lastName: record.lastName,
              organisationName: org?.name ?? 'ExamNexus',
              organisationSlug: org?.slug ?? '',
              allowedIdentifiers: loginCfg.allowedIdentifiers,
              manualPassword: record.password ?? undefined,
              requirePasswordChange,
              sendEmail: dto.sendEmail ?? true,
              request,
            });
            credentials.push({ ...cred, candidateCode: record.candidateCode });
          } catch (err) {
            errors.push({
              row: record.row,
              identifier: record.candidateCode,
              reason: err instanceof Error ? err.message : 'Credential provisioning failed',
            });
          }
        }
        continue;
      }

      try {
        const created = await this.prisma.withTenant(tenantId, async (tx) => {
          const row = await tx.candidate.create({
            data: {
              tenantId,
              candidateCode: record.candidateCode,
              studentId: record.studentId,
              rollNumber: record.rollNumber,
              registrationNumber: record.registrationNumber,
              username: record.username,
              customIdentifier: record.customIdentifier,
              firstName: record.firstName,
              lastName: record.lastName,
              email: record.email,
              phone: record.phone,
              departmentId: findDeptId(record.department),
              branchId: findBranchId(record.branch),
            },
          });
          if (dto.examinationIds?.length) {
            await this.linkCandidateToExamsTx(tx, tenantId, row.id, dto.examinationIds);
          }
          return row;
        });
        byCode.set(record.candidateCode.toLowerCase(), created);
        byEmail.set(record.email.toLowerCase(), created);
        importedCount += 1;

        if (dto.generateCredentials) {
          try {
            const cred = await this.provisionCandidatePortalAccount({
              tenantId,
              candidateId: created.id,
              email: record.email,
              username: record.username,
              firstName: record.firstName,
              lastName: record.lastName,
              organisationName: org?.name ?? 'ExamNexus',
              organisationSlug: org?.slug ?? '',
              allowedIdentifiers: loginCfg.allowedIdentifiers,
              manualPassword: record.password ?? undefined,
              requirePasswordChange,
              sendEmail: dto.sendEmail ?? true,
              request,
            });
            credentials.push({ ...cred, candidateCode: record.candidateCode });
          } catch (err) {
            errors.push({
              row: record.row,
              identifier: record.candidateCode,
              reason: `Candidate imported, but portal credential failed: ${err instanceof Error ? err.message : 'error'}`,
            });
          }
        }
      } catch (err) {
        errors.push({
          row: record.row,
          identifier: record.candidateCode,
          reason: err instanceof Error ? err.message : 'Database insert failed',
        });
      }
    }

    await this.audit.record({
      actorUserId: principal?.userId,
      actorEmail: principal?.email,
      tenantId,
      action: 'candidate.bulk_import',
      resourceType: 'candidate',
      newValues: {
        totalRows: table.rows.length,
        importedCount,
        updatedCount,
        skippedCount,
        failedCount: errors.length,
        credentialsGenerated: credentials.length,
        examinationIds: dto.examinationIds ?? [],
      },
      request,
    });

    return {
      totalRows: table.rows.length,
      importedCount,
      updatedCount,
      skippedCount,
      failedCount: errors.length,
      errors,
      credentials,
    };
  }

  async assignCandidateExams(
    tenantId: string,
    candidateId: string,
    examinationIds: string[],
    principal: RequestWithContext['principal'],
    request: RequestWithContext,
  ): Promise<{ assigned: number }> {
    const assigned = await this.prisma.withTenant(tenantId, async (tx) => {
      const candidate = await tx.candidate.findUnique({ where: { id: candidateId } });
      if (!candidate)
        throw new NotFoundException({
          code: ERROR_CODES.NOT_FOUND,
          message: 'Candidate not found',
        });
      return this.linkCandidateToExamsTx(tx, tenantId, candidateId, examinationIds);
    });
    await this.audit.record({
      actorUserId: principal?.userId,
      actorEmail: principal?.email,
      tenantId,
      action: 'candidate.exams.assigned',
      resourceType: 'candidate',
      resourceId: candidateId,
      newValues: { examinationIds, assigned },
      request,
    });
    return { assigned };
  }

  /**
   * Public instant-enrolment entry point. The caller must already have verified
   * that the requesting organisation administrator holds ORG_CANDIDATES_MANAGE;
   * this method only resolves the organisation's current login policy and
   * provisions the candidate portal account with the student-supplied password.
   */
  async provisionCandidatePortalCredentials(params: {
    tenantId: string;
    candidateId: string;
    email: string;
    username: string | null;
    firstName: string;
    lastName: string;
    manualPassword: string;
    requirePasswordChange?: boolean;
    sendEmail?: boolean;
    request: RequestWithContext;
  }): Promise<CandidateImportCredential> {
    const org = await this.prisma.withTenant(params.tenantId, (tx) =>
      tx.organisation.findUnique({
        where: { id: params.tenantId },
        select: { name: true, slug: true, studentLoginConfig: true },
      }),
    );
    const loginCfg = normalizeStudentLoginConfig(org?.studentLoginConfig);
    return this.provisionCandidatePortalAccount({
      tenantId: params.tenantId,
      candidateId: params.candidateId,
      email: params.email,
      username: params.username,
      firstName: params.firstName,
      lastName: params.lastName,
      organisationName: org?.name ?? 'ExamNexus',
      organisationSlug: org?.slug ?? '',
      allowedIdentifiers: loginCfg.allowedIdentifiers,
      manualPassword: params.manualPassword,
      requirePasswordChange:
        params.requirePasswordChange ?? loginCfg.requirePasswordChangeOnFirstLogin,
      sendEmail: params.sendEmail ?? true,
      request: params.request,
    });
  }

  /** Approved organisations exposed to the public student access portals. */
  async listApprovedOrganisations(): Promise<PublicOrganisationOption[]> {
    return this.prisma.withElevated(
      (tx) =>
        tx.organisation.findMany({
          where: { status: 'APPROVED', deletedAt: null },
          select: { id: true, name: true, slug: true },
          orderBy: { name: 'asc' },
          take: 500,
        }),
      { transaction: false },
    );
  }

  async getStudentLoginConfig(tenantId: string): Promise<StudentLoginConfig> {
    const org = await this.prisma.withTenant(tenantId, (tx) =>
      tx.organisation.findUniqueOrThrow({
        where: { id: tenantId },
        select: { studentLoginConfig: true },
      }),
    );
    return normalizeStudentLoginConfig(org.studentLoginConfig);
  }

  async updateStudentLoginConfig(
    tenantId: string,
    dto: UpdateStudentLoginConfigDto,
    principal: RequestWithContext['principal'],
    request: RequestWithContext,
  ): Promise<StudentLoginConfig> {
    const normalized = normalizeStudentLoginConfig(dto);
    await this.prisma.withTenant(tenantId, (tx) =>
      tx.organisation.update({
        where: { id: tenantId },
        data: { studentLoginConfig: normalized as unknown as Prisma.InputJsonValue },
      }),
    );
    await this.audit.record({
      actorUserId: principal?.userId,
      actorEmail: principal?.email,
      tenantId,
      action: 'organisation.student_login_config.update',
      resourceType: 'organisation',
      resourceId: tenantId,
      newValues: normalized as unknown as Record<string, unknown>,
      request,
    });
    return normalized;
  }

  async getResultSettings(tenantId: string): Promise<ResultDisplayConfig> {
    const org = await this.prisma.withTenant(tenantId, (tx) =>
      tx.organisation.findUniqueOrThrow({
        where: { id: tenantId },
        select: { resultDisplayConfig: true },
      }),
    );
    return normalizeResultDisplayConfig(org.resultDisplayConfig);
  }

  async updateResultSettings(
    tenantId: string,
    dto: UpdateResultDisplayConfigDto,
    principal: RequestWithContext['principal'],
    request: RequestWithContext,
  ): Promise<ResultDisplayConfig> {
    const normalized = normalizeResultDisplayConfig(dto);
    await this.prisma.withTenant(tenantId, (tx) =>
      tx.organisation.update({
        where: { id: tenantId },
        data: { resultDisplayConfig: normalized as unknown as Prisma.InputJsonValue },
      }),
    );
    await this.audit.record({
      actorUserId: principal?.userId,
      actorEmail: principal?.email,
      tenantId,
      action: 'organisation.result_settings.update',
      resourceType: 'organisation',
      resourceId: tenantId,
      newValues: normalized as unknown as Record<string, unknown>,
      request,
    });
    return normalized;
  }

  private async linkCandidateToExamsTx(
    tx: Prisma.TransactionClient,
    tenantId: string,
    candidateId: string,
    examinationIds: string[],
  ): Promise<number> {
    const uniqueIds = [...new Set(examinationIds.filter(Boolean))];
    if (!uniqueIds.length) return 0;
    const exams = await tx.examination.findMany({
      where: { id: { in: uniqueIds }, tenantId },
      select: {
        id: true,
        startsAt: true,
        endsAt: true,
        publishedAt: true,
        studentLoginConfig: true,
      },
    });
    if (exams.length !== uniqueIds.length) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'One or more selected examinations do not belong to this organisation',
      });
    }
    const unpub = exams.find((exam) => !exam.publishedAt);
    if (unpub) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Publish the examination before assigning candidates to it',
      });
    }
    for (const exam of exams) {
      const windowStartAt = exam.startsAt ?? new Date();
      const windowEndAt = exam.endsAt ?? null;
      await tx.candidateExamination.upsert({
        where: { candidateId_examinationId: { candidateId, examinationId: exam.id } },
        create: {
          tenantId,
          candidateId,
          examinationId: exam.id,
          eligible: true,
          eligibleAt: new Date(),
          windowStartAt,
          windowEndAt,
        },
        update: { eligible: true, eligibleAt: new Date(), windowStartAt, windowEndAt },
      });
      if (!exam.studentLoginConfig) continue;
      const loginConfig = normalizeExaminationStudentLoginConfig(exam.studentLoginConfig);
      if (
        loginConfig.passwordMode !== 'PREFIX_IDENTIFIER' &&
        loginConfig.passwordMode !== 'CUSTOM_PATTERN'
      )
        continue;
      const candidate = await tx.candidate.findUnique({ where: { id: candidateId } });
      if (!candidate)
        throw new NotFoundException({
          code: ERROR_CODES.NOT_FOUND,
          message: 'Candidate not found',
        });
      let user = candidate.userId
        ? await tx.user.findUnique({ where: { id: candidate.userId } })
        : null;
      if (!user) {
        const conflictingUser = await tx.user.findUnique({ where: { email: candidate.email } });
        if (conflictingUser) {
          throw new ConflictException({
            code: ERROR_CODES.CONFLICT,
            message: `Candidate ${candidate.candidateCode} has an email already attached to another portal account.`,
          });
        }
        const candidateRole = await tx.role.findFirst({ where: { tenantId, name: 'CANDIDATE' } });
        if (!candidateRole)
          throw new NotFoundException({
            code: ERROR_CODES.NOT_FOUND,
            message: 'Candidate role is missing',
          });
        user = await tx.user.create({
          data: {
            tenantId,
            email: candidate.email,
            passwordHash: null,
            status: 'ACTIVE',
            emailVerifiedAt: new Date(),
          },
        });
        await tx.userProfile.create({
          data: {
            tenantId,
            userId: user.id,
            firstName: candidate.firstName,
            lastName: candidate.lastName,
          },
        });
        await tx.organisationMembership.create({
          data: {
            tenantId,
            userId: user.id,
            isPrimary: true,
            status: 'ACTIVE',
            joinedAt: new Date(),
          },
        });
        await tx.userRole.create({ data: { tenantId, userId: user.id, roleId: candidateRole.id } });
        await tx.candidate.update({ where: { id: candidate.id }, data: { userId: user.id } });
      }
      const passwordHash = await this.crypto.hashSecret(
        deriveExaminationPassword(candidate, loginConfig),
      );
      await tx.examinationCandidateCredential.upsert({
        where: { candidateId_examinationId: { candidateId, examinationId: exam.id } },
        create: {
          tenantId,
          candidateId,
          examinationId: exam.id,
          passwordHash,
          configHash: examinationLoginConfigHash(loginConfig),
          requirePasswordChange: loginConfig.requirePasswordChangeOnFirstLogin,
          passwordOverride: false,
        },
        update: {
          passwordHash,
          configHash: examinationLoginConfigHash(loginConfig),
          requirePasswordChange: loginConfig.requirePasswordChangeOnFirstLogin,
          passwordOverride: false,
        },
      });
    }
    return exams.length;
  }

  private async provisionCandidatePortalAccount(params: {
    tenantId: string;
    candidateId: string;
    email: string;
    username: string | null;
    firstName: string;
    lastName: string;
    organisationName: string;
    organisationSlug: string;
    allowedIdentifiers: string[];
    manualPassword?: string;
    existingUserId?: string;
    requirePasswordChange: boolean;
    sendEmail: boolean;
    request: RequestWithContext;
    transaction?: Prisma.TransactionClient;
    deferNotificationDispatch?: boolean;
  }): Promise<
    CandidateImportCredential & {
      pendingNotification?: {
        id: string;
        tenantId: string | null;
        channel: string;
        templateKey: string | null;
        recipient: string;
        subject: string | null;
        body: string;
        status: string;
      } | null;
    }
  > {
    const plainPassword = params.manualPassword ?? '';
    if (!isStrongPassword(plainPassword)) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message:
          'A unique, strong password is required for this candidate. Temporary password generation is disabled.',
      });
    }
    const passwordHash = await this.crypto.hashSecret(plainPassword);
    if (params.existingUserId) {
      const findExistingUser = (tx: Prisma.TransactionClient) =>
        tx.user.findFirst({
          where: { id: params.existingUserId, email: params.email },
          select: { id: true },
        });
      const existingUser = params.transaction
        ? await findExistingUser(params.transaction)
        : await this.prisma.withTenant(params.tenantId, findExistingUser);
      if (!existingUser) {
        throw new ConflictException({
          code: ERROR_CODES.CONFLICT,
          message: 'The candidate portal account no longer matches the registered candidate.',
        });
      }
    } else {
      const emailConflict = await this.prisma.withElevated((tx) =>
        tx.user.findFirst({
          where: {
            OR: [
              { email: params.email },
              ...(params.username ? [{ username: params.username }] : []),
            ],
          },
          select: { id: true },
        }),
      );
      if (emailConflict) {
        throw new ConflictException({
          code: ERROR_CODES.CONFLICT,
          message: `Email or username already in use for portal access (${params.email})`,
        });
      }
    }

    let notificationRow: {
      id: string;
      tenantId: string | null;
      channel: string;
      templateKey: string | null;
      recipient: string;
      subject: string | null;
      body: string;
      status: string;
    } | null = null;

    const persistAccount = async (tx: Prisma.TransactionClient) => {
      const candidateRole = await tx.role.findFirst({
        where: { tenantId: params.tenantId, name: 'CANDIDATE' },
      });
      if (!candidateRole) {
        throw new NotFoundException({
          code: ERROR_CODES.NOT_FOUND,
          message: 'Candidate role is missing',
        });
      }
      const user = params.existingUserId
        ? await tx.user.update({
            where: { id: params.existingUserId },
            data: {
              username: params.username,
              passwordHash,
              status: 'ACTIVE',
              emailVerifiedAt: new Date(),
              mustChangePassword: params.requirePasswordChange,
            },
          })
        : await tx.user.create({
            data: {
              tenantId: params.tenantId,
              email: params.email,
              username: params.username,
              passwordHash,
              status: 'ACTIVE',
              emailVerifiedAt: new Date(),
              mustChangePassword: params.requirePasswordChange,
            },
          });
      if (!params.existingUserId) {
        await tx.userProfile.create({
          data: {
            tenantId: params.tenantId,
            userId: user.id,
            firstName: params.firstName,
            lastName: params.lastName,
          },
        });
        await tx.organisationMembership.create({
          data: {
            tenantId: params.tenantId,
            userId: user.id,
            isPrimary: true,
            status: 'ACTIVE',
            joinedAt: new Date(),
          },
        });
        await tx.userRole.create({
          data: { tenantId: params.tenantId, userId: user.id, roleId: candidateRole.id },
        });
      }
      await tx.candidate.update({ where: { id: params.candidateId }, data: { userId: user.id } });

      if (params.sendEmail) {
        const identifierHint = params.allowedIdentifiers.join(', ');
        notificationRow = await tx.notification.create({
          data: {
            tenantId: params.tenantId,
            userId: user.id,
            candidateId: params.candidateId,
            channel: 'EMAIL',
            templateKey: 'candidate.credentials.email',
            recipient: params.email,
            subject: `${params.organisationName} — Candidate Portal Access`,
            body: `Hello ${params.firstName} ${params.lastName},\n\nYour ExamNexus candidate portal account for ${params.organisationName}${params.organisationSlug ? ` (${params.organisationSlug})` : ''} is active.\nLogin email: ${params.email}${params.username ? `\nUsername: ${params.username}` : ''}\nAllowed identifiers: ${identifierHint}\nPlease use the password provided to you by your organisation administrator.`,
          },
        });
      }
    };
    if (params.transaction) {
      await persistAccount(params.transaction);
    } else {
      await this.prisma.withTenant(params.tenantId, persistAccount);
    }

    let notificationStatus = params.sendEmail ? 'QUEUED' : 'SKIPPED';
    if (notificationRow && this.notifications && !params.deferNotificationDispatch) {
      const sent = await this.notifications.dispatch(notificationRow, params.request);
      notificationStatus = sent ? 'SENT' : 'FAILED';
    }

    return {
      candidateId: params.candidateId,
      candidateCode: '',
      email: params.email,
      username: params.username,
      notificationStatus,
      ...(params.deferNotificationDispatch ? { pendingNotification: notificationRow } : {}),
    };
  }

  async updateCandidateStatus(
    tenantId: string,
    candidateId: string,
    status: string,
    principal: RequestWithContext['principal'],
    request: RequestWithContext,
  ): Promise<{ success: true }> {
    const updated = await this.prisma.withTenant(tenantId, (tx) =>
      tx.candidate.updateMany({ where: { id: candidateId, tenantId }, data: { status } }),
    );
    if (updated.count === 0) {
      throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Candidate not found' });
    }
    await this.audit.record({
      actorUserId: principal?.userId,
      actorEmail: principal?.email,
      tenantId,
      action: 'candidate.status.update',
      resourceType: 'candidate',
      resourceId: candidateId,
      newValues: { status },
      request,
    });
    return { success: true };
  }

  // -------------------------------------------------------------------------
  // Verification documents (configured storage adapter: local or S3)
  // -------------------------------------------------------------------------

  private async storeRegistrationDocuments(
    tenantId: string,
    documents: RegisterDocumentDto[],
  ): Promise<string[]> {
    this.assertRegistrationDocuments(documents);
    assertSafeObjectKey(tenantId);
    const storage = this.storage;

    const objectKeys: string[] = [];
    for (const document of documents) {
      const bytes = Buffer.from(document.contentBase64, 'base64');
      assertVerificationDocumentType(document.documentType);
      const objectKey = `${document.documentType}_${randomUUID()}`;
      await storage.put(tenantId, objectKey, bytes);
      objectKeys.push(objectKey);
      await this.prisma.withElevated((tx) =>
        tx.fileObject.create({
          data: {
            tenantId,
            objectKey,
            bucket: storage.bucket ?? 'local',
            mimeType: document.mimeType ?? 'application/octet-stream',
            sizeBytes: BigInt(bytes.byteLength),
            purpose: `verification:${document.documentType}`,
            uploadedBy: null,
          },
        }),
      );
    }
    return objectKeys;
  }

  /** Fails registration before any organisation row exists when evidence is invalid. */
  private assertRegistrationDocuments(documents: RegisterDocumentDto[]): void {
    if (documents.length > 5) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'A maximum of five verification documents may be submitted',
      });
    }
    for (const document of documents) {
      const bytes = Buffer.from(document.contentBase64, 'base64');
      if (bytes.byteLength === 0 || bytes.byteLength > 10 * 1024 * 1024) {
        throw new BadRequestException({
          code: ERROR_CODES.VALIDATION_ERROR,
          message: `Document ${document.fileName} must be between 1 byte and 10 MB`,
        });
      }
      assertVerificationDocumentType(document.documentType);
    }
  }

  async uploadDocument(
    tenantId: string,
    organisationId: string,
    dto: DocumentUploadDto,
    principal: RequestWithContext['principal'],
    request: RequestWithContext,
  ): Promise<{ objectKey: string; documentType: string }> {
    if (tenantId !== organisationId) {
      throw new ForbiddenException({
        code: ERROR_CODES.TENANT_ACCESS_DENIED,
        message: 'Cross-tenant document upload denied',
      });
    }
    assertSafeObjectKey(tenantId);
    const bytes = Buffer.from(dto.contentBase64, 'base64');
    if (bytes.byteLength === 0 || bytes.byteLength > 10 * 1024 * 1024) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Document must be between 1 byte and 10 MB',
      });
    }
    assertVerificationDocumentType(dto.documentType);
    const storage = this.storage;
    const objectKey = `${dto.documentType}_${randomUUID()}`;
    await storage.put(tenantId, objectKey, bytes);

    await this.prisma.withTenant(tenantId, async (tx) => {
      await tx.fileObject.create({
        data: {
          tenantId,
          objectKey,
          bucket: storage.bucket ?? 'local',
          mimeType: dto.mimeType ?? 'application/octet-stream',
          sizeBytes: BigInt(bytes.byteLength),
          purpose: `verification:${dto.documentType}`,
          uploadedBy: principal?.userId ?? null,
        },
      });
      const verification = await tx.organisationVerification.findFirst({
        where: { tenantId },
        orderBy: { createdAt: 'desc' },
      });
      if (verification) {
        await tx.organisationVerification.update({
          where: { id: verification.id },
          data: { documentKeys: [...readDocumentKeys(verification.documentKeys), objectKey] },
        });
      }
    });
    await this.audit.record({
      actorUserId: principal?.userId,
      actorEmail: principal?.email,
      tenantId,
      action: 'organisation.document.upload',
      resourceType: 'file_object',
      resourceId: objectKey,
      newValues: {
        documentType: dto.documentType,
        fileName: dto.fileName,
        sizeBytes: bytes.byteLength,
      },
      request,
    });
    return { objectKey, documentType: dto.documentType };
  }

  async readDocument(
    tenantId: string | null,
    organisationId: string,
    objectKey: string,
  ): Promise<{ bytes: Buffer; mimeType: string; fileName: string }> {
    if (tenantId && tenantId !== organisationId) {
      throw new ForbiddenException({
        code: ERROR_CODES.TENANT_ACCESS_DENIED,
        message: 'Cross-tenant document access denied',
      });
    }
    assertSafeObjectKey(organisationId);
    const documentKey = resolveDocumentKey(objectKey);
    const file = await this.prisma.withElevated((tx) =>
      tx.fileObject.findFirst({ where: { tenantId: organisationId, objectKey } }),
    );
    if (!file)
      throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Document not found' });
    const bytes = await this.storage.get(organisationId, documentKey.fileName);
    return { bytes, mimeType: file.mimeType, fileName: documentKey.downloadName };
  }

  // -------------------------------------------------------------------------

  /** Best-effort; a missing Redis dependency must never fail a reactivation. */
  private async clearLockoutCounters(identity: {
    userId: string;
    email?: string | null;
    username?: string | null;
  }) {
    try {
      await this.rateLimit?.clearUserFailures?.(identity);
    } catch {
      await this.audit.record({
        actorUserId: identity.userId,
        action: 'auth.lockout_counter_cleanup.failed',
        resourceType: 'user',
        resourceId: identity.userId,
        outcome: 'FAILURE',
        newValues: { reason: 'rate_limit_store_unavailable' },
      });
    }
  }

  /** A userId is only actionable when it has a live membership in this tenant. */
  private async assertActiveMembership(
    tx: Prisma.TransactionClient,
    tenantId: string,
    userId: string,
  ): Promise<void> {
    const membership = await tx.organisationMembership.findFirst({
      where: { tenantId, userId, status: 'ACTIVE' },
    });
    if (!membership) {
      throw new ForbiddenException({
        code: ERROR_CODES.FORBIDDEN,
        message: 'User is not an active member of this organisation',
      });
    }
  }

  private async primaryAdminId(tenantId: string): Promise<string> {
    const membership = await this.prisma.withElevated((tx) =>
      tx.organisationMembership.findFirst({ where: { tenantId, isPrimary: true } }),
    );
    if (!membership) throw new Error('Primary administrator was not created');
    return membership.userId;
  }

  private async seedRoles(
    tx: Prisma.TransactionClient,
    tenantId: string,
    creatorId: string,
  ): Promise<Map<string, string>> {
    const permissions = await tx.permission.findMany();
    const byKey = new Map(permissions.map((permission) => [permission.key, permission.id]));
    const ids = new Map<string, string>();
    for (const [name, keys] of Object.entries(TENANT_ROLE_PERMISSIONS)) {
      const role = await tx.role.create({
        data: { tenantId, name, isSystem: true, createdBy: creatorId },
      });
      ids.set(name, role.id);
      const links = keys.flatMap((key) => {
        const permissionId = byKey.get(key);
        return permissionId ? [{ tenantId, roleId: role.id, permissionId }] : [];
      });
      if (links.length) await tx.rolePermission.createMany({ data: links });
    }
    return ids;
  }

  private async seedDepartments(
    tx: Prisma.TransactionClient,
    tenantId: string,
  ): Promise<Map<string, string>> {
    const management = ORGANISATION_DEPARTMENTS.find((d) => d.code === 'MANAGEMENT') ?? {
      code: 'MANAGEMENT',
      name: 'Management Department',
    };
    await tx.department.createMany({
      data: [
        {
          tenantId,
          code: management.code,
          name: management.name,
        },
      ],
      skipDuplicates: true,
    });
    const departments = await tx.department.findMany({
      where: { tenantId },
      select: { id: true, code: true },
    });
    return new Map(
      departments
        .filter(
          (department): department is typeof department & { code: string } =>
            department.code !== null,
        )
        .map((department) => [department.code, department.id]),
    );
  }

  private async ensureOrganisationDefaults(tenantId: string): Promise<void> {
    await this.prisma.withTenant(tenantId, async (tx) => {
      const existing = await tx.role.findMany({
        where: { tenantId, isSystem: true },
        select: { name: true },
      });
      const existingNames = new Set(existing.map((role) => role.name));
      const permissions = await tx.permission.findMany({ select: { id: true, key: true } });
      const permissionIds = new Map(
        permissions.map((permission) => [permission.key, permission.id]),
      );

      for (const [name, keys] of Object.entries(TENANT_ROLE_PERMISSIONS)) {
        if (existingNames.has(name)) continue;
        const role = await tx.role.create({
          data: { tenantId, name, isSystem: true },
        });
        const links = keys.flatMap((key) => {
          const permissionId = permissionIds.get(key);
          return permissionId ? [{ tenantId, roleId: role.id, permissionId }] : [];
        });
        if (links.length) {
          await tx.rolePermission.createMany({ data: links, skipDuplicates: true });
        }
      }
    });
  }

  private toOrganisationView(row: {
    id: string;
    name: string;
    legalName: string | null;
    slug: string;
    registrationNumber: string | null;
    officialEmail: string;
    contactPhone: string | null;
    website: string | null;
    logoKey: string | null;
    primaryColour: string | null;
    address: Prisma.JsonValue;
    totalStudents: number | null;
    status: string;
    verificationSubmittedAt: Date | null;
    approvedAt: Date | null;
    suspendedAt: Date | null;
    suspendedUntil: Date | null;
    disabledAt?: Date | null;
    blacklistedAt?: Date | null;
    statusReason?: string | null;
    createdAt: Date;
  }): OrganisationView {
    return {
      id: row.id,
      name: row.name,
      legalName: row.legalName ?? null,
      slug: row.slug,
      registrationNumber: row.registrationNumber,
      officialEmail: row.officialEmail,
      contactPhone: row.contactPhone,
      website: row.website,
      logoKey: row.logoKey,
      primaryColour: row.primaryColour,
      address: row.address,
      totalStudents: row.totalStudents ?? null,
      status: row.status as OrganisationView['status'],
      verificationSubmittedAt: row.verificationSubmittedAt?.toISOString() ?? null,
      approvedAt: row.approvedAt?.toISOString() ?? null,
      suspendedAt: row.suspendedAt?.toISOString() ?? null,
      suspendedUntil: row.suspendedUntil?.toISOString() ?? null,
      disabledAt: row.disabledAt?.toISOString() ?? null,
      blacklistedAt: row.blacklistedAt?.toISOString() ?? null,
      statusReason: row.statusReason ?? null,
      createdAt: row.createdAt.toISOString(),
    };
  }
}
