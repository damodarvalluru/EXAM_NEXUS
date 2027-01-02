import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import type { Principal } from '@examnexus/shared';
import { AttendanceService } from './attendance.service';

const studentPrincipal: Principal = {
  userId: 'user-1',
  email: 'student@example.com',
  tenantId: 'tenant-1',
  globalRoles: [],
  tenantRoles: ['CANDIDATE'],
  permissions: [],
  sessionId: 'sess-1',
  authMethod: 'PASSWORD',
  stepUpVerifiedAt: null,
};

const adminPrincipal: Principal = {
  ...studentPrincipal,
  userId: 'admin-1',
  tenantRoles: ['ORG_ADMIN'],
  permissions: ['org.examinations.manage'],
};

describe('AttendanceService', () => {
  it('rejects uploading attendance for an unpublished DRAFT examination', async () => {
    const csv = Buffer.from('Student Name,Roll Number,Exam Status\nAda Lovelace,R-1,Pending\n').toString('base64');
    const tx = {
      examination: { findFirst: jest.fn().mockResolvedValue({ id: 'ex-1', tenantId: 'tenant-1', status: 'DRAFT' }) },
    };
    const prisma = {
      withTenant: jest.fn(async (_tid: string, work: (t: unknown) => Promise<unknown>) => work(tx)),
    };
    const service = new AttendanceService(prisma as never, { record: jest.fn() } as never);

    await expect(
      service.uploadSheet('tenant-1', 'ex-1', { fileName: 'att.csv', contentBase64: csv }, adminPrincipal, {} as never),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects duplicate roll numbers and invalid status values during upload', async () => {
    const csv = Buffer.from(
      'Student Name,Roll Number,Exam Status\nAda Lovelace,R-1,Pending\nGrace Hopper,R-1,Pending\nAlan Turing,R-2,InvalidStatus\n',
    ).toString('base64');
    const tx = {
      examination: { findFirst: jest.fn().mockResolvedValue({ id: 'ex-1', tenantId: 'tenant-1', title: 'CS101', status: 'LIVE' }) },
      candidate: { findMany: jest.fn().mockResolvedValue([{ id: 'c-1', rollNumber: 'R-1', studentId: null, candidateCode: 'C-1', registrationNumber: null, email: 'ada@example.com' }]) },
      examAttendanceSheet: {
        upsert: jest.fn().mockResolvedValue({ id: 'sheet-1', fileName: 'att.csv', updatedAt: new Date() }),
        findUnique: jest.fn().mockResolvedValue({ id: 'sheet-1', fileName: 'att.csv', updatedAt: new Date(), records: [] }),
        update: jest.fn(),
      },
      examAttendanceRecord: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({ id: 'r-1' }),
        count: jest.fn().mockResolvedValue(1),
      },
      candidateExamination: { findMany: jest.fn().mockResolvedValue([{ candidateId: 'c-1' }]) },
    };
    const prisma = {
      withTenant: jest.fn(async (_tid: string, work: (t: unknown) => Promise<unknown>) => work(tx)),
    };
    const service = new AttendanceService(prisma as never, { record: jest.fn() } as never);

    const res = await service.uploadSheet('tenant-1', 'ex-1', { fileName: 'att.csv', contentBase64: csv }, adminPrincipal, {} as never);
    expect(res.importedCount).toBe(1);
    expect(res.matchedCount).toBe(1);
    expect(res.rejectedCount).toBe(2);
  });

  it('enforces server-side half-duration rule before allowing student attendance marking', async () => {
    const started10MinAgo = new Date(Date.now() - 10 * 60_000);
    const tx = {
      candidate: { findFirst: jest.fn().mockResolvedValue({ id: 'c-1', userId: 'user-1', firstName: 'Ada', lastName: 'Lovelace', rollNumber: 'R-1', candidateCode: 'C-1', email: 'ada@example.com' }) },
      examinationAttempt: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'att-1',
          tenantId: 'tenant-1',
          candidateId: 'c-1',
          examinationId: 'ex-1',
          status: 'IN_PROGRESS',
          startedAt: started10MinAgo,
          examination: { id: 'ex-1', title: 'CS101', durationMinutes: 60 },
        }),
      },
      candidateExamination: { findFirst: jest.fn().mockResolvedValue({ id: 'en-1', eligible: true }) },
      examAttendanceSheet: { findUnique: jest.fn().mockResolvedValue({ id: 'sheet-1' }) },
      examAttendanceRecord: { findFirst: jest.fn().mockResolvedValue(null) },
    };
    const prisma = {
      withTenant: jest.fn(async (_tid: string, work: (t: unknown) => Promise<unknown>) => work(tx)),
    };
    const service = new AttendanceService(prisma as never, { record: jest.fn() } as never);

    await expect(
      service.markCandidateAttendance('tenant-1', 'att-1', 'EXAM_FINISHED', studentPrincipal, {} as never),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('allows single attendance marking after half-duration and blocks duplicate edits', async () => {
    const started40MinAgo = new Date(Date.now() - 40 * 60_000);
    const create = jest.fn().mockResolvedValue({ id: 'r-1' });
    const recordState: { current: null | { id: string; status: string; markedByCandidateAt: Date } } = { current: null };
    const tx = {
      candidate: { findFirst: jest.fn().mockResolvedValue({ id: 'c-1', userId: 'user-1', firstName: 'Ada', lastName: 'Lovelace', rollNumber: 'R-1', candidateCode: 'C-1', email: 'ada@example.com' }) },
      examinationAttempt: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'att-1',
          tenantId: 'tenant-1',
          candidateId: 'c-1',
          examinationId: 'ex-1',
          status: 'IN_PROGRESS',
          startedAt: started40MinAgo,
          examination: { id: 'ex-1', title: 'CS101', durationMinutes: 60 },
        }),
      },
      candidateExamination: { findFirst: jest.fn().mockResolvedValue({ id: 'en-1', eligible: true }) },
      examAttendanceSheet: { findUnique: jest.fn().mockResolvedValue({ id: 'sheet-1' }) },
      examAttendanceRecord: {
        findFirst: jest.fn(async () => recordState.current),
        create: jest.fn(async (args: { data: { status: string; markedByCandidateAt: Date } }) => {
          create(args);
          recordState.current = { id: 'r-1', status: args.data.status, markedByCandidateAt: args.data.markedByCandidateAt };
          return recordState.current;
        }),
        update: jest.fn(),
      },
    };
    const audit = { record: jest.fn() };
    const prisma = {
      withTenant: jest.fn(async (_tid: string, work: (t: unknown) => Promise<unknown>) => work(tx)),
    };
    const service = new AttendanceService(prisma as never, audit as never);

    const view = await service.markCandidateAttendance('tenant-1', 'att-1', 'EXAM_FINISHED', studentPrincipal, {} as never);
    expect(view.alreadyMarked).toBe(true);
    expect(view.markedStatus).toBe('EXAM_FINISHED');
    expect(create).toHaveBeenCalledTimes(1);
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'attendance.student_marked' }));

    // Second attempt to change status must be blocked
    await expect(
      service.markCandidateAttendance('tenant-1', 'att-1', 'ABSENT', studentPrincipal, {} as never),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('rejects invalid attendance status outside the four allowed options', async () => {
    const prisma = { withTenant: jest.fn() };
    const service = new AttendanceService(prisma as never, { record: jest.fn() } as never);
    await expect(
      service.markCandidateAttendance('tenant-1', 'att-1', 'PRESENT', studentPrincipal, {} as never),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
