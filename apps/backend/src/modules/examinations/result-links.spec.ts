import { GoneException, NotFoundException } from '@nestjs/common';
import ExcelJS from 'exceljs';
import { ExamType } from '@examnexus/shared';
import { CryptoService } from '../../common/crypto/crypto.service';
import { ResultsService } from '../advanced/results.service';
import { ExaminationsService } from './examinations.service';
import { RESULT_LINK_EXPIRY_DAYS, RESULT_LINK_EXPIRY_MS } from './result-config';
import { ResultLinksService } from './result-links.service';

const configStub = {
  getOrThrow: () => Buffer.from('0123456789abcdef0123456789abcdef').toString('base64'),
  get: () => undefined,
} as never;

describe('Result links (27-day expiry), public identifier lookup & Excel export', () => {
  it('automatically generates a 27-day ResultLink when an examination is published', async () => {
    const createdLinks: Array<Record<string, unknown>> = [];
    const examRow = {
      id: 'exam-1',
      tenantId: 'tenant-1',
      title: 'Annual Physics Exam',
      description: null,
      category: null,
      type: ExamType.IMMEDIATE,
      status: 'DRAFT',
      instructions: null,
      durationMinutes: 60,
      startsAt: null,
      endsAt: null,
      timezone: 'UTC',
      maxAttempts: 1,
      passingMarks: 5,
      totalMarks: 10,
      negativeMarking: 0,
      randomiseQuestions: false,
      randomiseOptions: false,
      version: 1,
      publishedAt: null as Date | null,
      resultDisplayConfig: null,
      studentLoginConfig: {
        identifierType: 'ROLL_NUMBER',
        identifierLabel: null,
        passwordMode: 'EXISTING',
        passwordRule: {
          minLength: 8,
          requireUppercase: true,
          requireLowercase: true,
          requireNumber: true,
          requireSymbol: true,
        },
      },
      createdAt: new Date(),
    };

    const tx = {
      examination: {
        findUnique: jest.fn(async () => ({ ...examRow })),
        update: jest.fn(async ({ data }: { data: { status: string; publishedAt: Date } }) => {
          examRow.status = data.status;
          examRow.publishedAt = data.publishedAt;
          return { ...examRow };
        }),
      },
      examinationSection: {
        findMany: jest.fn(async () => [
          {
            id: 'sec-1',
            name: 'Main',
            description: null,
            position: 0,
            marks: 10,
          },
        ]),
      },
      questionSet: {
        findMany: jest.fn(async () => [
          {
            id: 'set-1',
            name: 'exam:exam-1:section:sec-1',
          },
        ]),
      },
      questionSetItem: {
        findMany: jest.fn(async () => [{ questionId: 'q-1', position: 0 }]),
      },
      question: {
        findMany: jest.fn(async () => [
          {
            id: 'q-1',
            type: 'SINGLE_CHOICE',
            prompt: 'Speed of light unit?',
            marks: 10,
            negativeMarks: 0,
            difficulty: 'EASY',
            sectionId: 'sec-1',
            explanation: null,
            tags: ['Physics'],
            options: [{ id: 'o-1', label: 'A', content: 'm/s', position: 0, isCorrect: true }],
          },
        ]),
      },
      examinationSecurityPolicy: { findUnique: jest.fn(async () => null) },
      examinationVersion: {
        findUnique: jest.fn(async () => null),
        create: jest.fn(async () => ({})),
      },
      organisation: {
        findUnique: jest.fn(async () => ({
          resultDisplayConfig: { resultIdentifierType: 'ROLL_NUMBER', showResultImmediately: false },
        })),
      },
      candidateExamination: { findMany: jest.fn(async () => []) },
      resultLink: {
        findFirst: jest.fn(async () => {
          const last = createdLinks[createdLinks.length - 1];
          return last ? { ...last, examination: { title: examRow.title } } : null;
        }),
        create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
          const saved = {
            id: 'link-1',
            ...data,
            closedAt: null,
            closedBy: null,
            accessCount: 0,
            lastAccessedAt: null,
            createdAt: new Date(),
            updatedAt: new Date(),
          };
          createdLinks.push(saved);
          return { ...saved, examination: { title: examRow.title } };
        }),
      },
    };

    const prisma = { withTenant: jest.fn(async (_t: string, fn: (t: unknown) => Promise<unknown>) => fn(tx)) };
    const audit = { record: jest.fn(async () => undefined) };
    const resultLinks = new ResultLinksService(prisma as never, audit as never);
    const exams = new ExaminationsService(prisma as never, audit as never, new CryptoService(configStub), undefined, resultLinks);

    const view = await exams.publish('tenant-1', 'exam-1', { userId: 'org-admin' } as never, {} as never);
    expect(createdLinks).toHaveLength(1);
    expect(view.activeResultLink).toBeTruthy();
    expect(view.activeResultLink?.identifierType).toBe('ROLL_NUMBER');
    expect(view.activeResultLink?.status).toBe('ACTIVE');
    expect(view.activeResultLink?.remainingDays).toBe(RESULT_LINK_EXPIRY_DAYS);

    const activatedMs = new Date(view.activeResultLink!.activatedAt).getTime();
    const expiresMs = new Date(view.activeResultLink!.expiresAt).getTime();
    expect(expiresMs - activatedMs).toBe(RESULT_LINK_EXPIRY_MS);
  });

  it('enforces exact 27-day expiry and manual closure at the backend/database level', async () => {
    const expiredUpdate = jest.fn(async () => ({}));
    const pastExpiry = new Date(Date.now() - 1000);
    const expiredLinkRow = {
      id: 'link-exp',
      tenantId: 'tenant-1',
      examinationId: 'exam-1',
      token: 'expired-tok',
      identifierType: 'ROLL_NUMBER',
      identifierLabel: null,
      status: 'ACTIVE',
      activatedAt: new Date(pastExpiry.getTime() - RESULT_LINK_EXPIRY_MS),
      expiresAt: pastExpiry,
      closedAt: null,
      closedBy: null,
      createdBy: null,
      accessCount: 2,
      lastAccessedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      organisation: {
        id: 'tenant-1',
        name: 'Apex Org',
        slug: 'apex',
        status: 'APPROVED',
        deletedAt: null,
        resultDisplayConfig: null,
      },
      examination: {
        id: 'exam-1',
        title: 'Final Exam',
        passingMarks: 40,
        totalMarks: 100,
        resultDisplayConfig: null,
      },
    };

    const closedLinkRow = {
      ...expiredLinkRow,
      id: 'link-closed',
      token: 'closed-tok',
      status: 'CLOSED',
      expiresAt: new Date(Date.now() + 10 * 86400 * 1000),
      closedAt: new Date(),
    };

    const prisma = {
      withElevated: jest.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          resultLink: {
            findUnique: jest.fn(async ({ where }: { where: { token: string } }) =>
              where.token === 'expired-tok' ? expiredLinkRow : where.token === 'closed-tok' ? closedLinkRow : null,
            ),
            update: expiredUpdate,
          },
        }),
      ),
      withTenant: jest.fn(async (_t: string, fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          resultLink: {
            findUnique: jest.fn(async () => ({ ...closedLinkRow, closedAt: null, status: 'ACTIVE' })),
            update: jest.fn(async () => ({ ...closedLinkRow })),
          },
        }),
      ),
    };
    const audit = { record: jest.fn(async () => undefined) };
    const service = new ResultLinksService(prisma as never, audit as never);

    // Expired after 27 days -> 410 Gone and persisted EXPIRED status in DB
    await expect(service.getPublicLinkInfo('expired-tok')).rejects.toThrow(GoneException);
    expect(expiredUpdate).toHaveBeenCalledWith({
      where: { id: 'link-exp' },
      data: { status: 'EXPIRED' },
    });
    await expect(service.lookupPublicResult('expired-tok', 'R-101')).rejects.toThrow(GoneException);

    // Manually closed -> 410 Gone
    const closedView = await service.closeLink('tenant-1', 'link-closed', { userId: 'admin-1' } as never, {} as never);
    expect(closedView.status).toBe('CLOSED');
    await expect(service.getPublicLinkInfo('closed-tok')).rejects.toThrow(GoneException);
  });

  it('validates the organisation-configured identifier + examination pair and exports individual Excel scorecard', async () => {
    const activeLink = {
      id: 'link-active',
      tenantId: 'tenant-1',
      examinationId: 'exam-1',
      token: 'valid-tok',
      identifierType: 'ROLL_NUMBER',
      identifierLabel: null,
      status: 'ACTIVE',
      activatedAt: new Date(),
      expiresAt: new Date(Date.now() + RESULT_LINK_EXPIRY_MS),
      closedAt: null,
      closedBy: null,
      createdBy: null,
      accessCount: 0,
      lastAccessedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      organisation: {
        id: 'tenant-1',
        name: 'Apex Academy',
        slug: 'apex',
        status: 'APPROVED',
        deletedAt: null,
        resultDisplayConfig: {
          showTotalMarks: true,
          showMarksObtained: true,
          showPercentage: true,
          showGrade: true,
          showRank: false,
          showSubjectWiseMarks: false,
          showPassFailStatus: true,
          showDetailedAnswers: false,
          showCorrectAnswers: false,
          showResultImmediately: true,
          resultIdentifierType: 'ROLL_NUMBER',
        },
      },
      examination: {
        id: 'exam-1',
        title: 'Chemistry Midterm',
        passingMarks: 35,
        totalMarks: 100,
        resultDisplayConfig: null,
      },
    };

    const candidateRow = {
      id: 'cand-1',
      tenantId: 'tenant-1',
      candidateCode: 'C-101',
      studentId: 'STU-999',
      rollNumber: 'ROLL-2026-11',
      registrationNumber: 'REG-55',
      username: 'ananya',
      customIdentifier: null,
      firstName: 'Ananya',
      lastName: 'Verma',
      email: 'ananya@example.com',
    };

    const tx = {
      candidate: {
        findMany: jest.fn(async ({ where }: { where: { rollNumber?: string } }) =>
          where.rollNumber?.toLowerCase() === 'roll-2026-11' ? [candidateRow] : [],
        ),
      },
      result: {
        findFirst: jest.fn(async () => ({
          id: 'res-1',
          attemptId: 'att-1',
          examinationId: 'exam-1',
          candidateId: 'cand-1',
          score: 88,
          maxScore: 100,
          percentage: 88,
          grade: 'A',
          rank: 1,
          passed: true,
          status: 'PUBLISHED',
          publishedAt: new Date('2026-12-06T10:00:00Z'),
          subjectBreakdown: null,
          attempt: { versionId: 'ver-1', answers: [] },
        })),
        count: jest.fn(async () => 0),
      },
      resultLink: { update: jest.fn(async () => ({})) },
    };

    const prisma = {
      withElevated: jest.fn(async (fn: (t: unknown) => Promise<unknown>) =>
        fn({ resultLink: { findUnique: jest.fn(async () => activeLink) } }),
      ),
      withTenant: jest.fn(async (_t: string, fn: (t: unknown) => Promise<unknown>) => fn(tx)),
    };
    const service = new ResultLinksService(prisma as never, { record: jest.fn() } as never);

    // Passing a Student ID instead of the configured Roll Number must NOT match
    await expect(service.lookupPublicResult('valid-tok', 'STU-999')).rejects.toThrow(NotFoundException);

    // Passing matching Roll Number retrieves only Ananya's authorised result fields
    const res = await service.lookupPublicResult('valid-tok', 'roll-2026-11');
    expect(res.candidate.name).toBe('Ananya Verma');
    expect(res.candidate.matchedIdentifierLabel).toBe('Roll Number');
    expect(res.result.score).toBe(88);
    expect(res.result.grade).toBe('A');
    expect(res.result.passed).toBe(true);
    expect(res.result.rank).toBeNull(); // hidden by ResultDisplayConfig
    expect(tx.resultLink.update).toHaveBeenCalledTimes(1);

    // Download single scorecard workbook & verify with ExcelJS
    const { buffer, fileName } = await service.buildSingleResultExcel('valid-tok', 'ROLL-2026-11');
    expect(fileName).toContain('.xlsx');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buffer as never);
    const sheet = wb.getWorksheet('Scorecard');
    expect(sheet).toBeTruthy();
    const values = sheet!.getSheetValues().flat().map(String);
    expect(values).toContain('Ananya Verma');
    expect(values).toContain('ROLL-2026-11');
    expect(values).toContain('PASSED');
  });

  it('edits result scores with recomputation and exports formatted multi-sheet Excel workbooks', async () => {
    const resultRow = {
      id: 'res-1',
      tenantId: 'tenant-1',
      attemptId: 'att-1',
      examinationId: 'exam-1',
      candidateId: 'cand-1',
      score: 72,
      maxScore: 100,
      percentage: 72,
      grade: 'B',
      rank: 3,
      passed: true,
      status: 'PUBLISHED',
      version: 1,
      publishedAt: new Date('2026-12-06T09:00:00Z'),
      approvedBy: 'admin-1',
      metadata: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      examination: { title: 'Mathematics 101', totalMarks: 100, passingMarks: 40, resultDisplayConfig: null },
      candidate: {
        firstName: 'Rohan',
        lastName: 'Kapoor',
        candidateCode: 'CAND-01',
        studentId: 'SID-01',
        rollNumber: 'R-01',
        registrationNumber: 'REG-01',
        username: 'rohan.k',
        customIdentifier: 'HT-900',
        email: 'rohan@example.com',
        departmentId: 'dept-1',
      },
      certificate: null,
    };

    const tx = {
      result: {
        findMany: jest.fn(async () => [resultRow]),
        findUnique: jest.fn(async () => resultRow),
        update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({
          ...resultRow,
          ...data,
        })),
      },
      department: { findMany: jest.fn(async () => [{ id: 'dept-1', name: 'Computer Science' }]) },
      organisation: { findUnique: jest.fn(async () => ({ name: 'Apex Org', slug: 'apex-org', resultDisplayConfig: null })) },
    };

    const prisma = { withTenant: jest.fn(async (_t: string, fn: (t: unknown) => Promise<unknown>) => fn(tx)) };
    const audit = { record: jest.fn(async () => undefined) };
    const resultsService = new ResultsService(prisma as never, audit as never, {} as never);

    const updated = await resultsService.updateResult(
      'tenant-1',
      'res-1',
      { score: 91, note: 'Re-evaluation adjustment' },
      { userId: 'eval-1' } as never,
      {} as never,
    );
    expect(updated.score).toBe(91);
    expect(updated.percentage).toBe(91);
    expect(updated.grade).toBe('A+');
    expect(updated.passed).toBe(true);

    const exported = await resultsService.exportExcel('tenant-1', {});
    expect(exported.fileName).toBe('apex-org-results.xlsx');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(exported.buffer as never);
    const sheet = wb.getWorksheet('Examination Results');
    const summary = wb.getWorksheet('Summary');
    expect(sheet).toBeTruthy();
    expect(summary).toBeTruthy();
    const headerRow = sheet!.getRow(1).values as unknown[];
    expect(headerRow).toContain('Roll Number');
    expect(headerRow).toContain('Student ID');
    expect(headerRow).toContain('Percentage (%)');
    expect(headerRow).toContain('Pass / Fail');
    const dataRow = sheet!.getRow(2).values as unknown[];
    expect(dataRow).toContain('Rohan Kapoor');
    expect(dataRow).toContain('R-01');
    expect(dataRow).toContain('Computer Science');
  });
});
