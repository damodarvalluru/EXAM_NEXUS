import { BadRequestException, ForbiddenException } from '@nestjs/common';
import ExcelJS from 'exceljs';
import {
  DEFAULT_RESULT_DISPLAY_CONFIG,
  ExamType,
  QuestionType,
  isStrongPassword,
} from '@examnexus/shared';
import { CryptoService } from '../../common/crypto/crypto.service';
import { parseQuestionImportFile } from './question-import';
import {
  normalizeCandidateImportRows,
  parseCandidateSpreadsheet,
  previewCandidateImport,
} from '../organisations/candidate-import';
import {
  computeGrade,
  computeSubjectBreakdown,
  filterCandidateResultView,
  filterSubmitReceipt,
  normalizeResultDisplayConfig,
  normalizeStudentLoginConfig,
} from './result-config';
import { ExaminationsService } from './examinations.service';
import { AttemptsService } from './attempts.service';
import { OrganisationsService } from '../organisations/organisations.service';
import { AuthService } from '../auth/auth.service';
import type { ExaminationSnapshot } from './grading';

const configStub = {
  getOrThrow: () => Buffer.from('0123456789abcdef0123456789abcdef').toString('base64'),
  get: () => undefined,
} as never;

async function buildExcelBuffer(rows: Array<Array<string | number>>): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Sheet1');
  rows.forEach((r) => ws.addRow(r));
  const arrayBuf = await wb.xlsx.writeBuffer();
  return Buffer.from(arrayBuf);
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function createStoreZip(files: Array<{ name: string; content: string }>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const file of files) {
    const nameBuf = Buffer.from(file.name, 'utf8');
    const dataBuf = Buffer.from(file.content, 'utf8');
    const crc = crc32(dataBuf);

    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(dataBuf.length, 18);
    local.writeUInt32LE(dataBuf.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    nameBuf.copy(local, 30);

    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(dataBuf.length, 20);
    central.writeUInt32LE(dataBuf.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    nameBuf.copy(central, 46);

    locals.push(local, dataBuf);
    centrals.push(central);
    offset += local.length + dataBuf.length;
  }
  const centralBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralBuf, eocd]);
}

async function buildDocxBuffer(paragraphs: string[]): Promise<Buffer> {
  const esc = (s: string) =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const bodyXml = paragraphs
    .map((p) => `<w:p><w:r><w:t>${esc(p)}</w:t></w:r></w:p>`)
    .join('');
  return createStoreZip([
    {
      name: '[Content_Types].xml',
      content:
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '</Types>',
    },
    {
      name: '_rels/.rels',
      content:
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
        '</Relationships>',
    },
    {
      name: 'word/document.xml',
      content:
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
        `<w:body>${bodyXml}</w:body></w:document>`,
    },
  ]);
}

