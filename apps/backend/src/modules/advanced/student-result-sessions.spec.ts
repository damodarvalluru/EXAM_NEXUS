import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import type { Principal } from '@examnexus/shared';
import { StudentResultSessionsService } from './student-result-sessions.service';

const orgAdminPrincipal: Principal = {
  userId: 'admin-1',
  email: 'orgadmin@example.com',
  tenantId: 'tenant-1',
  globalRoles: [],
  tenantRoles: ['ORG_ADMIN'],
  permissions: ['org.profile.manage'],
  sessionId: 'sess-1',
  authMethod: 'PASSWORD',
  stepUpVerifiedAt: null,
};

const staffPrincipal: Principal = {
  ...orgAdminPrincipal,
  userId: 'staff-1',
  tenantRoles: ['FACULTY'],
};

function makeConfig() {
  return {
    get: jest.fn((key: string) =>
      key === 'security.jwtAccessSecret' ? 'test-secret-key-for-sessions' : undefined,
    ),
  };
}

describe('StudentResultSessionsService', () => {
  it('rejects non-ORG_ADMIN callers when creating or listing sessions', async () => {
    const prisma = { withTenant: jest.fn() };
    const service = new StudentResultSessionsService(
      prisma as never,
      { hashSecret: jest.fn(), verifySecret: jest.fn() } as never,
      { record: jest.fn() } as never,
      { consume: jest.fn() } as never,
      makeConfig() as never,
    );

    await expect(service.list('tenant-1', staffPrincipal)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.create(
        'tenant-1',
        { title: 'Midterm Results', durationMinutes: 30, password: 'SessionPassword1!' },
        staffPrincipal,
        {} as never,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('rejects durations of 60 minutes or above or below 1', async () => {
    const prisma = { withTenant: jest.fn() };
    const service = new StudentResultSessionsService(
      prisma as never,
      { hashSecret: jest.fn(), verifySecret: jest.fn() } as never,
      { record: jest.fn() } as never,
      { consume: jest.fn() } as never,
      makeConfig() as never,
    );

    await expect(
      service.create(
        'tenant-1',
        { title: 'Too Long', durationMinutes: 60, password: 'SessionPassword1!' },
        orgAdminPrincipal,
        {} as never,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);

    await expect(
      service.create(
        'tenant-1',
        { title: 'Zero Min', durationMinutes: 0, password: 'SessionPassword1!' },
        orgAdminPrincipal,
        {} as never,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('enforces the maximum of 2 sessions per rolling 7-day period', async () => {
    const tx = {
      studentResultSession: {
        count: jest.fn().mockResolvedValue(2),
        create: jest.fn(),
      },
    };
    const prisma = {
      withTenant: jest.fn(async (_tid: string, work: (t: unknown) => Promise<unknown>) => work(tx)),
    };
    const service = new StudentResultSessionsService(
      prisma as never,
      { hashSecret: jest.fn().mockResolvedValue('hashed'), verifySecret: jest.fn() } as never,
      { record: jest.fn() } as never,
      { consume: jest.fn() } as never,
      makeConfig() as never,
    );

    await expect(
      service.create(
        'tenant-1',
        { title: 'Third Session', durationMinutes: 45, password: 'SessionPassword1!' },
        orgAdminPrincipal,
        {} as never,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(tx.studentResultSession.create).not.toHaveBeenCalled();
  });

  it('creates an active session with hashed password and audits creation', async () => {
    const createdRow = {
      id: 'srs-1',
      tenantId: 'tenant-1',
      createdByUserId: 'admin-1',
      title: 'Final Results Window',
      passwordHash: '$argon2id$hashed',
      durationMinutes: 45,
      startsAt: new Date(),
      expiresAt: new Date(Date.now() + 45 * 60_000),
      status: 'ACTIVE',
      revokedAt: null,
      revokedBy: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const tx = {
      studentResultSession: {
        count: jest.fn().mockResolvedValue(1),
        create: jest.fn().mockResolvedValue(createdRow),
      },
    };
    const audit = { record: jest.fn() };
    const crypto = { hashSecret: jest.fn().mockResolvedValue('$argon2id$hashed'), verifySecret: jest.fn() };
    const prisma = {
      withTenant: jest.fn(async (_tid: string, work: (t: unknown) => Promise<unknown>) => work(tx)),
    };
    const service = new StudentResultSessionsService(
      prisma as never,
      crypto as never,
      audit as never,
      { consume: jest.fn() } as never,
      makeConfig() as never,
    );

    const view = await service.create(
      'tenant-1',
      { title: 'Final Results Window', durationMinutes: 45, password: 'SessionPassword1!' },
      orgAdminPrincipal,
      {} as never,
    );
    expect(crypto.hashSecret).toHaveBeenCalledWith('SessionPassword1!');
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'result_session.created' }));
    expect(view.effectiveStatus).toBe('ACTIVE');
    expect((view as unknown as Record<string, unknown>).passwordHash).toBeUndefined();
    expect(view.accessPath).toBe('/result-session/srs-1');
  });

  it('rejects expired or wrong-password student verification and isolates portal queries to token candidateId', async () => {
    const activeSession = {
      id: 'srs-2',
      tenantId: 'tenant-1',
      createdByUserId: 'admin-1',
      title: 'Live Window',
      passwordHash: 'hash-session',
      durationMinutes: 30,
      startsAt: new Date(Date.now() - 60_000),
      expiresAt: new Date(Date.now() + 29 * 60_000),
      status: 'ACTIVE',
      organisation: { id: 'tenant-1', name: 'GMRIT', status: 'APPROVED' },
    };
    const candidate = {
      id: 'cand-1',
      tenantId: 'tenant-1',
      userId: 'user-1',
      candidateCode: 'C001',
      firstName: 'Ada',
      lastName: 'Lovelace',
      email: 'ada@example.com',
      rollNumber: 'R001',
      status: 'ACTIVE',
    };
    const user = {
      id: 'user-1',
      passwordHash: 'hash-student',
      status: 'ACTIVE',
      deletedAt: null,
      blacklistedAt: null,
      disabledUntil: null,
      restrictedUntil: null,
    };

    const findManyAttempts = jest.fn().mockResolvedValue([]);
    const findManyResults = jest.fn().mockResolvedValue([]);
    const findManyAudit = jest.fn().mockResolvedValue([]);

    const tx = {
      studentResultSession: {
        findUnique: jest.fn().mockResolvedValue(activeSession),
        findFirst: jest.fn().mockResolvedValue(activeSession),
      },
      candidate: {
        findFirst: jest.fn().mockResolvedValue(candidate),
      },
      user: {
        findUnique: jest.fn().mockResolvedValue(user),
      },
      examinationAttempt: { findMany: findManyAttempts },
      result: { findMany: findManyResults },
      auditLog: { findMany: findManyAudit },
    };
    const prisma = {
      withElevated: jest.fn(async (work: (t: unknown) => Promise<unknown>) => work(tx)),
    };
    const crypto = {
      hashSecret: jest.fn(),
      verifySecret: jest.fn(async (hash: string, secret: string) =>
        (hash === 'hash-session' && secret === 'CommonPass1!') ||
        (hash === 'hash-student' && secret === 'StudentPass1!'),
      ),
    };
    const service = new StudentResultSessionsService(
      prisma as never,
      crypto as never,
      { record: jest.fn() } as never,
      { consume: jest.fn() } as never,
      makeConfig() as never,
    );

    // Wrong session password rejected
    await expect(
      service.verifyStudentAccess(
        'srs-2',
        { identifier: 'ada@example.com', studentPassword: 'StudentPass1!', sessionPassword: 'wrong' },
        { ip: '127.0.0.1' } as never,
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    // Valid dual verification succeeds
    const verified = await service.verifyStudentAccess(
      'srs-2',
      { identifier: 'ada@example.com', studentPassword: 'StudentPass1!', sessionPassword: 'CommonPass1!' },
      { ip: '127.0.0.1' } as never,
    );
    expect(verified.accessToken).toContain('.');

    // Portal enforces candidateId and tenantId from signed token ONLY
    const portal = await service.getStudentPortal(`Bearer ${verified.accessToken}`);
    expect(portal.student.candidateId).toBe('cand-1');
    expect(findManyAttempts).toHaveBeenCalledWith(
      expect.objectContaining({ where: { tenantId: 'tenant-1', candidateId: 'cand-1' } }),
    );
    expect(findManyResults).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { tenantId: 'tenant-1', candidateId: 'cand-1', status: 'PUBLISHED' },
      }),
    );

    // Expired session rejected on verify
    tx.studentResultSession.findUnique.mockResolvedValueOnce({
      ...activeSession,
      expiresAt: new Date(Date.now() - 1000),
    });
    await expect(
      service.verifyStudentAccess(
        'srs-2',
        { identifier: 'ada@example.com', studentPassword: 'StudentPass1!', sessionPassword: 'CommonPass1!' },
        { ip: '127.0.0.1' } as never,
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    // Tampered token rejected
    await expect(service.getStudentPortal(`Bearer ${verified.accessToken}tampered`)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });
});
