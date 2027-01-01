import { randomBytes, randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma, type Certificate } from '@prisma/client';
import {
  ERROR_CODES,
  type CertificateVerificationView,
  type CertificateView,
  type Principal,
} from '@examnexus/shared';
import { PrismaService } from '../../database/prisma.service';
import { AuditService } from '../../common/services/audit.service';
import { RateLimitService } from '../../common/services/rate-limit.service';
import type { RequestWithContext } from '../../common/middleware/request-context.middleware';
import { buildCertificatePdf } from './certificate-pdf';

type CertificateWithRelations = Certificate & {
  result: {
    score: number;
    maxScore: number;
    status: string;
    approvedBy?: string | null;
    candidate: { firstName: string; lastName: string; candidateCode: string };
    examination: { title: string };
  };
};

interface CertificateMeta {
  examinerName?: string | null;
  organisationName?: string | null;
}

/** Certificates are generated from published, passed results and verified by a random public code. */
@Injectable()
export class CertificatesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    @Optional() private readonly config?: ConfigService,
    @Optional() private readonly rateLimit?: RateLimitService,
  ) {}

  private async resolveMeta(
    tx: Prisma.TransactionClient,
    row: CertificateWithRelations,
  ): Promise<CertificateMeta> {
    let examinerName: string | null = null;
    let organisationName: string | null = null;
    const maybeTx = tx as unknown as {
      user?: {
        findUnique?: (args: unknown) => Promise<{
          email?: string;
          profile?: { firstName?: string | null; lastName?: string | null } | null;
        } | null>;
      };
      organisation?: { findUnique?: (args: unknown) => Promise<{ name?: string | null } | null> };
    };
    if (row.result.approvedBy && maybeTx.user?.findUnique) {
      try {
        const examiner = await maybeTx.user.findUnique({
          where: { id: row.result.approvedBy },
          select: {
            email: true,
            profile: { select: { firstName: true, lastName: true } },
          },
        });
        if (examiner) {
          const full = `${examiner.profile?.firstName ?? ''} ${examiner.profile?.lastName ?? ''}`.trim();
          examinerName = full || examiner.email || null;
        }
      } catch {
        examinerName = null;
      }
    }
    if (row.tenantId && maybeTx.organisation?.findUnique) {
      try {
        const org = await maybeTx.organisation.findUnique({
          where: { id: row.tenantId },
          select: { name: true },
        });
        organisationName = org?.name ?? null;
      } catch {
        organisationName = null;
      }
    }
    return {
      examinerName: examinerName ?? (row.result.approvedBy ? `Examiner (${row.result.approvedBy.slice(0, 8)})` : 'Authorised Examiner'),
      organisationName,
    };
  }

  private renderPdf(row: CertificateWithRelations, meta: CertificateMeta = {}): { data: Buffer; fileName: string } {
    const view = this.toView(row, meta);
    const origin = (
      this.config?.get<string>('app.webPublicUrl') ||
      this.config?.get<string[]>('app.corsOrigins')?.[0] ||
      'http://localhost:5173'
    ).replace(/\/+$/, '');
    const verifyUrl = `${origin}/verify-certificate?code=${encodeURIComponent(view.verificationCode)}`;
    const examinerLabel = view.examinerName || 'Authorised Examiner';
    const data = buildCertificatePdf(
      [
        'ExamNexus Certificate of Achievement',
        ...(view.organisationName ? [`Issued by: ${view.organisationName}`] : []),
        '',
        `Awarded to: ${view.candidateName}`,
        `Examination: ${view.examinationTitle}`,
        `Score: ${view.score} / ${view.maxScore}`,
        `Examiner: ${examinerLabel}`,
        `Issued: ${view.issuedAt.slice(0, 10)}`,
        `Certificate: ${view.certificateNumber}`,
        `Verification: ${view.verificationCode}`,
        '',
        'Certified with the official ExamNexus Verification Seal.',
        'Scan the QR code or visit the public verification page.',
      ],
      verifyUrl,
      {
        applicationName: 'ExamNexus',
        examinerName: examinerLabel,
        organisationName: view.organisationName ?? undefined,
        issuedDate: view.issuedAt.slice(0, 10),
        certificateNumber: view.certificateNumber,
      },
    );
    return { data, fileName: `${view.certificateNumber}.pdf` };
  }

  async list(tenantId: string, resultId?: string): Promise<CertificateView[]> {
    return this.prisma.withTenant(tenantId, async (tx) => {
      const rows = await tx.certificate.findMany({
        where: resultId ? { resultId } : {},
        include: { result: { include: { candidate: true, examination: true } } },
        orderBy: { issuedAt: 'desc' },
        take: 200,
      });
      return Promise.all(
        rows.map(async (row) => {
          const typed = row as CertificateWithRelations;
          const meta = await this.resolveMeta(tx, typed);
          return this.toView(typed, meta);
        }),
      );
    });
  }

  async issue(
    tenantId: string,
    resultId: string,
    principal: Principal,
    request: RequestWithContext,
  ): Promise<CertificateView> {
    return this.prisma.withTenant(tenantId, async (tx) => {
      const result = await tx.result.findUnique({
        where: { id: resultId },
        include: { candidate: true, examination: true },
      });
      if (!result) throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Result not found' });
      if (result.status !== 'PUBLISHED') {
        throw new BadRequestException({ code: ERROR_CODES.VALIDATION_ERROR, message: 'Only a published result can be certified' });
      }
      if (!result.passed) {
        throw new BadRequestException({ code: ERROR_CODES.VALIDATION_ERROR, message: 'Only a passing result can be certified' });
      }
      const existing = await tx.certificate.findUnique({ where: { resultId } });
      if (existing) {
        const withRelations = (await tx.certificate.findUnique({
          where: { id: existing.id },
          include: { result: { include: { candidate: true, examination: true } } },
        })) as CertificateWithRelations;
        const meta = await this.resolveMeta(tx, withRelations);
        return this.toView(withRelations, meta);
      }

      const year = new Date().getUTCFullYear();
      const certificate = await tx.certificate.create({
        data: {
          tenantId,
          resultId,
          certificateNumber: `EXN-${year}-${randomUUID().slice(0, 8).toUpperCase()}`,
          verificationCode: randomBytes(20).toString('hex'),
          issuedAt: new Date(),
        },
      });
      const withRelations = (await tx.certificate.findUnique({
        where: { id: certificate.id },
        include: { result: { include: { candidate: true, examination: true } } },
      })) as CertificateWithRelations;
      await this.audit.record({
        actorUserId: principal.userId,
        tenantId,
        action: 'certificate.issued',
        resourceType: 'certificate',
        resourceId: certificate.id,
        newValues: { resultId, certificateNumber: certificate.certificateNumber },
        request,
      });
      const meta = await this.resolveMeta(tx, withRelations);
      return this.toView(withRelations, meta);
    });
  }

  async pdf(tenantId: string, certificateId: string): Promise<{ data: Buffer; fileName: string }> {
    return this.prisma.withTenant(tenantId, async (tx) => {
      const row = await tx.certificate.findUnique({
        where: { id: certificateId },
        include: { result: { include: { candidate: true, examination: true } } },
      });
      if (!row) throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Certificate not found' });
      if (row.revokedAt) {
        throw new ConflictException({ code: ERROR_CODES.CONFLICT, message: 'A revoked certificate cannot be downloaded' });
      }
      const typed = row as CertificateWithRelations;
      const meta = await this.resolveMeta(tx, typed);
      return this.renderPdf(typed, meta);
    });
  }

  /** Candidate-facing download, strictly scoped to the authenticated candidate's own certificate. */
  async pdfForCandidate(
    tenantId: string,
    principal: Principal,
  ): Promise<{ data: Buffer; fileName: string }> {
    return this.prisma.withTenant(tenantId, async (tx) => {
      const candidate = await tx.candidate.findFirst({
        where: { tenantId, userId: principal.userId },
        select: { id: true },
      });
      if (!candidate) {
        throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Certificate not found' });
      }
      const row = await tx.certificate.findFirst({
        where: {
          tenantId,
          revokedAt: null,
          result: { candidateId: candidate.id, status: 'PUBLISHED', passed: true },
        },
        include: { result: { include: { candidate: true, examination: true } } },
        orderBy: { issuedAt: 'desc' },
      });
      if (!row) {
        throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Certificate not found' });
      }
      const typed = row as CertificateWithRelations;
      const meta = await this.resolveMeta(tx, typed);
      return this.renderPdf(typed, meta);
    });
  }

  async revoke(
    tenantId: string,
    certificateId: string,
    reason: string | undefined,
    principal: Principal,
    request: RequestWithContext,
  ): Promise<CertificateView> {
    return this.prisma.withTenant(tenantId, async (tx) => {
      const row = await tx.certificate.findUnique({ where: { id: certificateId } });
      if (!row) throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Certificate not found' });
      if (row.revokedAt) return this.listOne(tx, certificateId);
      const updated = (await tx.certificate.update({
        where: { id: certificateId },
        data: { revokedAt: new Date() },
        include: { result: { include: { candidate: true, examination: true } } },
      })) as CertificateWithRelations;
      await this.audit.record({
        actorUserId: principal.userId,
        tenantId,
        action: 'certificate.revoked',
        resourceType: 'certificate',
        resourceId: certificateId,
        previousValues: { revokedAt: null },
        newValues: { revokedAt: updated.revokedAt?.toISOString() ?? null, reason: reason ?? null },
        request,
      });
      const meta = await this.resolveMeta(tx, updated);
      return this.toView(updated, meta);
    });
  }

  /** Public verification oracle: the random code is the only identifier accepted. */
  async verify(code: string, clientIp = 'unknown'): Promise<CertificateVerificationView> {
    await this.rateLimit?.consume('certificate-verify', clientIp, 60, 600);
    const trimmed = code.trim();
    if (!/^[a-f0-9]{16,120}$/i.test(trimmed)) return { valid: false, reason: 'NOT_FOUND' };
    return this.prisma.withElevated(async (tx) => {
      const row = await tx.certificate.findUnique({
        where: { verificationCode: trimmed.toLowerCase() },
        include: { result: { include: { candidate: true, examination: true } } },
      });
      if (!row) return { valid: false, reason: 'NOT_FOUND' };
      if (row.revokedAt) return { valid: false, reason: 'REVOKED', certificateNumber: row.certificateNumber };
      if (row.result.status !== 'PUBLISHED') {
        return { valid: false, reason: 'RESULT_NOT_PUBLISHED', certificateNumber: row.certificateNumber };
      }
      const typed = row as CertificateWithRelations;
      const meta = await this.resolveMeta(tx, typed);
      return {
        valid: true,
        certificateNumber: row.certificateNumber,
        candidateName: `${row.result.candidate.firstName} ${row.result.candidate.lastName}`.trim(),
        examinationTitle: row.result.examination.title,
        score: row.result.score,
        maxScore: row.result.maxScore,
        issuedAt: row.issuedAt.toISOString(),
        examinerName: meta.examinerName ?? null,
        organisationName: meta.organisationName ?? null,
      };
    });
  }

  private async listOne(tx: Prisma.TransactionClient, certificateId: string): Promise<CertificateView> {
    const row = await tx.certificate.findUnique({
      where: { id: certificateId },
      include: { result: { include: { candidate: true, examination: true } } },
    });
    if (!row) throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Certificate not found' });
    const typed = row as CertificateWithRelations;
    const meta = await this.resolveMeta(tx, typed);
    return this.toView(typed, meta);
  }

  private toView(row: CertificateWithRelations, meta: CertificateMeta = {}): CertificateView {
    return {
      id: row.id,
      certificateNumber: row.certificateNumber,
      verificationCode: row.verificationCode,
      resultId: row.resultId,
      candidateName: `${row.result.candidate.firstName} ${row.result.candidate.lastName}`.trim() || row.result.candidate.candidateCode,
      examinationTitle: row.result.examination.title,
      score: row.result.score,
      maxScore: row.result.maxScore,
      issuedAt: row.issuedAt.toISOString(),
      revokedAt: row.revokedAt?.toISOString() ?? null,
      pdfAvailable: !row.revokedAt,
      examinerName: meta.examinerName ?? null,
      organisationName: meta.organisationName ?? null,
    };
  }
}
