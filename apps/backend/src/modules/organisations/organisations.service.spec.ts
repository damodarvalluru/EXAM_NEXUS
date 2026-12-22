import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { LocalStorageAdapter } from '../../common/storage/local-storage.adapter';
import { OrganisationsService } from './organisations.service';

const TENANT = 'tenant-1';

function buildService(root: string, overrides: Record<string, unknown> = {}) {
  let profileLogoFile: { id: string; objectKey: string; purpose: string } | null = null;
  const fileObject = {
    findFirst: jest.fn(async (args: { where?: { purpose?: string } }) =>
      args.where?.purpose === 'profile:logo'
        ? profileLogoFile
        : ({ mimeType: 'application/pdf' })),
    create: jest.fn(async ({ data }: { data: { objectKey: string; purpose: string } }) => {
      if (data.purpose === 'profile:logo') {
        profileLogoFile = { id: 'profile-logo-1', ...data };
      }
      return data;
    }),
    delete: jest.fn(async () => { profileLogoFile = null; return {}; }),
    deleteMany: jest.fn(async () => { profileLogoFile = null; return { count: 1 }; }),
  };
  const organisationRow = {
    id: TENANT,
    name: 'Test Organisation',
    legalName: null,
    slug: 'test-org',
    registrationNumber: null,
    officialEmail: 'admin@example.invalid',
    contactPhone: null,
    website: null,
    logoKey: null as string | null,
    primaryColour: null,
    address: null,
    totalStudents: null,
    status: 'APPROVED',
    verificationSubmittedAt: null,
    approvedAt: null,
    suspendedAt: null,
    suspendedUntil: null,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
  };
  const organisation = {
    findUniqueOrThrow: jest.fn(async () => ({ ...organisationRow })),
    findUnique: jest.fn(async () => ({ logoKey: organisationRow.logoKey })),
    update: jest.fn(async ({ data }: { data: { logoKey?: string | null } }) => {
      Object.assign(organisationRow, data);
      return { ...organisationRow };
    }),
  };
  const user = {
    findMany: jest.fn(async () => [{ email: 'member@example.invalid', username: 'member' }]),
    updateMany: jest.fn(async () => ({ count: 1 })),
    update: jest.fn(async () => ({ email: 'member@example.invalid', username: 'member' })),
  };
  const tx = {
    fileObject,
    organisation,
    user,
    organisationDeletionJob: { findFirst: jest.fn(async () => null) },
    organisationMembership: { findFirst: jest.fn(async () => ({ id: 'membership-1' })) },
    organisationVerification: {
      findFirst: jest.fn(async () => ({ id: 'verification-1', documentKeys: [] })),
      update: jest.fn(async () => ({})),
    },
  };
  const prisma = {
    withElevated: jest.fn(async (work: (transaction: unknown) => Promise<unknown>) => work(tx)),
    withTenant: jest.fn(async (_tenantId: string, work: (transaction: unknown) => Promise<unknown>) => work(tx)),
  };
  const redis = { client: { get: jest.fn(async () => null), del: jest.fn(async () => 1) } };
  const crypto = {
    sha256: jest.fn(() => 'hashed-token'),
    hashSecret: jest.fn(async () => 'hash'),
  };
  const config = { getOrThrow: jest.fn(() => root), get: jest.fn() };
  const rateLimit = { clearUserFailures: jest.fn(async () => undefined) };
  const audit = { record: jest.fn(async () => undefined) };
  const storage = new LocalStorageAdapter(root);
  const put = jest.spyOn(storage, 'put');
  const get = jest.spyOn(storage, 'get');
  const service = new OrganisationsService(
    prisma as never,
    redis as never,
    crypto as never,
    audit as never,
    {} as never,
    config as never,
    rateLimit as never,
    storage,
  );
  Object.assign(service, overrides);
  return {
    service,
    prisma,
    redis,
    crypto,
    config,
    rateLimit,
    fileObject,
    organisation,
    user,
    tx,
    storage,
    put,
    get,
  };
}

const request = {} as never;
const principal = { userId: 'admin-1' } as never;

