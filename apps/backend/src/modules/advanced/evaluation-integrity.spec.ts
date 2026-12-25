import { ForbiddenException } from '@nestjs/common';
import { isAcceptedEvaluation, latestEvaluationByQuestion } from './current-evaluation';
import { issueProctorToken, verifyProctorToken } from './proctor-token';
import { csvCell } from './reports.service';
import { ProctoringService } from './proctoring.service';
import { EvaluationService } from './evaluation.service';
import { PERMISSIONS } from '@examnexus/shared';

const SECRET = 'phase7-unit-test-secret-key';

describe('Evaluation history integrity', () => {
  it('uses only the latest evaluation for a question', () => {
    const rows = [
      { id: 'old', questionId: 'q1', status: 'COMPLETED', score: 9, createdAt: new Date('2026-01-01T00:00:00Z') },
      { id: 'new', questionId: 'q1', status: 'REVISION', score: null, createdAt: new Date('2026-01-02T00:00:00Z') },
    ];
    const current = latestEvaluationByQuestion(rows);
    expect(current.get('q1')?.id).toBe('new');
    expect(isAcceptedEvaluation(current.get('q1'))).toBe(false);
  });

  it('keeps a completed mark when it is still the latest row', () => {
    const current = latestEvaluationByQuestion([
      { id: 'a', questionId: 'q1', status: 'COMPLETED', score: 7, createdAt: new Date('2026-01-02T00:00:00Z') },
      { id: 'b', questionId: 'q1', status: 'PENDING', score: null, createdAt: new Date('2026-01-01T00:00:00Z') },
    ]);
    expect(isAcceptedEvaluation(current.get('q1'))).toBe(true);
  });
});

describe('Evaluation attempt detail', () => {
  const questionSnapshot = [
    {
      id: 'question-1',
      type: 'SINGLE_CHOICE',
      prompt: 'Choose the correct option',
      marks: 2,
      negativeMarks: 0,
      options: [
        { id: 'option-1', label: 'A', content: 'Correct choice', position: 0, isCorrect: true },
        { id: 'option-2', label: 'B', content: 'Other choice', position: 1, isCorrect: false },
      ],
      expectedAnswer: null,
    },
    {
      id: 'question-2',
      type: 'LONG_ANSWER',
      prompt: 'Explain your reasoning',
      marks: 5,
      negativeMarks: 0,
      options: [],
      expectedAnswer: null,
    },
  ];

  function buildService(evaluations: Array<Record<string, unknown>>) {
    const attempt = {
      id: 'attempt-1',
      examinationId: 'exam-1',
      versionId: 'version-1',
      status: 'SUBMITTED',
      submittedAt: new Date('2026-01-01T00:00:00Z'),
      score: 2,
      examination: { title: 'Exam', totalMarks: 7 },
      candidate: { firstName: 'Ada', lastName: 'Lovelace' },
      answers: [{
        questionId: 'question-1',
        answer: { value: 'option-1' },
        marksAwarded: 2,
        isCorrect: true,
      }],
      evaluations,
      results: [],
    };
    const tx = {
      examinationAttempt: { findUnique: jest.fn().mockResolvedValue(attempt) },
    };
    const prisma = {
      withTenant: jest.fn(async (_tenantId: string, work: (client: unknown) => Promise<unknown>) => work(tx)),
    };
    const examinations = {
      loadSnapshot: jest.fn().mockResolvedValue({ questions: questionSnapshot, sections: [] }),
    };
    return new EvaluationService(prisma as never, {} as never, examinations as never);
  }

  it('returns all frozen questions, correct answers, opted answers and marks to an authorised reviewer', async () => {
    const service = buildService([]);
    const detail = await service.detail('tenant-1', 'attempt-1', false, {
      userId: 'reviewer-1',
      tenantRoles: [],
      permissions: [PERMISSIONS.ORG_EVALUATION_MANAGE, PERMISSIONS.ORG_EVALUATION_ASSIGN],
    } as never);

    expect(detail.answers).toHaveLength(2);
    expect(detail.answers[0]).toMatchObject({
      questionId: 'question-1',
      answer: 'option-1',
      correctAnswer: ['Correct choice'],
      marksAwarded: 2,
      hasAnswer: true,
    });
    expect(detail.answers[1]).toMatchObject({
      questionId: 'question-2',
      correctAnswer: null,
      answer: null,
      hasAnswer: false,
    });
  });

  it('limits assigned reviewers to their question and preserves blind identity', async () => {
    const service = buildService([{
      id: 'assignment-1',
      questionId: 'question-1',
      evaluatorId: 'reviewer-1',
      blind: true,
      rubric: { assignment: { assignedBy: 'manager-1' } },
      mode: 'RUBRIC',
      status: 'PENDING',
      score: null,
      maxScore: 2,
      feedback: null,
      startedAt: null,
      completedAt: null,
      createdAt: new Date('2026-01-01T00:00:00Z'),
    }]);
    const detail = await service.detail('tenant-1', 'attempt-1', false, {
      userId: 'reviewer-1',
      tenantRoles: [],
      permissions: [PERMISSIONS.ORG_EVALUATION_READ],
    } as never);

    expect(detail.candidateId).toBe('');
    expect(detail.candidateName).toContain('Withheld');
    expect(detail.answers.map((answer) => answer.questionId)).toEqual(['question-1']);
  });
});

