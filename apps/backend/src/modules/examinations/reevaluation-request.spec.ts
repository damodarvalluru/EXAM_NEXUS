import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import type { Principal } from '@examnexus/shared';
import { AttemptsService } from './attempts.service';

describe('AttemptsService.requestReevaluation', () => {
  const principal: Principal = {
    userId: 'user-1',
    email: 'ada@example.edu',
    tenantId: 'tenant-1',
    globalRoles: [],
    tenantRoles: [],
    permissions: [],
    sessionId: 'sess-1',
    authMethod: 'PASSWORD',
    stepUpVerifiedAt: null,
  };

  function makeService(overrides: {
    attempt?: unknown;
    existingOpen?: unknown;
  }) {
    const create = jest.fn().mockResolvedValue({
      id: 'req-1',
      status: 'OPEN',
      createdAt: new Date('2026-12-29T10:00:00.000Z'),
    });
    const tx = {
      candidate: { findFirst: jest.fn().mockResolvedValue({ id: 'cand-1' }) },
      examinationAttempt: { findUnique: jest.fn().mockResolvedValue(overrides.attempt) },
      studentPortalRequest: {
        findFirst: jest.fn().mockResolvedValue(overrides.existingOpen ?? null),
        create,
      },
    };
    const prisma = {
      withTenant: jest.fn(async (_tenantId: string, fn: (t: typeof tx) => unknown) => fn(tx)),
    };
    const audit = { record: jest.fn().mockResolvedValue(undefined) };
    const service = new AttemptsService(prisma as never, audit as never, {} as never, {} as never);
    return { service, create, audit };
  }

  const publishedAttempt = {
    id: 'att-1',
    tenantId: 'tenant-1',
    candidateId: 'cand-1',
    examinationId: 'exam-1',
    candidate: { firstName: 'Ada', lastName: 'Lovelace', candidateCode: 'C1', rollNumber: 'R1', email: 'ada@example.edu' },
    examination: { title: 'Algorithms Midterm' },
    results: [{ id: 'res-1', score: 70, maxScore: 100, status: 'PUBLISHED' }],
  };

  it('creates an OPEN REEVALUATION request and records an audit event', async () => {
    const { service, create, audit } = makeService({ attempt: publishedAttempt });
    const res = await service.requestReevaluation('tenant-1', 'att-1', 'Please re-check Q3 partial marks.', principal, {} as never);
    expect(res).toEqual({ id: 'req-1', status: 'OPEN', createdAt: '2026-12-29T10:00:00.000Z' });
    expect(create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        tenantId: 'tenant-1',
        candidateId: 'cand-1',
        examinationId: 'exam-1',
        requestType: 'REEVALUATION',
        status: 'OPEN',
        query: 'Please re-check Q3 partial marks.',
      }),
    }));
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'result.reevaluation_requested' }));
  });

  it('rejects requests for another candidate attempt (ownership isolation)', async () => {
    const { service } = makeService({ attempt: { ...publishedAttempt, candidateId: 'cand-other' } });
    await expect(service.requestReevaluation('tenant-1', 'att-1', 'Please review my score.', principal, {} as never))
      .rejects.toThrow(NotFoundException);
  });

  it('rejects requests when the result is not published', async () => {
    const { service } = makeService({
      attempt: { ...publishedAttempt, results: [{ id: 'res-1', score: 70, maxScore: 100, status: 'UNDER_REVIEW' }] },
    });
    await expect(service.requestReevaluation('tenant-1', 'att-1', 'Please review my score.', principal, {} as never))
      .rejects.toThrow(BadRequestException);
  });

  it('prevents duplicate OPEN re-evaluation requests for the same exam', async () => {
    const { service } = makeService({ attempt: publishedAttempt, existingOpen: { id: 'req-existing' } });
    await expect(service.requestReevaluation('tenant-1', 'att-1', 'Second duplicate request.', principal, {} as never))
      .rejects.toThrow(ConflictException);
  });
});