function buildDeletionService(root: string) {
  const organisation = {
    id: TENANT,
    slug: 'test-org',
    status: 'REJECTED',
    logoKey: null,
  };
  const deletionJob: Record<string, unknown> = {
    id: 'deletion-job-1',
    tenantId: TENANT,
    organisationSlug: organisation.slug,
    requestedBy: 'admin-1',
    backupReference: 'backup-ref-123',
    status: 'PENDING',
    storageTargets: [],
    attemptCount: 0,
    updatedAt: new Date(),
  };
  const sharedUser = {
    id: 'shared-user-1',
    tenantId: TENANT,
    globalRole: null,
    status: 'ACTIVE',
    organisationSuspensionPreviousStatus: null,
    email: 'shared@example.invalid',
    username: 'shared',
    profile: { avatarKey: null },
  };
  const tx = {
    organisation: {
      update: jest.fn(async () => organisation),
      findUnique: jest.fn(async () => organisation),
      delete: jest.fn(async () => ({})),
    },
    organisationDeletionJob: {
      findFirst: jest.fn(async () => null),
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        Object.assign(deletionJob, data);
        return deletionJob;
      }),
      findUnique: jest.fn(async () => deletionJob),
      updateMany: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        Object.assign(deletionJob, data);
        deletionJob.attemptCount = 1;
        return { count: 1 };
      }),
      update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        Object.assign(deletionJob, data);
        return deletionJob;
      }),
    },
    fileObject: {
      findMany: jest.fn(async () => [{ objectKey: 'org-file-1' }]),
    },
    organisationVerification: {
      findMany: jest.fn(async () => []),
    },
    candidate: {
      findMany: jest.fn(async () => []),
    },
    certificate: {
      findMany: jest.fn(async () => []),
    },
    user: {
      findMany: jest.fn(async () => [sharedUser]),
      update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        Object.assign(sharedUser, data);
        return sharedUser;
      }),
      deleteMany: jest.fn(async () => ({ count: 0 })),
    },
    organisationMembership: {
      findMany: jest.fn(async () => [{ userId: sharedUser.id, tenantId: 'tenant-2' }]),
    },
    userProfile: {
      findMany: jest.fn(async () => []),
      updateMany: jest.fn(async () => ({ count: 1 })),
    },
    userIdentity: {
      findMany: jest.fn(async () => []),
      updateMany: jest.fn(async () => ({ count: 0 })),
    },
    userRole: {
      findMany: jest.fn(async () => []),
      deleteMany: jest.fn(async () => ({ count: 0 })),
    },
    mfaMethod: { updateMany: jest.fn(async () => ({ count: 0 })) },
    recoveryCode: { updateMany: jest.fn(async () => ({ count: 0 })) },
    authenticationEvent: { deleteMany: jest.fn(async () => ({ count: 0 })) },
    apiRequestLog: { deleteMany: jest.fn(async () => ({ count: 0 })) },
    apiKey: { deleteMany: jest.fn(async () => ({ count: 0 })) },
    webhookEvent: { deleteMany: jest.fn(async () => ({ count: 0 })) },
    notificationTemplate: { deleteMany: jest.fn(async () => ({ count: 0 })) },
    notification: { deleteMany: jest.fn(async () => ({ count: 0 })) },
    securityIncident: { deleteMany: jest.fn(async () => ({ count: 0 })) },
    securityAlert: { deleteMany: jest.fn(async () => ({ count: 0 })) },
    supportTicket: { deleteMany: jest.fn(async () => ({ count: 0 })) },
    auditLog: {
      deleteMany: jest.fn(async () => ({ count: 0 })),
      updateMany: jest.fn(async () => ({ count: 0 })),
    },
    userSession: { deleteMany: jest.fn(async () => ({ count: 0 })) },
    rolePermission: { deleteMany: jest.fn(async () => ({ count: 0 })) },
    question: { deleteMany: jest.fn(async () => ({ count: 0 })) },
  };
  const prisma = {
    withElevated: jest.fn(async (work: (transaction: unknown) => Promise<unknown>) => work(tx)),
  };
  const audit = { record: jest.fn(async () => undefined) };
  const storage = {
    name: 'local',
    bucket: 'local',
    put: jest.fn(async () => undefined),
    get: jest.fn(async () => Buffer.from('')),
    delete: jest.fn(async () => undefined),
    check: jest.fn(async () => ({ status: 'up', adapter: 'local' })),
  };
  const service = new OrganisationsService(
    prisma as never,
    {} as never,
    {} as never,
    audit as never,
    {} as never,
    { getOrThrow: jest.fn(() => root), get: jest.fn() } as never,
    undefined,
    storage as never,
  );
  return { service, tx, organisation, deletionJob, sharedUser, audit, storage };
}

