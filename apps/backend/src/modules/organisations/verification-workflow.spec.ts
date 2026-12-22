import { BadRequestException } from '@nestjs/common';
import { OrganisationsService } from './organisations.service';

const TENANT = 'tenant-1';
const principal = { userId: 'reviewer-1', email: 'reviewer@example.invalid' } as never;
const request = {} as never;

function organisation(overrides: Record<string, unknown> = {}) {
  return {
    id: TENANT,
    name: 'Exam Academy',
    legalName: 'Exam Academy Private Limited',
    slug: 'exam-academy',
    registrationNumber: 'REG-1234',
    officialEmail: 'office@examacademy.example',
    contactPhone: '+15551234567',
    website: 'https://examacademy.example',
    totalStudents: 450,
    logoKey: null,
    primaryColour: null,
    address: null,
    status: 'SUBMITTED',
    verificationSubmittedAt: new Date(),
    approvedAt: null,
    suspendedAt: null,
    suspendedUntil: null,
    createdAt: new Date(),
    verifications: [
      {
        id: 'verification-1',
        stage: 'INITIAL',
        status: 'PENDING',
        decision: null,
        decisionSource: null,
        reason: null,
        riskLevel: 'LOW',
        manualReviewRequired: false,
        criteria: [],
        documentKeys: ['REGISTRATION_1', 'GOVERNMENT_APPROVAL_1', 'ADDITIONAL_1'],
        notes: null,
        reviewerId: null,
        reviewedAt: null,
        createdAt: new Date(),
      },
    ],
    ...overrides,
  };
}

function buildService(org = organisation(), dispatchResult = true) {
  const tx = {
    organisationDeletionJob: { findFirst: jest.fn(async () => null) },
    organisation: {
      findFirst: jest.fn(async () => org),
      update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const next = { ...data };
        if (typeof next.suspendedUntil === 'string') next.suspendedUntil = new Date(next.suspendedUntil);
        Object.assign(org, next);
        return org;
      }),
    },
    organisationVerification: {
      create: jest.fn(async () => ({})),
      updateMany: jest.fn(async () => ({ count: 0 })),
    },
    organisationStatusHistory: { create: jest.fn(async () => ({})) },
    organisationMembership: { count: jest.fn(async () => 0) },
    candidate: { count: jest.fn(async () => 0) },
    examination: { count: jest.fn(async () => 0) },
    integration: { count: jest.fn(async () => 0) },
    userSession: { updateMany: jest.fn(async () => ({ count: 0 })) },
    user: {
      count: jest.fn(async () => 1),
      findFirst: jest.fn(async () => ({ profile: { firstName: 'Ada', lastName: 'Admin' } })),
      findMany: jest.fn(async () => []),
      updateMany: jest.fn(async () => ({ count: 0 })),
    },
    notification: {
      create: jest.fn(async () => ({ id: `notification-${Math.random()}` })),
      findMany: jest.fn(async () => [
        { id: 'n1', tenantId: TENANT, channel: 'EMAIL', templateKey: 'verification.approved.email', recipient: org.officialEmail, subject: 'Approved', body: 'Approved', status: 'PENDING' },
        { id: 'n2', tenantId: TENANT, channel: 'SMS', templateKey: 'verification.approved.sms', recipient: org.contactPhone, subject: 'Approved', body: 'Approved', status: 'PENDING' },
        { id: 'n3', tenantId: TENANT, channel: 'WHATSAPP', templateKey: 'verification.approved.whatsapp', recipient: org.contactPhone, subject: 'Approved', body: 'Approved', status: 'PENDING' },
      ]),
    },
  };
  const prisma = { withElevated: jest.fn(async (work: (transaction: unknown) => Promise<unknown>) => work(tx)) };
  const audit = { record: jest.fn(async () => undefined) };
  const dispatcher = { dispatch: jest.fn(async () => dispatchResult) };
  const rateLimit = { clearUserFailures: jest.fn(async () => undefined) };
  const service = new OrganisationsService(
    prisma as never,
    {} as never,
    {} as never,
    audit as never,
    {} as never,
    { get: jest.fn() } as never,
    rateLimit as never,
    undefined,
    dispatcher as never,
  );
  return { service, tx, audit, dispatcher, rateLimit };
}

