import {
  ConflictException,
  ForbiddenException,
  GoneException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { ExaminationAccessLinksService } from './examination-access-links.service';
import {
  examinationLoginConfigHash,
  legacyExaminationStudentLoginConfig,
} from './student-login-config';

const REQUEST = { ip: '127.0.0.1' } as never;

const futureDate = (days: number) => new Date(Date.now() + days * 24 * 60 * 60 * 1000);

function makeLink(overrides: Record<string, unknown> = {}) {
  return {
    id: 'link-1',
    tenantId: 'tenant-1',
    examinationId: 'exam-1',
    token: 'token-1',
    identifierType: 'ROLL_NUMBER',
    identifierLabel: null,
    status: 'ACTIVE',
    activatedAt: new Date('2026-12-01T00:00:00.000Z'),
    expiresAt: futureDate(30),
    closedAt: null,
    closedBy: null,
    accessCount: 0,
    lastAccessedAt: null,
    createdBy: null,
    createdAt: new Date('2026-12-01T00:00:00.000Z'),
    updatedAt: new Date('2026-12-01T00:00:00.000Z'),
    organisation: {
      id: 'tenant-1',
      name: 'Apex Academy',
      slug: 'apex',
      status: 'APPROVED',
      deletedAt: null,
      studentLoginConfig: {
        primaryIdentifier: 'ROLL_NUMBER',
        allowedIdentifiers: ['ROLL_NUMBER'],
        passwordMode: 'AUTO_GENERATE',
        requirePasswordChangeOnFirstLogin: true,
      },
    },
    examination: {
      id: 'exam-1',
      title: 'Midterm Physics',
      instructions: 'No calculators',
      durationMinutes: 60,
      startsAt: new Date('2026-12-10T09:00:00.000Z'),
      endsAt: new Date('2026-12-10T10:00:00.000Z'),
      totalMarks: 100,
      maxAttempts: 2,
      passingMarks: 40,
      publishedAt: new Date('2026-12-05T00:00:00.000Z'),
      status: 'PUBLISHED',
      resultDisplayConfig: null,
      studentLoginConfig: null,
    },
    ...overrides,
  };
}

const adminUser = {
  id: 'admin-1',
  email: 'admin@apex.edu',
  status: 'ACTIVE',
  passwordHash: 'admin-hash',
  lockedUntil: null,
  memberships: [{ tenantId: 'tenant-1', status: 'ACTIVE' }],
  profile: {},
};

const adminRoles = [
  {
    role: {
      name: 'Organisation Administrator',
      permissions: [{ permission: { key: 'org.candidates.manage' } }],
    },
  },
];

function makeTx(
  config: {
    link?: ReturnType<typeof makeLink>;
    candidates?: Array<Record<string, unknown>>;
    assignment?: Record<string, unknown> | null;
    studentUser?: Record<string, unknown> | null;
    credential?: Record<string, unknown> | null;
    adminUser?: Record<string, unknown> | null;
    adminRoles?: Array<Record<string, unknown>>;
    candidateConflict?: boolean;
  } = {},
) {
  const link = config.link ?? makeLink();
  const createdCandidate = {
    id: 'cand-new',
    tenantId: link.tenantId,
    candidateCode: 'C-100',
    studentId: null,
    rollNumber: 'ROLL-1',
    registrationNumber: null,
    username: null,
    customIdentifier: null,
    firstName: 'Jane',
    lastName: 'Doe',
    email: 'jane@example.com',
    phone: null,
    userId: null,
  };
  return {
    examinationAccessLink: {
      findUnique: jest.fn(async () => link),
      update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({ ...link, ...data })),
      updateMany: jest.fn(async () => ({ count: 1 })),
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({ ...link, ...data })),
    },
    organisation: {
      findUnique: jest.fn(async () => ({ studentLoginConfig: link.organisation.studentLoginConfig })),
    },
    examination: {
      findUnique: jest.fn(async () => ({
        title: link.examination.title,
        endsAt: link.examination.endsAt,
        studentLoginConfig: link.examination.studentLoginConfig,
      })),
    },
    candidate: {
      findMany: jest.fn(async () => config.candidates ?? []),
      findFirst: jest.fn(async () => (config.candidateConflict ? { id: 'cand-existing' } : null)),
      create: jest.fn(async () => createdCandidate),
    },
    candidateExamination: {
      findUnique: jest.fn(async () => config.assignment ?? null),
      upsert: jest.fn(async () => ({})),
    },
    examinationCandidateCredential: {
      findUnique: jest.fn(async () => config.credential ?? null),
      upsert: jest.fn(async ({ create }: { create: Record<string, unknown> }) => create),
      update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => data),
    },
    studentPortalRequest: {
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({
        id: 'student-request-1',
        ...data,
      })),
      findMany: jest.fn(async () => []),
      findUnique: jest.fn(async () => null),
      update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({
        id: 'student-request-1',
        ...data,
        handledAt: new Date(),
      })),
    },
    user: {
      findFirst: jest.fn(async ({ where }: { where?: Record<string, unknown> }) => {
        if (where && 'email' in where) return config.adminUser ?? null;
        if (where && 'id' in where) return config.studentUser ?? null;
        return null;
      }),
    },
    userRole: {
      findMany: jest.fn(async () => config.adminRoles ?? []),
    },
  };
}