describe('OrganisationsService.readDocument legacy keys', () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'examnexus-docs-'));
    await mkdir(join(root, TENANT), { recursive: true });
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  async function putFile(name: string) {
    await writeFile(join(root, TENANT, name), Buffer.from('legacy-document'));
  }

  it('downloads a historical <type>/<uuid> key from its flattened filename', async () => {
    const uuid = randomUUID();
    await putFile(`REGISTRATION_${uuid}`);
    const { service } = buildService(root);

    const result = await service.readDocument(TENANT, TENANT, `REGISTRATION/${uuid}`);

    expect(result.bytes.toString()).toBe('legacy-document');
    expect(result.mimeType).toBe('application/pdf');
    expect(result.fileName).toBe(uuid);
  });

  it('downloads a legacy verification/<uuid> key', async () => {
    const uuid = randomUUID();
    await putFile(`verification_${uuid}`);
    const { service } = buildService(root);

    await expect(service.readDocument(TENANT, TENANT, `verification/${uuid}`))
      .resolves.toMatchObject({ fileName: uuid, mimeType: 'application/pdf' });
  });

  it('keeps current single-segment keys working', async () => {
    const uuid = randomUUID();
    await putFile(`ID_PROOF_${uuid}`);
    const { service } = buildService(root);

    await expect(service.readDocument(TENANT, TENANT, `ID_PROOF_${uuid}`))
      .resolves.toMatchObject({ fileName: uuid });
  });

  it.each([
    ['unknown prefix', 'unknown/document'],
    ['parent traversal', 'REGISTRATION/../../secret'],
    ['embedded traversal', 'REGISTRATION/a/../secret'],
    ['absolute path', '/etc/passwd'],
    ['drive path', 'C:secret'],
    ['UNC path', '\\\\server\\share'],
    ['backslash', 'REGISTRATION\\secret'],
    ['null byte', 'REGISTRATION/\0secret'],
    ['nested key', 'REGISTRATION/one/two'],
  ])('rejects %s', async (_label, key) => {
    const { service, fileObject } = buildService(root);

    await expect(service.readDocument(TENANT, TENANT, key)).rejects.toBeInstanceOf(BadRequestException);
    expect(fileObject.findFirst).not.toHaveBeenCalled();
  });

  it('rejects a resolved path that escapes the storage root', async () => {
    const { service } = buildService(root);

    await expect(service.readDocument(null, '..', 'REGISTRATION_secret'))
      .rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects cross-tenant access before touching storage', async () => {
    const { service, fileObject } = buildService(root);

    await expect(service.readDocument('tenant-2', TENANT, `REGISTRATION/${randomUUID()}`))
      .rejects.toBeInstanceOf(ForbiddenException);
    expect(fileObject.findFirst).not.toHaveBeenCalled();
  });

  it('rejects an empty key', async () => {
    const { service, fileObject } = buildService(root);

    await expect(service.readDocument(TENANT, TENANT, '')).rejects.toBeInstanceOf(BadRequestException);
    expect(fileObject.findFirst).not.toHaveBeenCalled();
  });

  it('still returns not found for an unregistered legacy key', async () => {
    const { service, fileObject } = buildService(root);
    fileObject.findFirst.mockResolvedValueOnce(null as never);

    await expect(service.readDocument(TENANT, TENANT, `REGISTRATION/${randomUUID()}`))
      .rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('OrganisationsService storage adapter', () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'examnexus-docs-'));
  });

  describe('OrganisationsService profile image lifecycle', () => {
    let root: string;

    beforeEach(async () => {
      root = await mkdtemp(join(tmpdir(), 'examnexus-profile-image-'));
    });

    describe('OrganisationsService candidate registration credentials', () => {
      it('reuses the portal account linked by selected examinations when registering a candidate', async () => {
        const candidateRow = {
          id: 'candidate-1',
          userId: 'student-user-1',
          tenantId: TENANT,
          candidateCode: 'C-100',
          studentId: null,
          rollNumber: 'R-100',
          registrationNumber: null,
          username: 'student100',
          customIdentifier: null,
          firstName: 'Student',
          lastName: 'One',
          email: 'student@example.invalid',
          phone: null,
          status: 'ACTIVE',
          verifiedAt: null,
          createdAt: new Date('2026-01-01T00:00:00.000Z'),
        };
        const candidateDelegate = {
          create: jest.fn(async () => ({ ...candidateRow, userId: null })),
          findUniqueOrThrow: jest.fn(async () => candidateRow),
        };
        const tenantTx = {
          candidate: candidateDelegate,
          organisation: {
            findUnique: jest.fn(async () => ({
              name: 'Test Organisation',
              slug: 'test-org',
              studentLoginConfig: null,
            })),
          },
        };
        let transactionCount = 0;
        const prisma = {
          withTenant: jest.fn(async (_tenantId: string, work: (transaction: unknown) => Promise<unknown>) => {
            transactionCount += 1;
            return work(tenantTx);
          }),
        };
        const service = new OrganisationsService(
          prisma as never,
          {} as never,
          {} as never,
          { record: jest.fn(async () => undefined) } as never,
          {} as never,
          {} as never,
        );
        const provision = jest.fn(async () => ({}));
        const listCandidates = jest.fn(async () => ({
          items: [{
            id: candidateRow.id,
            candidateCode: candidateRow.candidateCode,
            studentId: null,
            rollNumber: candidateRow.rollNumber,
            registrationNumber: null,
            username: candidateRow.username,
            firstName: candidateRow.firstName,
            lastName: candidateRow.lastName,
            email: candidateRow.email,
            phone: null,
            status: 'ACTIVE',
            portalEnabled: true,
            portalEmail: candidateRow.email,
            mustChangePassword: true,
            assignedExamIds: ['exam-1'],
            verifiedAt: null,
            createdAt: candidateRow.createdAt.toISOString(),
          }],
          total: 1,
        }));
        Object.assign(service, {
          linkCandidateToExamsTx: jest.fn(async () => 1),
          provisionCandidatePortalAccount: provision,
          listCandidates,
        });

        await service.createCandidate(TENANT, {
          candidateCode: 'C-100',
          firstName: 'Student',
          lastName: 'One',
          email: 'student@example.invalid',
          username: 'student100',
          examinationIds: ['exam-1'],
          generateCredentials: true,
          password: 'StrongPass#123',
        } as never, principal, request);

        expect(candidateDelegate.findUniqueOrThrow).toHaveBeenCalledWith({ where: { id: 'candidate-1' } });
        expect(provision).toHaveBeenCalledWith(expect.objectContaining({
          candidateId: 'candidate-1',
          existingUserId: 'student-user-1',
          manualPassword: 'StrongPass#123',
          transaction: tenantTx,
          deferNotificationDispatch: true,
        }));
        expect(transactionCount).toBe(2);
      });

      it('updates the portal account created during exam assignment instead of creating a duplicate', async () => {
        const userUpdate = jest.fn(async () => ({ id: 'student-user-1' }));
        const userCreate = jest.fn();
        const candidateUpdate = jest.fn(async () => ({}));
        const tx = {
          user: {
            findFirst: jest.fn(async () => ({ id: 'student-user-1' })),
            update: userUpdate,
            create: userCreate,
          },
          role: { findFirst: jest.fn(async () => ({ id: 'candidate-role' })) },
          candidate: { update: candidateUpdate },
        };
        const prisma = {
          withTenant: jest.fn(async (_tenantId: string, work: (transaction: unknown) => Promise<unknown>) =>
            work(tx)),
          withElevated: jest.fn(async () => {
            throw new Error('Existing candidate account must not trigger duplicate-account lookup');
          }),
        };
        const crypto = { hashSecret: jest.fn(async () => 'candidate-password-hash') };
        const service = new OrganisationsService(
          prisma as never,
          {} as never,
          crypto as never,
          {} as never,
          {} as never,
          {} as never,
        );
        const provision = (service as unknown as {
          provisionCandidatePortalAccount: (params: Record<string, unknown>) => Promise<unknown>;
        }).provisionCandidatePortalAccount;

        await provision.call(service, {
          tenantId: TENANT,
          candidateId: 'candidate-1',
          email: 'student@example.invalid',
          username: 'student1',
          firstName: 'Student',
          lastName: 'One',
          organisationName: 'Test Organisation',
          organisationSlug: 'test-org',
          allowedIdentifiers: ['EMAIL', 'ROLL_NUMBER'],
          manualPassword: 'StrongPass#123',
          existingUserId: 'student-user-1',
          requirePasswordChange: true,
          sendEmail: false,
          request,
          transaction: tx as never,
          deferNotificationDispatch: true,
        });

        expect(userUpdate).toHaveBeenCalledWith({
          where: { id: 'student-user-1' },
          data: expect.objectContaining({
            username: 'student1',
            passwordHash: 'candidate-password-hash',
            mustChangePassword: true,
          }),
        });
        expect(userCreate).not.toHaveBeenCalled();
        expect(candidateUpdate).toHaveBeenCalledWith({
          where: { id: 'candidate-1' },
          data: { userId: 'student-user-1' },
        });
        expect(prisma.withElevated).not.toHaveBeenCalled();
        expect(prisma.withTenant).not.toHaveBeenCalled();
      });
    });

    afterEach(async () => {
      await rm(root, { recursive: true, force: true });
    });

    it('stores, reads, and removes the managed organisation logo', async () => {
      const { service, storage, fileObject } = buildService(root);
      const bytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
      const result = await service.uploadLogo(TENANT, {
        mimeType: 'image/png',
        contentBase64: bytes.toString('base64'),
      }, principal, request);

      expect(result.logoKey).toMatch(/^logo_[\da-f-]+\.png$/i);
      expect((await service.readLogo(TENANT)).bytes).toEqual(bytes);
      expect(fileObject.create).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({ purpose: 'profile:logo', mimeType: 'image/png' }),
      }));

      const removed = await service.deleteLogo(TENANT, principal, request);
      expect(removed.logoKey).toBeNull();
      await expect(storage.get(TENANT, result.logoKey!)).rejects.toThrow();
      expect(fileObject.delete).toHaveBeenCalledWith({ where: { id: 'profile-logo-1' } });
    });

    it('rejects invalid image content before writing any object', async () => {
      const { service, put } = buildService(root);
      await expect(service.uploadLogo(TENANT, {
        mimeType: 'image/png',
        contentBase64: Buffer.from('not an image').toString('base64'),
      }, principal, request)).rejects.toBeInstanceOf(BadRequestException);
      expect(put).not.toHaveBeenCalled();
    });
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('passes the flattened legacy filename to the adapter', async () => {
    const uuid = randomUUID();
    await mkdir(join(root, TENANT), { recursive: true });
    await writeFile(join(root, TENANT, `REGISTRATION_${uuid}`), Buffer.from('legacy-document'));
    const { service, get } = buildService(root);

    await service.readDocument(TENANT, TENANT, `REGISTRATION/${uuid}`);

    expect(get).toHaveBeenCalledWith(TENANT, `REGISTRATION_${uuid}`);
  });

  it('uploads through the adapter and records local fileObject metadata', async () => {
    const bytes = Buffer.from('document');
    const { service, put, fileObject } = buildService(root);

    const result = await service.uploadDocument(TENANT, TENANT, {
      documentType: 'ID_PROOF',
      fileName: 'id.pdf',
      mimeType: 'application/pdf',
      contentBase64: bytes.toString('base64'),
    }, principal, request);

    expect(result.documentType).toBe('ID_PROOF');
    expect(result.objectKey).toMatch(/^ID_PROOF_[0-9a-f-]{36}$/);
    expect(put).toHaveBeenCalledWith(TENANT, result.objectKey, bytes);
    expect(fileObject.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        tenantId: TENANT,
        objectKey: result.objectKey,
        bucket: 'local',
        mimeType: 'application/pdf',
        sizeBytes: BigInt(bytes.byteLength),
        purpose: 'verification:ID_PROOF',
        uploadedBy: 'admin-1',
      }),
    });
  });

  it('rejects a traversal tenant before uploading', async () => {
    const { service, put } = buildService(root);

    await expect(service.uploadDocument('..', '..', {
      documentType: 'ID_PROOF',
      fileName: 'id.pdf',
      contentBase64: Buffer.from('document').toString('base64'),
    }, principal, request)).rejects.toBeInstanceOf(BadRequestException);
    expect(put).not.toHaveBeenCalled();
  });
});

