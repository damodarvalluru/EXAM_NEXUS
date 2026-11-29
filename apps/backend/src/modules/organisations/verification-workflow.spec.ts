import { BadRequestException } from '@nestjs/common';
import { OrganisationsService } from './organisations.service';

const TENANT = 'tenant-1';
const principal = { userId: 'reviewer-1', email: 'reviewer@example.invalid' } as never;
const request = {} as never;

function organisation(overrides: Record<string, unknown> = {}) {
  return {
    id: TENANT,
    name: 'Exam Academy',
    slug: 'exam-academy',
    registrationNumber: 'REG-1234',
    officialEmail: 'office@examacademy.example',
    contactPhone: '+15551234567',
    website: 'https://examacademy.example',
    logoKey: null,
    primaryColour: null,
    address: null,
    status: 'SUBMITTED',
    verificationSubmittedAt: new Date(),
    approvedAt: null,
    suspendedAt: null,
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
        documentKeys: ['REGISTRATION_1'],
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
    organisation: {
      findFirst: jest.fn(async () => org),
      update: jest.fn(async ({ data }: { data: { status?: string } }) => {
        if (data.status) org.status = data.status;
        return org;
      }),
    },
    organisationVerification: { create: jest.fn(async () => ({})) },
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
  return { service, tx, audit, dispatcher };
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
});