function makeService(tx: ReturnType<typeof makeTx>) {
  const prisma = {
    withTenant: jest.fn(async (_tenant: string, fn: (t: unknown) => Promise<unknown>) => fn(tx)),
    withElevated: jest.fn(async (fn: (t: unknown) => Promise<unknown>) => fn(tx)),
  };
  const mocks = {
    audit: { record: jest.fn(async () => undefined) },
    crypto: {
      verifySecret: jest.fn(async () => true),
      hashSecret: jest.fn(async () => 'derived-exam-hash'),
    },
    rateLimit: { consume: jest.fn(async () => undefined) },
    auth: { userView: jest.fn(async () => ({ id: 'user-student' })) },
    sessions: {
      create: jest.fn(async () => ({ session: { id: 'session-1' }, token: 'refresh-token' })),
    },
    tokens: { signAccess: jest.fn(() => 'access-token') },
    organisations: {
      provisionCandidatePortalCredentials: jest.fn(async () => undefined),
      importCandidates: jest.fn(async () => ({ imported: 1 })),
    },
  };
  const service = new ExaminationAccessLinksService(
    prisma as never,
    mocks.audit as never,
    mocks.crypto as never,
    mocks.rateLimit as never,
    mocks.auth as never,
    mocks.sessions as never,
    mocks.tokens as never,
    mocks.organisations as never,
  );
  return { service, prisma, ...mocks };
}

function errorCode(error: unknown): string | undefined {
  const response = (error as { getResponse?: () => unknown }).getResponse?.();
  return response && typeof response === 'object' ? (response as { code?: string }).code : undefined;
}