describe('Short-lived proctoring tokens', () => {
  it('issues a token bound to one tenant and attempt', () => {
    const { token, expiresAt } = issueProctorToken(SECRET, 'tenant-1', 'attempt-1');
    expect(verifyProctorToken(SECRET, 'tenant-1', 'attempt-1', token)).toBe(true);
    expect(expiresAt.getTime()).toBeGreaterThan(Date.now());
    expect(verifyProctorToken(SECRET, 'tenant-2', 'attempt-1', token)).toBe(false);
    expect(verifyProctorToken(SECRET, 'tenant-1', 'attempt-2', token)).toBe(false);
  });

  it('rejects expired and tampered tokens', () => {
    const { token } = issueProctorToken(SECRET, 'tenant-1', 'attempt-1', Date.now() - 31 * 60_000);
    expect(verifyProctorToken(SECRET, 'tenant-1', 'attempt-1', token)).toBe(false);
    const valid = issueProctorToken(SECRET, 'tenant-1', 'attempt-1').token;
    expect(verifyProctorToken(SECRET, 'tenant-1', 'attempt-1', `${valid}x`)).toBe(false);
  });
});

describe('Monitor suspension', () => {
  it('stores a 15-minute suspension and records both security and audit events', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-03-01T12:00:00.000Z'));
    try {
      const update = jest.fn().mockResolvedValue({});
      const createEvent = jest.fn().mockResolvedValue({ id: 'event-1' });
      const tx = {
        examinationAttempt: {
          findFirst: jest.fn().mockResolvedValue({
            id: 'attempt-1',
            examinationId: 'exam-1',
            status: 'IN_PROGRESS',
            examination: { id: 'exam-1', status: 'LIVE' },
          }),
          update,
        },
        examinationSecurityEvent: { create: createEvent },
      };
      const prisma = {
        withTenant: jest.fn(async (_tenantId: string, work: (client: unknown) => Promise<unknown>) => work(tx)),
      };
      const audit = { record: jest.fn().mockResolvedValue(undefined) };
      const config = { getOrThrow: () => SECRET };
      const service = new ProctoringService(prisma as never, audit as never, config as never);
      const principal = {
        userId: 'monitor-1',
        tenantRoles: ['ORG_ADMIN'],
        permissions: [],
      } as never;

      const result = await service.suspendAttempt(
        'tenant-1',
        'attempt-1',
        'Reviewing suspicious activity',
        principal,
        {} as never,
      );

      expect(Date.parse(result.suspendedUntil) - Date.now()).toBe(15 * 60_000);
      expect(update).toHaveBeenCalledWith({
        where: { id: 'attempt-1' },
        data: { suspendedUntil: new Date('2026-03-01T12:15:00.000Z') },
      });
      expect(createEvent).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({
          eventType: 'MONITOR_SUSPENSION',
          evidence: expect.objectContaining({ reason: 'Reviewing suspicious activity' }),
        }),
      }));
      expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({
        action: 'proctoring.attempt_suspended',
        newValues: expect.objectContaining({ durationMinutes: 15 }),
      }));
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('CSV export safety', () => {
  it('neutralises spreadsheet formulas', () => {
    expect(csvCell('=1+1')).toBe("'=1+1");
    expect(csvCell('+cmd')).toBe("'+cmd");
    expect(csvCell('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(csvCell('-2')).toBe("'-2");
    expect(csvCell('normal, text')).toBe('"normal, text"');
  });
});

describe('Proctoring token mismatch evidence', () => {
  const principal = {
    userId: 'candidate-user',
    email: 'candidate@example.test',
    tenantId: 'tenant-1',
    globalRoles: [],
    tenantRoles: ['CANDIDATE'],
    permissions: [],
    sessionId: 'session-1',
    authMethod: 'PASSWORD',
    stepUpVerifiedAt: null,
  };
  const request = { header: () => undefined } as never;

  function buildService() {
    const tx = {
      examinationAttempt: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'attempt-1',
          candidateId: 'candidate-1',
          status: 'IN_PROGRESS',
          examination: { securityPolicy: null },
        }),
      },
      candidate: { findFirst: jest.fn().mockResolvedValue({ id: 'candidate-1' }) },
      examSession: {
        findUnique: jest.fn().mockResolvedValue({ id: 'session-row', sessionTokenHash: 'old-hash', terminatedAt: null }),
        update: jest.fn().mockResolvedValue({}),
      },
      examinationSecurityEvent: {
        create: jest.fn().mockResolvedValue({ id: 'event-1', eventType: 'SESSION_TOKEN_MISMATCH' }),
      },
    };
    const prisma = { withTenant: jest.fn(async (_tenant: string, work: (client: unknown) => Promise<unknown>) => work(tx)) };
    const audit = { record: jest.fn().mockResolvedValue(undefined) };
    const config = { getOrThrow: jest.fn().mockReturnValue(SECRET) };
    return {
      service: new ProctoringService(prisma as never, audit as never, config as never),
      tx,
      audit,
    };
  }

  it('persists a mismatch event and then returns forbidden', async () => {
    const { service, tx, audit } = buildService();
    await expect(
      service.ingestEvent(
        'tenant-1',
        'attempt-1',
        { eventType: 'TAB_HIDDEN', sessionToken: 'not-a-valid-token' },
        principal as never,
        request,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(tx.examinationSecurityEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ eventType: 'SESSION_TOKEN_MISMATCH' }) }),
    );
    expect(tx.examSession.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ terminatedAt: expect.any(Date) }) }),
    );
    expect(audit.record).toHaveBeenCalled();
  });
});