describe('organisation verification workflow', () => {
  it('records the reviewer decision and dispatches email, SMS and WhatsApp after approval', async () => {
    const { service, tx, dispatcher, audit } = buildService();

    const result = await service.review(TENANT, { decision: 'APPROVE', reason: 'Evidence verified' }, principal, request);

    expect(result.status).toBe('APPROVED');
    expect(tx.organisationVerification.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        decision: 'APPROVE',
        decisionSource: 'MANUAL_REVIEW',
        reason: 'Evidence verified',
        reviewerId: 'reviewer-1',
        manualReviewRequired: false,
      }),
    }));
    expect(tx.notification.create).toHaveBeenCalledTimes(3);
    expect(dispatcher.dispatch).toHaveBeenCalledTimes(3);
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({
      action: 'organisation.review.approve',
      newValues: expect.objectContaining({
        notificationDelivery: { attempted: 3, sent: 3, failed: 0 },
      }),
    }));
  });

  it('records notification delivery failures without claiming a successful send', async () => {
    const { service, audit, dispatcher } = buildService(organisation(), false);

    const result = await service.review(TENANT, { decision: 'APPROVE', reason: 'Evidence verified' }, principal, request);

    expect(result.status).toBe('APPROVED');
    expect(dispatcher.dispatch).toHaveBeenCalledTimes(3);
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({
      action: 'organisation.review.approve',
      newValues: expect.objectContaining({
        notificationDelivery: { attempted: 3, sent: 0, failed: 3 },
      }),
    }));
  });

  it('rejects a high-risk approval without a recorded reviewer reason', async () => {
    const highRisk = organisation({
      officialEmail: 'owner@gmail.com',
      website: 'https://unrelated.example',
      registrationNumber: null,
      contactPhone: null,
      verifications: [organisation().verifications[0]!],
    });
    const { service, tx } = buildService(highRisk);

    await expect(service.review(TENANT, { decision: 'APPROVE' }, principal, request)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(tx.organisation.update).not.toHaveBeenCalled();
    expect(tx.notification.create).not.toHaveBeenCalled();
  });

  it('requires a reason and a future end time before applying a temporary restriction', async () => {
    const { service, tx } = buildService();

    await expect(service.review(TENANT, { decision: 'SUSPEND' }, principal, request)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(
      service.review(TENANT, { decision: 'SUSPEND', reason: 'Evidence under review' }, principal, request),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.review(
        TENANT,
        {
          decision: 'SUSPEND',
          reason: 'Evidence under review',
          suspendedUntil: new Date(Date.now() - 60_000).toISOString(),
        },
        principal,
        request,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(tx.organisation.update).not.toHaveBeenCalled();
    expect(tx.userSession.updateMany).not.toHaveBeenCalled();
  });

  it('records the reviewer reason and end time, revokes sessions and audits a temporary restriction', async () => {
    const { service, tx, audit } = buildService();
    const suspendedUntil = new Date(Date.now() + 3_600_000).toISOString();

    const result = await service.review(
      TENANT,
      { decision: 'SUSPEND', reason: 'Evidence under review', suspendedUntil },
      principal,
      request,
    );

    expect(result.status).toBe('SUSPENDED');
    expect(result.suspendedUntil).toBe(suspendedUntil);
    expect(tx.organisation.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        status: 'SUSPENDED',
        suspendedUntil: new Date(suspendedUntil),
        suspendedAt: expect.any(Date),
      }),
    }));
    expect(tx.organisationVerification.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        decision: 'SUSPEND',
        decisionSource: 'MANUAL_REVIEW',
        reason: 'Evidence under review',
        reviewerId: 'reviewer-1',
      }),
    }));
    expect(tx.user.updateMany).toHaveBeenCalled();
    expect(tx.userSession.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ tenantId: TENANT, revokedAt: null }),
    }));
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({
      action: 'organisation.review.suspend',
      newValues: expect.objectContaining({ status: 'SUSPENDED', suspendedUntil, reason: 'Evidence under review' }),
    }));
  });

  it('clears the restriction end time only through an explicit reactivation decision', async () => {
    const suspended = organisation({
      status: 'SUSPENDED',
      suspendedAt: new Date(Date.now() - 3_600_000),
      suspendedUntil: new Date(Date.now() - 1_000),
    });
    const { service, tx, audit } = buildService(suspended);

    const result = await service.review(
      TENANT,
      { decision: 'REACTIVATE', reason: 'Manual reinstatement approved' },
      principal,
      request,
    );

    expect(result.status).toBe('APPROVED');
    expect(result.suspendedUntil).toBeNull();
    expect(tx.organisation.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ suspendedAt: null, suspendedUntil: null }),
    }));
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({
      action: 'organisation.review.reactivate',
      newValues: expect.objectContaining({ status: 'APPROVED', suspendedUntil: null }),
    }));
  });

  it('restores only users suspended by the organisation lifecycle and preserves their prior account status', async () => {
    const suspended = organisation({
      status: 'SUSPENDED',
      suspendedAt: new Date(),
      suspendedUntil: null,
    });
    const { service, tx, rateLimit } = buildService(suspended);
    const users = [
      { id: 'active-user', email: 'active@example.invalid', username: 'active' },
      { id: 'pending-user', email: 'pending@example.invalid', username: 'pending' },
    ];
    (tx.user.findMany as jest.Mock).mockImplementation(async ({ where }: { where: { status?: string } }) =>
      where.status === 'SUSPENDED' ? users : [],
    );

    await expect(service.review(
      TENANT,
      { decision: 'REACTIVATE', reason: 'Restriction review completed' },
      principal,
      request,
    )).resolves.toMatchObject({ status: 'APPROVED' });

    expect(tx.user.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        status: 'SUSPENDED',
        organisationSuspensionPreviousStatus: 'ACTIVE',
      }),
      data: expect.objectContaining({
        status: 'ACTIVE',
        organisationSuspensionPreviousStatus: null,
      }),
    }));
    expect(tx.user.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        status: 'SUSPENDED',
        organisationSuspensionPreviousStatus: 'PENDING_VERIFICATION',
      }),
      data: expect.objectContaining({
        status: 'PENDING_VERIFICATION',
        organisationSuspensionPreviousStatus: null,
      }),
    }));
    expect(rateLimit.clearUserFailures).toHaveBeenCalledTimes(2);
  });
});