describe('ExaminationAccessLinksService public portal', () => {
  it('returns only access metadata without exposing examination details or credentials', async () => {
    const tx = makeTx();
    const { service } = makeService(tx);

    const info = await service.getPublicLinkInfo('token-1');

    expect(info).toMatchObject({
      organisationId: 'tenant-1',
      organisationName: 'Apex Academy',
      identifierType: 'ROLL_NUMBER',
      identifierLabel: 'Roll Number',
      passwordRequired: true,
    });
    expect(info).not.toHaveProperty('password');
    expect(info).not.toHaveProperty('examinationTitle');
    expect(info).not.toHaveProperty('instructions');
    expect(info).not.toHaveProperty('durationMinutes');
    expect(info).not.toHaveProperty('startsAt');
    expect(info).not.toHaveProperty('endsAt');
  });

  it('rejects a link that the organisation has closed', async () => {
    const tx = makeTx({ link: makeLink({ status: 'CLOSED', closedAt: new Date() }) });
    const { service } = makeService(tx);

    const error = await service.getPublicLinkInfo('token-1').catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(GoneException);
    expect(errorCode(error)).toBe('EXAMINATION_LINK_CLOSED');
  });

  it('marks an expired link as EXPIRED and rejects access', async () => {
    const tx = makeTx({ link: makeLink({ expiresAt: new Date(Date.now() - 1000) }) });
    const { service } = makeService(tx);

    await expect(service.getPublicLinkInfo('token-1')).rejects.toBeInstanceOf(GoneException);
    expect(tx.examinationAccessLink.update).toHaveBeenCalledWith({
      where: { id: 'link-1' },
      data: { status: 'EXPIRED' },
    });
  });

  it('rejects access when the selected organisation does not own the link', async () => {
    const tx = makeTx();
    const { service } = makeService(tx);

    await expect(
      service.verifyPublicAccess(
        'token-1',
        { organisationId: 'tenant-other', identifier: 'ROLL-1', password: 'Secret123!' },
        REQUEST,
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('asks for enrolment when the student identifier is unknown', async () => {
    const tx = makeTx({ candidates: [] });
    const { service } = makeService(tx);

    const outcome = await service.verifyPublicAccess(
      'token-1',
      { organisationId: 'tenant-1', identifier: 'ROLL-404', password: 'Secret123!' },
      REQUEST,
    );

    expect(outcome.result).toEqual({
      status: 'ENROLMENT_REQUIRED',
      reason: 'STUDENT_NOT_FOUND',
      candidate: null,
    });
  });

  it('stores student enrolment requests against the organisation selected by the link', async () => {
    const tx = makeTx();
    const { service, audit } = makeService(tx);

    const result = await service.createStudentEnrolmentRequest(
      'token-1',
      {
        organisationId: 'tenant-1',
        identifier: 'ROLL-1',
        candidate: {
          firstName: 'Jane',
          lastName: 'Doe',
          email: 'jane@example.com',
          candidateCode: 'C-1',
        },
      },
      REQUEST,
    );

    expect(result).toEqual({ id: 'student-request-1', status: 'OPEN' });
    expect(tx.studentPortalRequest.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        tenantId: 'tenant-1',
        examinationId: 'exam-1',
        examinationTitle: 'Midterm Physics',
        requestType: 'ENROLMENT',
        severity: 'MODERATE',
        candidateName: 'Jane Doe',
        rollNumber: 'ROLL-1',
      }),
      select: { id: true },
    });
    const stored = tx.studentPortalRequest.create.mock.calls[0]![0].data;
    expect(stored.studentDetails).not.toHaveProperty('password');
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: 'tenant-1', action: 'student_portal.enrolment_requested' }),
    );
  });

  it('does not route a student notification to an organisation different from the link owner', async () => {
    const tx = makeTx();
    const { service } = makeService(tx);

    await expect(
      service.createStudentIssueNotification(
        'token-1',
        {
          organisationId: 'tenant-other',
          name: 'Jane Doe',
          rollNumber: 'ROLL-1',
          query: 'I cannot access the examination',
        },
        REQUEST,
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(tx.studentPortalRequest.create).not.toHaveBeenCalled();
  });

  it('asks for enrolment when a candidate has no portal account or exam assignment', async () => {
    const tx = makeTx({
      candidates: [
        {
          id: 'cand-1',
          userId: null,
          candidateCode: 'C-1',
          firstName: 'Jane',
          lastName: 'Doe',
          studentId: null,
          rollNumber: 'ROLL-1',
          registrationNumber: null,
          username: null,
          email: 'jane@example.com',
        },
      ],
    });
    const { service } = makeService(tx);

    const outcome = await service.verifyPublicAccess(
      'token-1',
      { organisationId: 'tenant-1', identifier: 'ROLL-1', password: 'Secret123!' },
      REQUEST,
    );

    expect(outcome.result).toMatchObject({
      status: 'ENROLMENT_REQUIRED',
      reason: 'NOT_ENROLLED',
    });
    expect(outcome.result).not.toHaveProperty('candidate');
  });

  it('issues a candidate session when the student is enrolled and the password is valid', async () => {
    const tx = makeTx({
      candidates: [
        {
          id: 'cand-1',
          userId: 'user-student',
          candidateCode: 'C-1',
          firstName: 'Jane',
          lastName: 'Doe',
          studentId: null,
          rollNumber: 'ROLL-1',
          registrationNumber: null,
          username: null,
          email: 'jane@example.com',
        },
      ],
      assignment: { eligible: true },
      studentUser: {
        id: 'user-student',
        status: 'ACTIVE',
        passwordHash: 'student-hash',
        memberships: [{ tenantId: 'tenant-1', status: 'ACTIVE' }],
        mfaMethods: [],
      },
    });

    const { service, sessions, tokens, auth } = makeService(tx);

    const outcome = await service.verifyPublicAccess(
      'token-1',
      { organisationId: 'tenant-1', identifier: 'ROLL-1', password: 'Secret123!' },
      REQUEST,
    );

    expect(outcome.result).toMatchObject({
      status: 'READY',
      exam: { examinationId: 'exam-1', instructions: 'No calculators' },
      candidate: { candidateCode: 'C-1' },
      session: { accessToken: 'access-token', expiresIn: expect.any(Number) },
    });
    expect(sessions.create).toHaveBeenCalledWith('user-student', 'tenant-1', 'PASSWORD', REQUEST, {
      transaction: false,
    });
    expect(tokens.signAccess).toHaveBeenCalled();
    expect(auth.userView).toHaveBeenCalledWith('user-student');
    expect(outcome.refreshToken).toBe('refresh-token');
    expect(tx.examinationAccessLink.update).toHaveBeenCalledWith({
      where: { id: 'link-1' },
      data: { accessCount: { increment: 1 }, lastAccessedAt: expect.any(Date) },
    });
  });

  it('uses the individually assigned candidate password before a derived exam default', async () => {
    const defaultLink = makeLink();
    const tx = makeTx({
      link: makeLink({
        examination: {
          ...defaultLink.examination,
          studentLoginConfig: {
            identifierType: 'ROLL_NUMBER',
            identifierLabel: null,
            passwordMode: 'PREFIX_IDENTIFIER',
            passwordPrefix: 'exam_',
            passwordSuffix: '',
            passwordPattern: '',
            passwordRule: {
              minLength: 8,
              requireUppercase: true,
              requireLowercase: true,
              requireNumber: true,
              requireSymbol: true,
            },
            requirePasswordChangeOnFirstLogin: false,
          },
        },
      }),
      candidates: [{
        id: 'cand-1',
        userId: 'user-student',
        candidateCode: 'C-1',
        firstName: 'Jane',
        lastName: 'Doe',
        studentId: null,
        rollNumber: 'ROLL-1',
        registrationNumber: null,
        username: null,
        customIdentifier: null,
        email: 'jane@example.com',
      }],
      assignment: { eligible: true },
      studentUser: {
        id: 'user-student',
        status: 'ACTIVE',
        passwordHash: 'candidate-password-hash',
        mustChangePassword: false,
        memberships: [{ tenantId: 'tenant-1', status: 'ACTIVE' }],
        mfaMethods: [],
      },
    });
    const { service, crypto } = makeService(tx);

    await service.verifyPublicAccess(
      'token-1',
      { organisationId: 'tenant-1', identifier: 'ROLL-1', password: 'AdminSetPass#123' },
      REQUEST,
    );

    expect(crypto.verifySecret).toHaveBeenCalledWith(
      'candidate-password-hash',
      'AdminSetPass#123',
    );
  });

  it('keeps the exam password-change requirement until the portal password actually changed', async () => {
    const config = legacyExaminationStudentLoginConfig('ROLL_NUMBER', null);
    const tx = makeTx({
      candidates: [{
        id: 'cand-1',
        userId: 'user-student',
        candidateCode: 'C-1',
        firstName: 'Jane',
        lastName: 'Doe',
        studentId: null,
        rollNumber: 'ROLL-1',
        registrationNumber: null,
        username: null,
        customIdentifier: null,
        email: 'jane@example.com',
      }],
      assignment: { eligible: true },
      credential: {
        passwordHash: 'student-hash',
        configHash: examinationLoginConfigHash(config),
        requirePasswordChange: true,
        passwordOverride: false,
        updatedAt: new Date('2026-12-01T00:00:00.000Z'),
      },
      studentUser: {
        id: 'user-student',
        status: 'ACTIVE',
        passwordHash: 'student-hash',
        passwordChangedAt: new Date('2026-11-30T00:00:00.000Z'),
        mustChangePassword: false,
        memberships: [{ tenantId: 'tenant-1', status: 'ACTIVE' }],
        mfaMethods: [],
      },
    });
    const { service } = makeService(tx);

    const outcome = await service.verifyPublicAccess(
      'token-1',
      { organisationId: 'tenant-1', identifier: 'ROLL-1', password: 'StudentPass123!' },
      REQUEST,
    );

    expect(outcome.result).toMatchObject({
      status: 'READY',
      exam: { passwordChangeRequired: true },
    });
    expect(tx.examinationCandidateCredential.update).not.toHaveBeenCalled();
  });

  it('rejects a student whose portal password is wrong', async () => {
    const tx = makeTx({
      candidates: [
        {
          id: 'cand-1',
          userId: 'user-student',
          candidateCode: 'C-1',
          firstName: 'Jane',
          lastName: 'Doe',
          studentId: null,
          rollNumber: 'ROLL-1',
          registrationNumber: null,
          username: null,
          email: 'jane@example.com',
        },
      ],
      assignment: { eligible: true },
      studentUser: {
        id: 'user-student',
        status: 'ACTIVE',
        passwordHash: 'student-hash',
        memberships: [{ tenantId: 'tenant-1', status: 'ACTIVE' }],
        mfaMethods: [],
      },
    });
    const { service, crypto } = makeService(tx);
    crypto.verifySecret.mockResolvedValue(false);

    await expect(
      service.verifyPublicAccess(
        'token-1',
        { organisationId: 'tenant-1', identifier: 'ROLL-1', password: 'WrongPass123!' },
        REQUEST,
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('instantly enrols a new student after authenticating an organisation administrator', async () => {
    const tx = makeTx({ adminUser, adminRoles });
    const { service, organisations } = makeService(tx);

    const result = await service.instantEnrolment(
      'token-1',
      {
        organisationId: 'tenant-1',
        identifier: 'ROLL-1',
        password: 'StrongPass123!',
        adminEmail: 'admin@apex.edu',
        adminPassword: 'AdminPass123!',
        candidate: {
          firstName: 'Jane',
          lastName: 'Doe',
          candidateCode: 'C-100',
          email: 'jane@example.com',
        },
      },
      REQUEST,
    );

    expect(result).toEqual({
      status: 'ENROLLED',
      candidateId: 'cand-new',
      candidateCode: 'C-100',
      portalCredentialCreated: true,
    });
    expect(tx.candidate.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        tenantId: 'tenant-1',
        candidateCode: 'C-100',
        email: 'jane@example.com',
        rollNumber: 'ROLL-1',
      }),
    });
    expect(tx.candidateExamination.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { candidateId_examinationId: { candidateId: 'cand-new', examinationId: 'exam-1' } },
        create: expect.objectContaining({ eligible: true }),
      }),
    );
    expect(organisations.provisionCandidatePortalCredentials).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: 'tenant-1',
        candidateId: 'cand-new',
        manualPassword: 'StrongPass123!',
        sendEmail: false,
      }),
    );
  });

  it('reuses an existing enrolled candidate instead of creating a duplicate', async () => {
    const tx = makeTx({
      adminUser,
      adminRoles,
      candidates: [
        {
          id: 'cand-1',
          userId: 'user-student',
          candidateCode: 'C-1',
          firstName: 'Jane',
          lastName: 'Doe',
          studentId: null,
          rollNumber: 'ROLL-1',
          registrationNumber: null,
          username: null,
          email: 'jane@example.com',
        },
      ],
      studentUser: {
        id: 'user-student',
        status: 'ACTIVE',
        passwordHash: 'student-hash',
      },
    });
    const { service, organisations } = makeService(tx);

    const result = await service.instantEnrolment(
      'token-1',
      {
        organisationId: 'tenant-1',
        identifier: 'ROLL-1',
        password: 'StudentPass123!',
        adminEmail: 'admin@apex.edu',
        adminPassword: 'AdminPass123!',
        candidate: { firstName: 'Jane', lastName: 'Doe', candidateCode: 'C-1', email: 'jane@example.com' },
      },
      REQUEST,
    );

    expect(result).toEqual({
      status: 'ENROLLED',
      candidateId: 'cand-1',
      candidateCode: 'C-1',
      portalCredentialCreated: false,
    });
    expect(tx.candidate.create).not.toHaveBeenCalled();
    expect(tx.candidateExamination.upsert).toHaveBeenCalled();
    expect(organisations.provisionCandidatePortalCredentials).not.toHaveBeenCalled();
  });

  it('blocks instant enrolment when the administrator lacks candidate permission', async () => {
    const tx = makeTx({
      adminUser,
      adminRoles: [
        { role: { name: 'Read Only', permissions: [{ permission: { key: 'org.reports.read' } }] } },
      ],
    });
    const { service } = makeService(tx);

    await expect(
      service.instantEnrolment(
        'token-1',
        {
          organisationId: 'tenant-1',
          identifier: 'ROLL-1',
          password: 'StrongPass123!',
          adminEmail: 'admin@apex.edu',
          adminPassword: 'AdminPass123!',
          candidate: {
            firstName: 'Jane',
            lastName: 'Doe',
            candidateCode: 'C-100',
            email: 'jane@example.com',
          },
        },
        REQUEST,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('refuses to create a second candidate with the same code or email', async () => {
    const tx = makeTx({ adminUser, adminRoles, candidateConflict: true });
    const { service } = makeService(tx);

    await expect(
      service.instantEnrolment(
        'token-1',
        {
          organisationId: 'tenant-1',
          identifier: 'ROLL-1',
          password: 'StrongPass123!',
          adminEmail: 'admin@apex.edu',
          adminPassword: 'AdminPass123!',
          candidate: {
            firstName: 'Jane',
            lastName: 'Doe',
            candidateCode: 'C-100',
            email: 'jane@example.com',
          },
        },
        REQUEST,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});