describe('OrganisationsService registration evidence', () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'examnexus-register-'));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  function buildRegistrationService() {
    const tx = {
      organisation: {
        findFirst: jest.fn(async () => null),
        create: jest.fn(async (args: any) => ({
          id: 'org-1',
          name: args.data.name,
          legalName: args.data.legalName,
          slug: args.data.slug,
        })),
        update: jest.fn(async () => ({})),
      },
      user: {
        findUnique: jest.fn(async () => null),
        create: jest.fn(async () => ({ id: 'admin-1' })),
      },
      userProfile: { create: jest.fn(async () => ({})) },
      department: {
        createMany: jest.fn(async () => ({ count: 1 })),
        findMany: jest.fn(async () => [{ id: 'department-management', code: 'MANAGEMENT' }]),
      },
      organisationMembership: {
        create: jest.fn(async () => ({})),
        findFirst: jest.fn(async () => ({ userId: 'admin-1' })),
      },
      subscription: { create: jest.fn(async () => ({})) },
      userRole: { create: jest.fn(async () => ({})) },
      organisationVerification: { create: jest.fn(async (_args: any) => ({})) },
      notification: { create: jest.fn(async () => ({})) },
      fileObject: { create: jest.fn(async () => ({})) },
    };
    const prisma = {
      withElevated: jest.fn(async (work: (transaction: unknown) => Promise<unknown>) => work(tx)),
      withTenant: jest.fn(async (_tenantId: string, work: (transaction: unknown) => Promise<unknown>) => work(tx)),
    };
    const auth = { issueEmailVerification: jest.fn(async () => 'email-token') };
    const service = new OrganisationsService(
      prisma as never,
      {} as never,
      { hashSecret: jest.fn(async () => 'hash') } as never,
      { record: jest.fn(async () => undefined) } as never,
      auth as never,
      { get: jest.fn(() => 'test'), getOrThrow: jest.fn(() => root) } as never,
      undefined,
      new LocalStorageAdapter(root),
    );
    Object.assign(service, {
      seedRoles: jest.fn(async () => new Map([['ORG_ADMIN', 'role-1']])),
      primaryAdminId: jest.fn(async () => 'admin-1'),
    });
    return { service, tx, auth };
  }

  function registrationDto(documentTypes: string[]) {
    return {
      name: 'Exam Academy',
      legalName: 'Exam Academy Private Limited',
      officialEmail: 'office@examacademy.example',
      registrationNumber: 'REG-1234',
      contactPhone: '+15551234567',
      website: 'https://examacademy.example',
      totalStudents: 450,
      address: { line: '1 Academy Way', city: 'Springfield', country: 'US' },
      admin: { firstName: 'Ada', lastName: 'Admin', password: 'StrongPass123!' },
      documents: documentTypes.map((documentType) => ({
        documentType,
        fileName: `${documentType.toLowerCase()}.pdf`,
        mimeType: 'application/pdf',
        contentBase64: Buffer.from('document').toString('base64'),
      })),
    };
  }

  it('assesses uploaded document categories before persisting the initial verification', async () => {
    const { service, tx } = buildRegistrationService();

    const result = await service.register(
      registrationDto(['REGISTRATION', 'GOVERNMENT_APPROVAL', 'ADDITIONAL']) as never,
    );

    expect(result).toMatchObject({
      organisationId: 'org-1',
      slug: 'exam-academy',
      status: 'SUBMITTED',
    });
    expect(tx.organisation.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ slug: 'exam-academy' }) }),
    );
    const verification = tx.organisationVerification.create.mock.calls[0]![0] as {
      data: {
        criteria: Array<{ key: string; passed: boolean }>;
        documentKeys: string[];
        manualReviewRequired: boolean;
        riskLevel: string;
      };
    };
    expect(verification.data.manualReviewRequired).toBe(false);
    expect(verification.data.riskLevel).toBe('LOW');
    expect(verification.data.documentKeys).toHaveLength(3);
    expect(verification.data.criteria).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: 'registration_documents', passed: true }),
        expect.objectContaining({ key: 'government_approval_documents', passed: true }),
        expect.objectContaining({ key: 'supporting_documents', passed: true }),
      ]),
    );
    expect(tx.organisation.update).toHaveBeenCalledWith({
      where: { id: 'org-1' },
      data: { status: 'SUBMITTED', verificationSubmittedAt: expect.any(Date) },
    });
  });

  it('forces manual review when a required document category is missing', async () => {
    const { service, tx } = buildRegistrationService();

    const result = await service.register(registrationDto(['REGISTRATION']) as never);

    expect(result).toMatchObject({ organisationId: 'org-1', status: 'UNDER_REVIEW' });
    const verification = tx.organisationVerification.create.mock.calls[0]![0] as {
      data: { criteria: Array<{ key: string; passed: boolean }>; manualReviewRequired: boolean };
    };
    expect(verification.data.manualReviewRequired).toBe(true);
    expect(verification.data.criteria).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: 'registration_documents', passed: true }),
        expect.objectContaining({ key: 'government_approval_documents', passed: false }),
        expect.objectContaining({ key: 'supporting_documents', passed: false }),
      ]),
    );
  });

  it('suffixes a generated slug when the base name is already taken', async () => {
    const { service, tx } = buildRegistrationService();
    (tx.organisation.findFirst as jest.Mock).mockImplementation(async (args: { where?: { slug?: string } }) =>
      args?.where?.slug === 'exam-academy' ? { id: 'existing' } : null,
    );

    const result = await service.register(registrationDto([]) as never);

    expect(result.slug).toBe('exam-academy-2');
  });

  it('rejects invalid documents before creating the organisation', async () => {
    const { service, tx } = buildRegistrationService();

    await expect(service.register({
      ...registrationDto([]),
      documents: [{
        documentType: 'REGISTRATION',
        fileName: 'empty.pdf',
        contentBase64: '',
      }],
    } as never)).rejects.toBeInstanceOf(BadRequestException);

    expect(tx.organisation.create).not.toHaveBeenCalled();
    expect(tx.organisationVerification.create).not.toHaveBeenCalled();
  });
});