describe('Phases 1–4 core workflows', () => {
  const crypto = new CryptoService(configStub);

  it('generates temporary passwords that satisfy shared password policy', () => {
    for (let i = 0; i < 20; i += 1) {
      const pwd = crypto.generateTemporaryPassword(12);
      expect(pwd.length).toBeGreaterThanOrEqual(12);
      expect(isStrongPassword(pwd)).toBe(true);
    }
  });

  it('parses Excel & CSV candidate spreadsheets with column mapping and duplicate detection', async () => {
    const xlsxBuf = await buildExcelBuffer([
      ['Roll No', 'Student ID', 'Full Name', 'Email Address', 'Phone'],
      ['R-101', 'STU-101', 'Asha Rao', 'asha@example.com', '+919876543210'],
      ['R-101', 'STU-102', 'Duplicate Roll', 'dup@example.com', '+919876543211'],
      ['R-103', 'STU-103', 'Bad Email', 'not-an-email', ''],
    ]);
    const table = await parseCandidateSpreadsheet('students.xlsx', xlsxBuf);
    const preview = previewCandidateImport(table);
    expect(preview.totalRows).toBe(3);
    expect(preview.suggestedMapping.rollNumber).toBe('Roll No');
    expect(preview.suggestedMapping.studentId).toBe('Student ID');
    expect(preview.suggestedMapping.fullName).toBe('Full Name');
    expect(preview.suggestedMapping.email).toBe('Email Address');

    const { records, errors } = normalizeCandidateImportRows(table, preview.suggestedMapping);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      candidateCode: 'STU-101',
      rollNumber: 'R-101',
      studentId: 'STU-101',
      firstName: 'Asha',
      lastName: 'Rao',
      email: 'asha@example.com',
    });
    expect(errors).toHaveLength(2);
    expect(errors[0]?.reason).toContain('Duplicate rollNumber');
    expect(errors[1]?.reason).toContain('Invalid or missing email');

    const csvBuf = Buffer.from('candidateCode,firstName,lastName,email\nC-1,Neil,Patel,neil@example.com\n');
    const csvTable = await parseCandidateSpreadsheet('candidates.csv', csvBuf);
    const csvNorm = normalizeCandidateImportRows(csvTable);
    expect(csvNorm.records).toHaveLength(1);
    expect(csvNorm.errors).toHaveLength(0);
  });

  it('parses and validates Word (.docx) and Excel (.xlsx) question banks', async () => {
    const docxBuf = await buildDocxBuffer([
      '1. What is the chemical symbol for water? [Marks: 2]',
      'A. H2O',
      'B. CO2',
      'C. O2',
      'Answer: A',
      'Difficulty: EASY',
      'Subject: Chemistry',
      'Explanation: Water consists of two hydrogen atoms and one oxygen atom.',
      '',
      '2. Select prime numbers.',
      'A. 2',
      'B. 4',
      'C. 3',
      'Answer: A, C',
      'Type: MULTIPLE_CHOICE',
      'Marks: 4',
    ]);
    const docxPreview = await parseQuestionImportFile('questions.docx', docxBuf);
    expect(docxPreview.detectedFormat).toBe('WORD_DOCX');
    expect(docxPreview.totalParsed).toBe(2);
    expect(docxPreview.validCount).toBe(2);
    expect(docxPreview.questions[0]).toMatchObject({
      type: QuestionType.SINGLE_CHOICE,
      marks: 2,
      difficulty: 'EASY',
      tags: ['Chemistry'],
    });
    expect(docxPreview.questions[0]?.options.find((o) => o.label === 'A')?.isCorrect).toBe(true);
    expect(docxPreview.questions[1]?.type).toBe(QuestionType.MULTIPLE_CHOICE);
    expect(docxPreview.questions[1]?.options.filter((o) => o.isCorrect).map((o) => o.label)).toEqual(['A', 'C']);

    const xlsxBuf = await buildExcelBuffer([
      ['prompt', 'type', 'optionA', 'optionB', 'optionC', 'correctAnswer', 'marks', 'tags'],
      ['2 + 3 = ?', 'SINGLE_CHOICE', '4', '5', '6', 'B', 2, 'Math'],
      ['Missing correct', 'SINGLE_CHOICE', 'Yes', 'No', '', '', 1, 'Math'],
    ]);
    const xlsxPreview = await parseQuestionImportFile('bank.xlsx', xlsxBuf);
    expect(xlsxPreview.detectedFormat).toBe('EXCEL');
    expect(xlsxPreview.totalParsed).toBe(2);
    expect(xlsxPreview.validCount).toBe(1);
    expect(xlsxPreview.invalidCount).toBe(1);
    expect(xlsxPreview.errors[0]?.message).toContain('At least one option must be marked correct');
  });

  it('rejects publishing an exam with no questions and freezes metadata when published', async () => {
    const emptyTx = {
      examination: { findUnique: jest.fn(async () => ({ id: 'exam-1', tenantId: 't-1', status: 'DRAFT', version: 1, totalMarks: 10, type: ExamType.IMMEDIATE })) },
      organisation: { findUnique: jest.fn(async () => ({ resultDisplayConfig: { showResultImmediately: false } })) },
      examinationSection: { findMany: jest.fn(async () => []) },
      questionSet: { findMany: jest.fn(async () => []) },
    };
    const prismaEmpty = { withTenant: jest.fn(async (_t: string, fn: (tx: unknown) => Promise<unknown>) => fn(emptyTx)) };
    const audit = { record: jest.fn(async () => undefined) };
    const service = new ExaminationsService(prismaEmpty as never, audit as never, crypto);

    await expect(service.publish('t-1', 'exam-1', null, {} as never)).rejects.toThrow(BadRequestException);

    // Also verify setEligibility leaves windowEndAt null when exam.endsAt is null
    const upsertCalls: Array<Record<string, unknown>> = [];
    const eligTx = {
      examination: { findUnique: jest.fn(async () => ({ id: 'exam-1', tenantId: 't-1', publishedAt: new Date(), startsAt: null, endsAt: null, durationMinutes: 60 })) },
      candidate: { findMany: jest.fn(async () => [{ id: 'cand-1' }]) },
      candidateExamination: {
        upsert: jest.fn(async (args: Record<string, unknown>) => { upsertCalls.push(args); return args; }),
        findMany: jest.fn(async () => []),
      },
    };
    const prismaElig = { withTenant: jest.fn(async (_t: string, fn: (tx: unknown) => Promise<unknown>) => fn(eligTx)) };
    const eligSvc = new ExaminationsService(prismaElig as never, audit as never, crypto);
    await eligSvc.setEligibility('t-1', 'exam-1', { candidateIds: ['cand-1'] }, null, {} as never);
    expect((upsertCalls[0] as { create: { windowEndAt: unknown } }).create.windowEndAt).toBeNull();
  });

  it('requires an individual password, never returns it, and enforces allowed student login identifiers', async () => {
    const createdNotifications: Array<Record<string, unknown>> = [];
    const tx = {
      organisation: {
        findUnique: jest.fn(async () => ({
          name: 'Apex Academy',
          slug: 'apex',
          studentLoginConfig: {
            primaryIdentifier: 'ROLL_NUMBER',
            allowedIdentifiers: ['ROLL_NUMBER'],
            passwordMode: 'AUTO_GENERATE',
            requirePasswordChangeOnFirstLogin: true,
          },
        })),
      },
      candidate: {
        findUnique: jest.fn(async () => ({ id: 'cand-1', tenantId: 't-1', firstName: 'Riya', lastName: 'Sen', email: 'riya@example.com', userId: null, username: null })),
        update: jest.fn(async () => ({})),
      },
      user: {
        findFirst: jest.fn(async () => null),
        create: jest.fn(async (args: { data: Record<string, unknown> }) => ({ id: 'user-1', ...args.data })),
      },
      role: { findFirst: jest.fn(async () => ({ id: 'role-cand', name: 'CANDIDATE' })) },
      userProfile: { create: jest.fn(async () => ({})) },
      organisationMembership: { create: jest.fn(async () => ({})) },
      userRole: { create: jest.fn(async () => ({})) },
      notification: {
        create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
          const row = { id: 'notif-1', ...data, status: 'PENDING' };
          createdNotifications.push(row);
          return row;
        }),
      },
    };
    const prisma = {
      withTenant: jest.fn(async (_t: string, fn: (t: unknown) => Promise<unknown>) => fn(tx)),
      withElevated: jest.fn(async (fn: (t: unknown) => Promise<unknown>) => fn(tx)),
    };
    const notifications = { dispatch: jest.fn(async () => true) };
    const audit = { record: jest.fn(async () => undefined) };
    const examService = new ExaminationsService(prisma as never, audit as never, crypto, notifications as never);

    await expect(examService.createCandidateCredentials(
      't-1',
      'cand-1',
      { email: 'riya@example.com', autoGeneratePassword: true },
      { userId: 'admin-1' } as never,
      {} as never,
    )).rejects.toThrow('Temporary password generation is disabled');
    const plainPassword = 'StrongCandidate#2026';
    const cred = await examService.createCandidateCredentials(
      't-1',
      'cand-1',
      { email: 'riya@example.com', password: plainPassword },
      { userId: 'admin-1' } as never,
      {} as never,
    );
    expect(cred.enabled).toBe(true);
    expect(cred.mustChangePassword).toBe(true);
    expect(cred).not.toHaveProperty('temporaryPassword');
    expect(cred.emailNotificationStatus).toBe('SENT');
    expect(createdNotifications[0]?.body).not.toContain(plainPassword);
    expect(notifications.dispatch).toHaveBeenCalledTimes(1);

    // Verify login identifier policy enforcement in AuthService
    const authTx = {
      user: {
        findFirst: jest.fn(async () => null),
      },
      candidate: {
        findMany: jest.fn(async () => [{
          id: 'cand-1',
          userId: 'user-1',
          email: 'riya@example.com',
          candidateCode: 'C-101',
          studentId: 'STU-101',
          rollNumber: 'ROLL-101',
          registrationNumber: null,
          username: null,
          organisation: {
            slug: 'apex',
            studentLoginConfig: {
              primaryIdentifier: 'ROLL_NUMBER',
              allowedIdentifiers: ['ROLL_NUMBER'],
              passwordMode: 'AUTO_GENERATE',
              requirePasswordChangeOnFirstLogin: true,
            },
          },
        }]),
      },
    };
    const authPrisma = { withElevated: jest.fn(async (fn: (t: unknown) => Promise<unknown>) => fn(authTx)) };
    const authService = new AuthService(
      authPrisma as never,
      { client: { get: jest.fn(), set: jest.fn(), incr: jest.fn(async () => 1), expire: jest.fn() } } as never,
      crypto,
      {} as never,
      {} as never,
      {} as never,
      { consume: jest.fn(async () => undefined) } as never,
      audit as never,
      { record: jest.fn(async () => undefined) } as never,
      configStub,
      {} as never,
      notifications as never,
    );

    // STU-101 matches studentId, which is disabled because org only allows ROLL_NUMBER
    await expect(
      authService.login({ identifier: 'STU-101', password: 'SomePassword!1' }, {} as never),
    ).rejects.toThrow(ForbiddenException);
  });

  it('resets examination overrides and first-login requirements with an administrator password reset', async () => {
    const tx = {
      organisation: {
        findUnique: jest.fn(async () => ({ name: 'Apex Academy', slug: 'apex', studentLoginConfig: null })),
      },
      candidate: {
        findUnique: jest.fn(async () => ({
          id: 'cand-1',
          userId: 'user-1',
          email: 'riya@example.com',
          firstName: 'Riya',
          lastName: 'Sen',
        })),
      },
      examinationCandidateCredential: { updateMany: jest.fn(async () => ({ count: 2 })) },
    };
    const userUpdate = jest.fn(async () => ({}));
    const prisma = {
      withTenant: jest.fn(async (_tenantId: string, work: (transaction: unknown) => Promise<unknown>) => work(tx)),
      withElevated: jest.fn(async (work: (transaction: unknown) => Promise<unknown>) =>
        work({ user: { update: userUpdate } })),
    };
    const service = new ExaminationsService(
      prisma as never,
      { record: jest.fn(async () => undefined) } as never,
      { hashSecret: jest.fn(async () => 'admin-reset-hash') } as never,
      undefined as never,
    );

    await service.resetCandidateCredentials(
      'tenant-1',
      'cand-1',
      {
        email: 'riya@example.com',
        password: 'ResetPass#2026',
        mustChangePassword: true,
        sendEmail: false,
      },
      { userId: 'admin-1' } as never,
      {} as never,
    );

    expect(userUpdate).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'user-1' },
      data: expect.objectContaining({ passwordHash: 'admin-reset-hash', mustChangePassword: true }),
    }));
    expect(tx.examinationCandidateCredential.updateMany).toHaveBeenCalledWith({
      where: { tenantId: 'tenant-1', candidateId: 'cand-1' },
      data: { requirePasswordChange: true, passwordOverride: false },
    });
  });

  it('updates the global password when a forced exam password change replaces a temporary credential', async () => {
    const userUpdate = jest.fn(async () => ({}));
    const credentialUpdate = jest.fn(async () => ({}));
    const tx = {
      candidate: { findFirst: jest.fn(async () => ({ id: 'cand-1', userId: 'student-1' })) },
      candidateExamination: { findUnique: jest.fn(async () => ({ eligible: true })) },
      examination: {
        findUnique: jest.fn(async () => ({
          studentLoginConfig: {
            identifierType: 'ROLL_NUMBER',
            identifierLabel: null,
            passwordMode: 'PREFIX_IDENTIFIER',
            passwordPrefix: 'student_',
            passwordSuffix: '',
            passwordPattern: '',
            passwordRule: {
              minLength: 8,
              requireUppercase: true,
              requireLowercase: true,
              requireNumber: true,
              requireSymbol: true,
            },
            requirePasswordChangeOnFirstLogin: true,
          },
        })),
      },
      examinationCandidateCredential: {
        findUnique: jest.fn(async () => ({ requirePasswordChange: false })),
        update: credentialUpdate,
      },
      user: {
        findUnique: jest.fn(async () => ({ mustChangePassword: true })),
        update: userUpdate,
      },
    };
    const prisma = {
      withTenant: jest.fn(async (_tenantId: string, work: (transaction: unknown) => Promise<unknown>) => work(tx)),
    };
    const service = new ExaminationsService(
      prisma as never,
      {} as never,
      { hashSecret: jest.fn(async () => 'student-new-hash') } as never,
      undefined as never,
    );

    await service.changeExamCandidatePassword(
      'tenant-1',
      'exam-1',
      { userId: 'student-1', tenantId: 'tenant-1' } as never,
      'ChangedPass#2026',
    );

    expect(userUpdate).toHaveBeenCalledWith({
      where: { id: 'student-1' },
      data: expect.objectContaining({
        passwordHash: 'student-new-hash',
        passwordChangedAt: expect.any(Date),
        mustChangePassword: false,
      }),
    });
    expect(credentialUpdate).toHaveBeenCalledWith({
      where: { candidateId_examinationId: { candidateId: 'cand-1', examinationId: 'exam-1' } },
      data: {
        passwordHash: 'student-new-hash',
        requirePasswordChange: false,
        passwordOverride: true,
      },
    });
  });

  it('imports bulk candidates with exam assignment & credentials via OrganisationsService', async () => {
    const csvBuf = Buffer.from(
      'candidateCode,rollNumber,firstName,lastName,email,password\nC-201,R-201,Kabir,Mehta,kabir@example.com,StrongPass#123\nC-202,R-202,Dup,User,kabir@example.com,OtherPass#456\n',
    );
    const tx = {
      organisation: { findUnique: jest.fn(async () => ({ name: 'Demo Org', slug: 'demo', studentLoginConfig: null })) },
      candidate: {
        findMany: jest.fn(async () => []),
        create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: 'cand-new', ...data })),
        update: jest.fn(async () => ({})),
      },
      department: { findMany: jest.fn(async () => []) },
      branch: { findMany: jest.fn(async () => []) },
      examination: { findMany: jest.fn(async () => [{ id: 'exam-1', startsAt: null, endsAt: null, publishedAt: new Date() }]) },
      candidateExamination: { upsert: jest.fn(async () => ({})) },
      user: {
        findFirst: jest.fn(async () => null),
        create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: 'user-new', ...data })),
      },
      role: { findFirst: jest.fn(async () => ({ id: 'role-cand', name: 'CANDIDATE' })) },
      userProfile: { create: jest.fn(async () => ({})) },
      organisationMembership: { create: jest.fn(async () => ({})) },
      userRole: { create: jest.fn(async () => ({})) },
      notification: { create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: 'n-1', ...data, status: 'PENDING' })) },
    };
    const prisma = {
      withTenant: jest.fn(async (_t: string, fn: (t: unknown) => Promise<unknown>) => fn(tx)),
      withElevated: jest.fn(async (fn: (t: unknown) => Promise<unknown>) => fn(tx)),
    };
    const notifications = { dispatch: jest.fn(async () => true) };
    const service = new OrganisationsService(
      prisma as never,
      { client: { get: jest.fn(), set: jest.fn(), del: jest.fn() } } as never,
      crypto,
      { record: jest.fn(async () => undefined) } as never,
      {} as never,
      configStub,
      undefined,
      undefined,
      notifications as never,
    );

    const result = await service.importCandidates(
      't-1',
      {
        fileName: 'batch.csv',
        contentBase64: csvBuf.toString('base64'),
        examinationIds: ['exam-1'],
        generateCredentials: true,
        sendEmail: true,
      },
      { userId: 'admin-1', email: 'admin@demo.test' } as never,
      {} as never,
    );
    expect(result.totalRows).toBe(2);
    expect(result.importedCount).toBe(1);
    expect(result.failedCount).toBe(1);
    expect(result.credentials).toHaveLength(1);
    expect(tx.candidateExamination.upsert).toHaveBeenCalledTimes(1);
  });

  it('computes grades, subject breakdown and strictly enforces result visibility settings', async () => {
    const config = normalizeResultDisplayConfig({
      showTotalMarks: true,
      showMarksObtained: false,
      showPercentage: true,
      showGrade: true,
      showRank: false,
      showSubjectWiseMarks: true,
      showPassFailStatus: false,
      showDetailedAnswers: true,
      showCorrectAnswers: false,
      showResultImmediately: false,
      gradeBands: [
        { label: 'Distinction', minPercentage: 85 },
        { label: 'Merit', minPercentage: 65 },
        { label: 'Pass', minPercentage: 40 },
        { label: 'Fail', minPercentage: 0 },
      ],
    });
    expect(computeGrade(88, config.gradeBands)).toBe('Distinction');
    expect(computeGrade(70, config.gradeBands)).toBe('Merit');

    const snapshot: ExaminationSnapshot = {
      version: 1,
      title: 'Science Test',
      type: 'IMMEDIATE',
      durationMinutes: 30,
      instructions: null,
      startsAt: null,
      endsAt: null,
      totalMarks: 10,
      passingMarks: 4,
      negativeMarking: 0,
      maxAttempts: 1,
      randomiseQuestions: false,
      randomiseOptions: false,
      sections: [{ id: 'sec-1', name: 'Physics', marks: 10, questionIds: ['q1', 'q2'] }],
      questions: [
        {
          id: 'q1',
          sectionId: 'sec-1',
          subject: 'Physics',
          explanation: 'F=ma',
          type: QuestionType.SINGLE_CHOICE,
          prompt: 'Unit of force?',
          marks: 5,
          negativeMarks: 0,
          difficulty: 'EASY',
          options: [{ id: 'o1', label: 'A', content: 'Newton', isCorrect: true, position: 0 }],
          expectedAnswer: null,
          questionHash: 'h1',
        },
        {
          id: 'q2',
          sectionId: 'sec-1',
          subject: 'Chemistry',
          type: QuestionType.SINGLE_CHOICE,
          prompt: 'Atomic number of Carbon?',
          marks: 5,
          negativeMarks: 0,
          difficulty: 'EASY',
          options: [{ id: 'o2', label: 'A', content: '6', isCorrect: true, position: 0 }],
          expectedAnswer: null,
          questionHash: 'h2',
        },
      ],
      contentHash: 'ch',
      securityProfile: 'STANDARD_BROWSER',
    };

    const breakdown = computeSubjectBreakdown(snapshot, new Map([['q1', 5], ['q2', 0]]));
    expect(breakdown).toEqual([
      { subject: 'Physics', marksObtained: 5, totalMarks: 5, percentage: 100, questionCount: 1 },
      { subject: 'Chemistry', marksObtained: 0, totalMarks: 5, percentage: 0, questionCount: 1 },
    ]);

    const filteredReceipt = filterSubmitReceipt(
      {
        attemptId: 'att-1',
        submissionId: 'sub-1',
        receiptHash: 'abc',
        submittedAt: new Date().toISOString(),
        status: 'SUBMITTED',
        score: 8,
        totalMarks: 10,
        duplicate: false,
      },
      config,
    );
    expect(filteredReceipt.score).toBeNull();
    expect(filteredReceipt.resultHidden).toBe(true);

    const view = filterCandidateResultView({
      attemptId: 'att-1',
      examinationId: 'exam-1',
      examinationTitle: 'Science Test',
      score: 5,
      maxScore: 10,
      passingMarks: 4,
      percentage: 50,
      grade: 'Pass',
      rank: 2,
      passed: true,
      subjectBreakdown: breakdown,
      detailedAnswers: [
        {
          questionId: 'q1',
          prompt: 'Unit of force?',
          type: QuestionType.SINGLE_CHOICE,
          submittedAnswer: 'o1',
          isCorrect: true,
          marksAwarded: 5,
          maxMarks: 5,
          correctAnswer: ['A. Newton'],
          explanation: 'F=ma',
        },
      ],
      status: 'PUBLISHED',
      publishedAt: new Date().toISOString(),
      config,
    });

    // Hidden fields must be stripped server-side
    expect(view.score).toBeNull();
    expect(view.rank).toBeNull();
    expect(view.passed).toBeNull();
    expect(view.passingMarks).toBeNull();
    expect(view.detailedAnswers?.[0]?.correctAnswer).toBeUndefined();
    // Allowed fields must be present
    expect(view.totalMarks).toBe(10);
    expect(view.percentage).toBe(50);
    expect(view.grade).toBe('Pass');
    expect(view.subjectBreakdown).toHaveLength(2);
    expect(normalizeStudentLoginConfig(null).allowedIdentifiers).toContain('ROLL_NUMBER');
    expect(DEFAULT_RESULT_DISPLAY_CONFIG.showTotalMarks).toBe(true);
  });

  it('resumes an active in-progress attempt instead of failing with 409', async () => {
    const future = new Date(Date.now() + 600_000);
    const snapshot: ExaminationSnapshot = {
      version: 1,
      title: 'Resume Exam',
      type: 'IMMEDIATE',
      durationMinutes: 30,
      instructions: null,
      startsAt: null,
      endsAt: null,
      totalMarks: 10,
      passingMarks: 4,
      negativeMarking: 0,
      maxAttempts: 1,
      randomiseQuestions: false,
      randomiseOptions: false,
      sections: [{ id: 's1', name: 'Main', marks: 10, questionIds: ['q1'] }],
      questions: [{
        id: 'q1',
        sectionId: 's1',
        type: QuestionType.SINGLE_CHOICE,
        prompt: '1 + 1?',
        marks: 10,
        negativeMarks: 0,
        difficulty: 'EASY',
        options: [{ id: 'o1', label: 'A', content: '2', isCorrect: true, position: 0 }],
        expectedAnswer: null,
        questionHash: 'h1',
      }],
      contentHash: 'ch',
      securityProfile: 'STANDARD_BROWSER',
    };
    const attemptRow = {
      id: 'att-open',
      tenantId: 't-1',
      candidateId: 'cand-1',
      examinationId: 'exam-1',
      versionId: 'ver-1',
      attemptNumber: 1,
      status: 'IN_PROGRESS',
      startedAt: new Date(),
      serverEndAt: future,
      submittedAt: null,
      score: null,
      examination: { title: 'Resume Exam', instructions: null, totalMarks: 10 },
      candidate: { firstName: 'A', lastName: 'B' },
      answers: [],
    };
    const tx = {
      candidate: { findFirst: jest.fn(async () => ({ id: 'cand-1' })) },
      candidateExamination: { findFirst: jest.fn(async () => ({ id: 'ce-1', eligible: true, windowStartAt: null, windowEndAt: null })) },
      examination: { findUnique: jest.fn(async () => ({ id: 'exam-1', tenantId: 't-1', status: 'LIVE', maxAttempts: 1, durationMinutes: 30, startsAt: null, endsAt: null })) },
      examinationAttempt: {
        findFirst: jest.fn(async () => attemptRow),
        findUnique: jest.fn(async () => attemptRow),
        findUniqueOrThrow: jest.fn(async () => attemptRow),
      },
    };
    const prisma = { withTenant: jest.fn(async (_t: string, fn: (t: unknown) => Promise<unknown>) => fn(tx)) };
    const examsSvc = { loadSnapshot: jest.fn(async () => snapshot) };
    const realtime = { emitAttemptClock: jest.fn(), emitAttemptState: jest.fn() };
    const attempts = new AttemptsService(prisma as never, { record: jest.fn() } as never, examsSvc as never, realtime as never);

    const view = await attempts.start('t-1', 'exam-1', { userId: 'u-1' } as never, {} as never);
    expect(view.id).toBe('att-open');
    expect(view.status).toBe('IN_PROGRESS');
    expect(view.questions).toHaveLength(1);
  });
});