describe('single active proctoring session', () => {
  const principal = {
    userId: 'user-1',
    tenantId: 'tenant-1',
    globalRoles: [],
    tenantRoles: ['CANDIDATE'],
    permissions: [],
    sessionId: 'session-1',
    authMethod: 'PASSWORD',
    stepUpVerifiedAt: null,
  };
  const request = { header: () => undefined } as never;

  it('records an advisory MULTIPLE_SESSION event when a different device takes over an active session', async () => {
    const tx = {
      examinationAttempt: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'attempt-1',
          candidateId: 'candidate-1',
          status: 'IN_PROGRESS',
          examination: { securityPolicy: null },
        }),
      },
      candidate: { findFirst: jest.fn().mockResolvedValue({ id: 'candidate-1' }) },
      deviceRegistration: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({
          id: 'device-new',
          deviceId: 'browser-new',
          integrityStatus: 'UNKNOWN',
        }),
        update: jest.fn().mockResolvedValue({}),
      },
      examSession: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'session-row',
          attemptId: 'attempt-1',
          deviceId: 'device-old',
          sessionTokenHash: 'old-hash',
          terminatedAt: null,
          securityProfile: 'STANDARD_BROWSER',
          secureClientVersion: null,
          heartbeatAt: null,
          disconnectedAt: null,
        }),
        update: jest.fn().mockResolvedValue({
          id: 'session-row',
          attemptId: 'attempt-1',
          deviceId: 'device-old',
          securityProfile: 'STANDARD_BROWSER',
          secureClientVersion: 'web-1',
          heartbeatAt: new Date(),
          disconnectedAt: null,
          terminatedAt: null,
        }),
      },
      examinationSecurityEvent: {
        create: jest.fn().mockResolvedValue({ id: 'event-dup', eventType: 'MULTIPLE_SESSION' }),
      },
    };
    const prisma = { withTenant: jest.fn(async (_tenant: string, work: (client: unknown) => Promise<unknown>) => work(tx)) };
    const audit = { record: jest.fn().mockResolvedValue(undefined) };
    const config = { getOrThrow: jest.fn().mockReturnValue(SECRET) };
    const service = new ProctoringService(prisma as never, audit as never, config as never);
    const recompute = jest.fn().mockResolvedValue(undefined);
    Object.assign(service, { recompute });

    const view = await service.registerSession(
      'tenant-1',
      { attemptId: 'attempt-1', deviceId: 'browser-new' } as never,
      principal as never,
      request,
    );

    expect(tx.examinationSecurityEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          eventType: 'MULTIPLE_SESSION',
          severity: 'CRITICAL',
          evidence: expect.objectContaining({ reason: 'new_device_registration' }),
        }),
      }),
    );
    expect(recompute).toHaveBeenCalledTimes(1);
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'proctoring.multiple_session' }),
    );
    expect(view.sessionToken).toBeTruthy();
  });
});