describe('OrganisationsService user invitations', () => {
  it('emails a single-use password setup link and reports provider failure explicitly', async () => {
    const notification = {
      id: 'notification-1',
      tenantId: TENANT,
      channel: 'EMAIL',
      templateKey: 'organisation.user.invitation.email',
      recipient: 'reviewer@example.invalid',
      subject: 'You have been invited to ExamNexus',
      body: '',
      status: 'PENDING',
    };
    const tx = {
      user: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({ id: 'user-2' }),
      },
      role: { findMany: jest.fn().mockResolvedValue([{ id: 'role-1', name: 'EVALUATOR' }]) },
      department: { findFirst: jest.fn().mockResolvedValue({ id: 'department-1' }) },
      userProfile: { create: jest.fn().mockResolvedValue({}) },
      organisationMembership: { create: jest.fn().mockResolvedValue({}) },
      userRole: { createMany: jest.fn().mockResolvedValue({ count: 1 }) },
      notification: {
        create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({
          ...notification,
          ...data,
        })),
      },
    };
    const prisma = {
      withElevated: jest.fn(async (work: (client: unknown) => Promise<unknown>) => work({
        user: { findUnique: jest.fn().mockResolvedValue(null) },
      })),
      withTenant: jest.fn(async (_tenantId: string, work: (client: unknown) => Promise<unknown>) => work(tx)),
    };
    const redis = { client: { set: jest.fn().mockResolvedValue('OK') } };
    const crypto = {
      hashSecret: jest.fn().mockResolvedValue('password-hash'),
      randomToken: jest.fn().mockReturnValue('single-use-invite-token'),
      sha256: jest.fn().mockReturnValue('token-hash'),
    };
    const audit = { record: jest.fn().mockResolvedValue(undefined) };
    const notifications = { dispatch: jest.fn().mockResolvedValue(false) };
    const service = new OrganisationsService(
      prisma as never,
      redis as never,
      crypto as never,
      audit as never,
      {} as never,
      {
        get: (key: string) => ({
          'app.environment': 'production',
          'app.webPublicUrl': 'https://exam.example',
        } as Record<string, string>)[key],
      } as never,
      undefined,
      undefined,
      notifications as never,
    );
    Object.assign(service, { ensureOrganisationDefaults: jest.fn() });

    await expect(service.inviteUser(TENANT, {
      email: 'reviewer@example.invalid',
      firstName: 'Ada',
      lastName: 'Lovelace',
      phone: '+919876543210',
      departmentCode: 'EVALUATION',
      designation: 'Evaluator',
      roleNames: ['EVALUATOR'],
    }, { userId: 'admin-1' } as never, request)).resolves.toEqual({
      userId: 'user-2',
      notificationStatus: 'FAILED',
    });

    expect(tx.notification.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        recipient: 'reviewer@example.invalid',
        body: expect.stringContaining('https://exam.example/invitations/accept?token=single-use-invite-token'),
      }),
    }));
    expect(notifications.dispatch).toHaveBeenCalledWith(expect.objectContaining({
      id: 'notification-1',
      recipient: 'reviewer@example.invalid',
    }), request);
  });
});

describe('OrganisationsService reactivation', () => {
  it('clears Redis lockout counters for a tenant member reactivated to ACTIVE', async () => {
    const { service, rateLimit, user } = buildService('/unused');

    await expect(
      service.updateUserStatus(TENANT, 'user-1', { status: 'ACTIVE' }, principal, request),
    ).resolves.toEqual({ success: true });

    expect(user.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'user-1', tenantId: TENANT },
        data: expect.objectContaining({ status: 'ACTIVE', failedLoginCount: 0, lockedUntil: null }),
      }),
    );
    expect(rateLimit.clearUserFailures).toHaveBeenCalledWith({
      userId: 'user-1',
      email: 'member@example.invalid',
      username: 'member',
    });
  });

  describe('OrganisationsService.permanentlyDelete', () => {
    let root: string;

    beforeEach(async () => {
      root = await mkdtemp(join(tmpdir(), 'examnexus-delete-'));
    });

    afterEach(async () => {
      await rm(root, { recursive: true, force: true });
    });

    const dto = {
      confirmedSlug: 'test-org',
      backupReference: 'backup-ref-123',
      backupVerified: true,
      confirmationPhrase: 'PERMANENTLY DELETE',
    };

    it('refuses deletion when the entered organisation slug does not match', async () => {
      const { service, tx } = buildDeletionService(root);

      await expect(
        service.permanentlyDelete(
          TENANT,
          { ...dto, confirmedSlug: 'another-org' },
          principal,
          request,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(tx.organisationDeletionJob.create).not.toHaveBeenCalled();
      expect(tx.organisation.delete).not.toHaveBeenCalled();
    });

    it('only allows permanent deletion after the organisation has been rejected', async () => {
      const { service, tx, organisation } = buildDeletionService(root);
      organisation.status = 'APPROVED';

      await expect(
        service.permanentlyDelete(TENANT, dto, principal, request),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(tx.organisationDeletionJob.create).not.toHaveBeenCalled();
      expect(tx.organisation.delete).not.toHaveBeenCalled();
    });

    it('retains the organisation and records a retryable failure when storage cleanup fails', async () => {
      const { service, tx, deletionJob, storage } = buildDeletionService(root);
      jest.spyOn(storage, 'delete').mockRejectedValue(new Error('storage unavailable'));

      await expect(
        service.permanentlyDelete(TENANT, dto, principal, request),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);

      expect(storage.delete).toHaveBeenCalledWith(TENANT, 'org-file-1');
      expect(deletionJob.status).toBe('FAILED');
      expect(deletionJob.storageTargets).toEqual([{ tenantId: TENANT, fileName: 'org-file-1' }]);
      expect(tx.organisation.delete).not.toHaveBeenCalled();
    });

    it('deletes only the rejected tenant and preserves shared user access to another tenant', async () => {
      const { service, tx, sharedUser, audit } = buildDeletionService(root);

      await expect(
        service.permanentlyDelete(TENANT, dto, principal, request),
      ).resolves.toMatchObject({ status: 'COMPLETED' });

      expect(tx.organisation.delete).toHaveBeenCalledWith({ where: { id: TENANT } });
      expect(sharedUser.tenantId).toBe('tenant-2');
      expect(tx.user.deleteMany).not.toHaveBeenCalled();
      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'organisation.permanent_delete.completed',
          tenantId: null,
          resourceId: TENANT,
        }),
      );
    });
  });

  it('does not clear lockout counters when suspending a member', async () => {
    const { service, rateLimit } = buildService('/unused');

    await service.updateUserStatus(TENANT, 'user-1', { status: 'SUSPENDED' }, principal, request);

    expect(rateLimit.clearUserFailures).not.toHaveBeenCalled();
  });

  it('clears lockout counters when an invitation is accepted', async () => {
    const { service, redis, rateLimit } = buildService('/unused');
    redis.client.get.mockResolvedValueOnce(
      JSON.stringify({ userId: 'user-1', tenantId: TENANT }) as never,
    );

    await expect(
      service.acceptInvitation({ token: 'token', password: 'a-very-long-password' }),
    ).resolves.toEqual({ success: true });

    expect(rateLimit.clearUserFailures).toHaveBeenCalledWith({
      userId: 'user-1',
      email: 'member@example.invalid',
      username: 'member',
    });
  });

  it('does not fail reactivation when the Redis-backed lockout service is unavailable', async () => {
    const { service } = buildService('/unused');
    Object.assign(service, { rateLimit: undefined });

    await expect(
      service.updateUserStatus(TENANT, 'user-1', { status: 'ACTIVE' }, principal, request),
    ).resolves.toEqual({ success: true });
  });

  it('clears lockout counters for pending members when an organisation is reactivated', async () => {
    const organisation = {
      id: TENANT,
      name: 'Test Org',
      legalName: 'Test Org Private Limited',
      slug: 'test-org',
      registrationNumber: null,
      officialEmail: 'office@example.invalid',
      contactPhone: null,
      website: null,
      totalStudents: 100,
      logoKey: null,
      primaryColour: null,
      address: null,
      status: 'SUSPENDED',
      verificationSubmittedAt: null,
      approvedAt: null,
      suspendedAt: new Date(),
      createdAt: new Date(),
      verifications: [],
    };
    const reactivated = [{ id: 'user-1', email: 'member@example.invalid', username: 'member' }];
    const tx = {
      organisation: {
        findFirst: jest.fn(async () => organisation),
        update: jest.fn(async () => ({})),
      },
      organisationDeletionJob: { findFirst: jest.fn(async () => null) },
      organisationVerification: {
        create: jest.fn(async () => ({})),
        updateMany: jest.fn(async () => ({ count: 0 })),
      },
      organisationStatusHistory: { create: jest.fn(async () => ({})) },
      organisationMembership: { count: jest.fn(async () => 0) },
      candidate: { count: jest.fn(async () => 0) },
      examination: { count: jest.fn(async () => 0) },
      integration: { count: jest.fn(async () => 0) },
      notification: { create: jest.fn(async () => ({})), findMany: jest.fn(async () => []) },
      userSession: { updateMany: jest.fn(async () => ({ count: 0 })) },
      user: {
        count: jest.fn(async () => 1),
        findFirst: jest.fn(async () => ({ profile: { firstName: 'Test', lastName: 'Admin' } })),
        findMany: jest.fn(async () => reactivated),
        updateMany: jest.fn(async () => ({ count: 1 })),
      },
    };
    const prisma = {
      withElevated: jest.fn(async (work: (transaction: unknown) => Promise<unknown>) => work(tx)),
    };
    const rateLimit = { clearUserFailures: jest.fn(async () => undefined) };
    const service = new OrganisationsService(
      prisma as never,
      {} as never,
      {} as never,
      { record: jest.fn(async () => undefined) } as never,
      {} as never,
      { getOrThrow: jest.fn(), get: jest.fn() } as never,
      rateLimit as never,
      new LocalStorageAdapter('/unused'),
    );

    await service.review(
      TENANT,
      { decision: 'REACTIVATE', reason: 'Verified registration evidence' },
      principal,
      request,
    );

    expect(tx.user.findMany).toHaveBeenCalledWith({
      where: {
        tenantId: TENANT,
        status: 'SUSPENDED',
        organisationSuspensionPreviousStatus: { not: null },
      },
      select: { id: true, email: true, username: true },
    });
    expect(rateLimit.clearUserFailures).toHaveBeenCalledWith({
      userId: 'user-1',
      email: 'member@example.invalid',
      username: 'member',
    });
  });
});


describe('OrganisationsService departments and public user login discovery', () => {
  it('lists only APPROVED non-deleted organisations and fetches org-specific departments/roles', async () => {
    const { service, tx } = buildService('/unused');
    (tx as Record<string, unknown>).organisation = {
      findMany: jest.fn(async () => [{ id: 'org-1', name: 'Apex Institute', slug: 'apex-institute' }]),
      findFirst: jest.fn(async () => ({ id: 'org-1', name: 'Apex Institute', slug: 'apex-institute' })),
    };
    (tx as Record<string, unknown>).department = {
      findMany: jest.fn(async () => [{ id: 'dept-1', code: 'BIO_EVAL', name: 'Biology Evaluation' }]),
    };
    (tx as Record<string, unknown>).role = {
      findMany: jest.fn(async () => [{ id: 'role-eval', name: 'EVALUATION_DEPARTMENT' }]),
    };

    const approved = await service.listPublicApprovedOrganisations();
    expect(approved).toEqual([{ id: 'org-1', name: 'Apex Institute', slug: 'apex-institute' }]);

    const catalog = await service.listPublicOrganisationDepartments('apex-institute');
    expect(catalog.organisationId).toBe('org-1');
    expect(catalog.departments).toEqual([{ id: 'dept-1', code: 'BIO_EVAL', name: 'Biology Evaluation' }]);
    expect(catalog.roles).toEqual([{ id: 'role-eval', name: 'EVALUATION_DEPARTMENT' }]);
  });

  it('creates custom departments, rejects deletion when members remain, and supports direct user creation with password', async () => {
    const departmentRow = { id: 'dept-custom', code: 'CYBER_CELL', name: 'Cyber Cell' };
    const tx: Record<string, unknown> = {
      department: {
        create: jest.fn(async () => departmentRow),
        findFirst: jest.fn(async () => ({ ...departmentRow, _count: { memberships: 1 } })),
        delete: jest.fn(async () => departmentRow),
      },
      role: { findMany: jest.fn(async () => [{ id: 'r1', name: 'EVALUATOR' }]) },
      user: {
        findUnique: jest.fn(async () => null),
        create: jest.fn(async () => ({ id: 'user-direct-1' })),
      },
      userProfile: { create: jest.fn(async () => ({})) },
      organisationMembership: { create: jest.fn(async () => ({})) },
      userRole: { createMany: jest.fn(async () => ({ count: 1 })) },
    };
    const prisma = {
      withElevated: jest.fn(async (work: (c: unknown) => Promise<unknown>) => work(tx)),
      withTenant: jest.fn(async (_tenantId: string, work: (c: unknown) => Promise<unknown>) => work(tx)),
    };
    const crypto = {
      hashSecret: jest.fn(async (s: string) => `hashed:${s}`),
      randomToken: jest.fn(() => 'tok'),
      sha256: jest.fn(() => 'sha'),
    };
    const service = new OrganisationsService(
      prisma as never,
      { client: { set: jest.fn() } } as never,
      crypto as never,
      { record: jest.fn(async () => undefined) } as never,
      {} as never,
      { get: jest.fn(() => 'production') } as never,
    );
    Object.assign(service, { ensureOrganisationDefaults: jest.fn() });

    const created = await service.createDepartment(TENANT, { name: 'Cyber Cell' }, principal, request);
    expect(created).toEqual({ id: 'dept-custom', code: 'CYBER_CELL', name: 'Cyber Cell', memberCount: 0 });

    await expect(service.deleteDepartment(TENANT, 'dept-custom', principal, request)).rejects.toMatchObject({
      status: 409,
    });

    const userCreated = await service.inviteUser(
      TENANT,
      {
        email: 'deptuser@example.invalid',
        username: 'dept.user',
        firstName: 'Sam',
        lastName: 'Lee',
        phone: '+919876543211',
        departmentCode: 'CYBER_CELL',
        designation: 'Analyst',
        roleNames: ['EVALUATOR'],
        password: 'StrongPass123!',
        mustChangePassword: true,
        status: 'ACTIVE',
      },
      principal,
      request,
    );
    expect(userCreated).toEqual({ userId: 'user-direct-1', notificationStatus: 'QUEUED' });
    expect((tx.user as { create: jest.Mock }).create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          username: 'dept.user',
          status: 'ACTIVE',
          mustChangePassword: true,
          passwordHash: 'hashed:StrongPass123!',
        }),
      }),
    );
  });
});
