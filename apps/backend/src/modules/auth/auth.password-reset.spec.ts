import { createHash } from 'node:crypto';
import { AuthService } from './auth.service';

const MOBILE = '+15551234567';
const MISMATCH_MESSAGE = 'Please enter the mobile number used during registration.';

const sha = (value: string): string => createHash('sha256').update(value).digest('hex');

interface FixtureOptions {
  profilePhone?: string | null;
  candidate?: { userId: string | null; phone: string | null } | null;
  organisation?: { id: string; contactPhone: string | null; isPrimary?: boolean } | null;
  userOverrides?: Record<string, unknown>;
  delivered?: boolean;
  environment?: string;
  /** Exercises the digits-only SQL lookup rather than the typed fallback. */
  useRaw?: boolean;
}

function passwordResetFixture(options: FixtureOptions = {}) {
  const user = {
    id: 'user-1',
    email: 'user@example.invalid',
    username: null,
    tenantId: 'tenant-1',
    globalRole: null,
    status: 'ACTIVE',
    passwordHash: 'old-hash',
    lockedUntil: null,
    failedLoginCount: 0,
    profile: {
      userId: 'user-1',
      firstName: 'Test',
      lastName: 'User',
      phone: options.profilePhone === undefined ? MOBILE : options.profilePhone,
    },
    mfaMethods: [],
    memberships: [{ tenantId: 'tenant-1', status: 'ACTIVE', isPrimary: true }],
    recoveryCodes: [],
    superAdminPin: null,
    ...options.userOverrides,
  };
  const tx = {
    user: {
      findFirst: jest.fn(async () => user),
      findMany: jest.fn(async () => (user.profile?.phone ? [user] : [])),
      update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({ ...user, ...data })),
    },
    candidate: {
      findMany: jest.fn(async () => (options.candidate ? [options.candidate] : [])),
    },
    organisation: {
      findMany: jest.fn(async () => (options.organisation ? [options.organisation] : [])),
    },
    organisationMembership: {
      findMany: jest.fn(async () =>
        options.organisation?.isPrimary === false
          ? []
          : [{ userId: user.id, tenantId: options.organisation?.id ?? 'tenant-1' }],
      ),
    },
    notification: {
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({
        id: 'notification-1',
        tenantId: user.tenantId,
        channel: 'SMS',
        templateKey: 'auth.password_reset.otp',
        recipient: String(data.recipient ?? MOBILE),
        subject: null,
        body: String(data.body ?? 'code'),
        status: 'PENDING',
      })),
    },
  };
  if (options.useRaw) {
    const results = [
      user.profile?.phone ? [{ userId: user.id, phone: user.profile.phone }] : [],
      options.candidate?.userId ? [{ userId: options.candidate.userId, phone: options.candidate.phone }] : [],
      options.organisation ? [{ id: options.organisation.id, contactPhone: options.organisation.contactPhone }] : [],
    ];
    let call = 0;
    (tx as unknown as { $queryRaw: jest.Mock }).$queryRaw = jest.fn(async () => results[call++] ?? []);
  }
  const prisma = {
    withElevated: jest.fn(async (work: (transaction: unknown) => Promise<unknown>) => work(tx)),
  };
  const store = new Map<string, string>();
  const redis = {
    store,
    client: {
      set: jest.fn(async (key: string, value: string) => {
        store.set(key, value);
        return 'OK';
      }),
      get: jest.fn(async (key: string) => store.get(key) ?? null),
      getdel: jest.fn(async (key: string) => {
        const value = store.get(key) ?? null;
        store.delete(key);
        return value;
      }),
      del: jest.fn(async (key: string) => {
        store.delete(key);
        return 1;
      }),
      incr: jest.fn(async () => 1),
      expire: jest.fn(async () => 1),
    },
  };
  let tokenCounter = 0;
  const crypto = {
    hashSecret: jest.fn(async () => 'new-hash'),
    verifySecret: jest.fn(async () => true),
    sha256: jest.fn((value: string) => sha(value)),
    safeEqual: jest.fn((left: string, right: string) => left === right),
    randomToken: jest.fn(() => `ticket-${++tokenCounter}`),
  };
  const rateLimit = {
    consume: jest.fn(async () => undefined),
    recordFailure: jest.fn(async () => 1),
    clearFailures: jest.fn(async () => undefined),
    clearUserFailures: jest.fn(async () => undefined),
  };
  const sessions = { revokeAllForUser: jest.fn(async () => undefined) };
  const audit = { record: jest.fn(async () => undefined) };
  const notifications = { dispatch: jest.fn(async () => options.delivered !== false) };
  const config = { get: jest.fn(() => options.environment ?? 'test') };
  const service = new AuthService(
    prisma as never,
    redis as never,
    crypto as never,
    {} as never,
    {} as never,
    sessions as never,
    rateLimit as never,
    audit as never,
    { record: jest.fn(async () => undefined) } as never,
    config as never,
    {} as never,
    notifications as never,
  );
  const request = {
    ip: '127.0.0.1',
    header: jest.fn(() => undefined),
    requestId: 'req-1',
  } as never;
  return { service, user, tx, redis, crypto, rateLimit, sessions, audit, notifications, request };
}

async function completeReset(fixture: ReturnType<typeof passwordResetFixture>, mobile = MOBILE) {
  const issued = await fixture.service.requestMobilePasswordReset(mobile, fixture.request);
  const verified = await fixture.service.verifyMobilePasswordReset(mobile, issued.code!, fixture.request);
  const result = await fixture.service.confirmMobilePasswordReset(
    mobile,
    verified.ticket,
    'a-very-new-password',
    fixture.request,
  );
  return { issued, verified, result };
}

describe('mobile-number password reset', () => {
  it('rejects an unregistered number with the exact registration message', async () => {
    const fixture = passwordResetFixture();
    await expect(
      fixture.service.requestMobilePasswordReset('+15559999999', fixture.request),
    ).rejects.toThrow(MISMATCH_MESSAGE);
    expect(fixture.audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'auth.password_reset.requested', outcome: 'FAILURE' }),
    );
    expect(fixture.notifications.dispatch).not.toHaveBeenCalled();
  });

  it('rejects malformed numbers with the same message and does not leak accounts', async () => {
    const fixture = passwordResetFixture();
    await expect(
      fixture.service.requestMobilePasswordReset('not-a-number', fixture.request),
    ).rejects.toThrow(MISMATCH_MESSAGE);
    expect(fixture.tx.user.findMany).not.toHaveBeenCalled();
  });

  it('sends an OTP through the SMS notification pipeline and stores only its hash', async () => {
    const fixture = passwordResetFixture();
    const issued = await fixture.service.requestMobilePasswordReset('+1 (555) 123-4567', fixture.request);

    expect(issued.code).toMatch(/^\d{5}$/);
    expect(issued.expiresIn).toBe(600);
    expect(fixture.notifications.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({ channel: 'SMS', recipient: MOBILE }),
      fixture.request,
    );
    const createdBody = (fixture.tx.notification.create as jest.Mock).mock.calls[0][0].data.body as string;
    const dispatchedBody = (fixture.notifications.dispatch as jest.Mock).mock.calls[0][0].body as string;
    expect(createdBody).not.toContain(issued.code!);
    expect(dispatchedBody).toContain(issued.code!);
    const otpKey = `pwdreset:otp:${sha(MOBILE)}`;
    const stored = JSON.parse(fixture.redis.store.get(otpKey)!) as {
      userId: string;
      codeHash: string;
      expiresAt: string;
    };
    expect(stored.userId).toBe('user-1');
    expect(stored.codeHash).toBe(sha(`${issued.code}:user-1:${sha(MOBILE)}`));
    expect(JSON.stringify(stored)).not.toContain(issued.code!);
    expect(Date.parse(stored.expiresAt)).toBeGreaterThan(Date.now());
    expect(fixture.audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'auth.password_reset.requested', outcome: 'SUCCESS' }),
    );
  });

  it('rejects incorrect OTPs, accepts the correct one once, then issues a ticket', async () => {
    const fixture = passwordResetFixture();
    const issued = await fixture.service.requestMobilePasswordReset(MOBILE, fixture.request);
    const wrongCode = issued.code === '00000' ? '11111' : '00000';

    await expect(
      fixture.service.verifyMobilePasswordReset(MOBILE, wrongCode, fixture.request),
    ).rejects.toThrow('Invalid or expired OTP');
    expect(fixture.rateLimit.recordFailure).toHaveBeenCalledWith(
      'password-reset-otp',
      sha(MOBILE),
      900,
    );

    const verified = await fixture.service.verifyMobilePasswordReset(MOBILE, issued.code!, fixture.request);
    expect(verified.ticket).toBeTruthy();
    expect(verified.expiresIn).toBe(300);
    expect(fixture.redis.store.has(`pwdreset:otp:${sha(MOBILE)}`)).toBe(false);
    expect(fixture.audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'auth.password_reset.otp_verified', outcome: 'SUCCESS' }),
    );
    await expect(
      fixture.service.verifyMobilePasswordReset(MOBILE, issued.code!, fixture.request),
    ).rejects.toThrow('Invalid or expired OTP');
  });

  it('rejects expired OTPs even when the Redis key is still present', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-01-01T00:00:00Z'));
    try {
      const fixture = passwordResetFixture();
      const issued = await fixture.service.requestMobilePasswordReset(MOBILE, fixture.request);
      jest.setSystemTime(new Date('2026-01-01T00:11:00Z'));

      await expect(
        fixture.service.verifyMobilePasswordReset(MOBILE, issued.code!, fixture.request),
      ).rejects.toThrow(/expired/);
      expect(fixture.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({ newValues: expect.objectContaining({ reason: 'otp_expired' }) }),
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('enforces a resend cooldown and allows a new code after it elapses', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-01-01T00:00:00Z'));
    try {
      const fixture = passwordResetFixture();
      await fixture.service.requestMobilePasswordReset(MOBILE, fixture.request);
      await expect(
        fixture.service.requestMobilePasswordReset(MOBILE, fixture.request),
      ).rejects.toThrow('Please wait before requesting another code.');
      // 1 SMS + 1 EMAIL dispatch for the initial request
      expect(fixture.notifications.dispatch).toHaveBeenCalledTimes(2);

      jest.setSystemTime(new Date('2026-01-01T00:01:01Z'));
      await fixture.service.requestMobilePasswordReset(MOBILE, fixture.request);
      // 1 SMS + 1 EMAIL dispatch for the resent request
      expect(fixture.notifications.dispatch).toHaveBeenCalledTimes(4);
    } finally {
      jest.useRealTimers();
    }
  });

  it('clears stale OTP failures when a fresh code is sent', async () => {
    const fixture = passwordResetFixture();
    const first = await fixture.service.requestMobilePasswordReset(MOBILE, fixture.request);
    const wrongCode = first.code === '000000' ? '111111' : '000000';
    await expect(
      fixture.service.verifyMobilePasswordReset(MOBILE, wrongCode, fixture.request),
    ).rejects.toThrow('Invalid or expired OTP');

    fixture.redis.store.delete(`pwdreset:otp:cooldown:${sha(MOBILE)}`);
    (fixture.rateLimit.recordFailure as jest.Mock).mockResolvedValue(1);
    const renewed = await fixture.service.requestMobilePasswordReset(MOBILE, fixture.request);
    expect(fixture.rateLimit.clearFailures).toHaveBeenCalledWith('password-reset-otp', sha(MOBILE));

    await expect(
      fixture.service.verifyMobilePasswordReset(MOBILE, wrongCode, fixture.request),
    ).rejects.toThrow('Invalid or expired OTP');
    expect(fixture.redis.store.has(`pwdreset:otp:${sha(MOBILE)}`)).toBe(true);
    await expect(
      fixture.service.verifyMobilePasswordReset(MOBILE, renewed.code!, fixture.request),
    ).resolves.toEqual({ ticket: expect.any(String), expiresIn: 300 });
  });

  it('applies shared rate limits to OTP requests, verification and confirmation', async () => {
    const fixture = passwordResetFixture();
    const issued = await fixture.service.requestMobilePasswordReset(MOBILE, fixture.request);
    expect(fixture.rateLimit.consume).toHaveBeenCalledWith(
      'password-reset-request',
      expect.stringContaining(sha(MOBILE)),
      5,
      900,
    );
    expect(fixture.rateLimit.consume).toHaveBeenCalledWith('password-reset-ip', '127.0.0.1', 30, 900);
    // A per-number cap also protects against an attacker rotating source IPs.
    expect(fixture.rateLimit.consume).toHaveBeenCalledWith(
      'password-reset-mobile',
      sha(MOBILE),
      5,
      900,
    );
    await fixture.service.verifyMobilePasswordReset(MOBILE, issued.code!, fixture.request);
    expect(fixture.rateLimit.consume).toHaveBeenCalledWith(
      'password-reset-verify',
      expect.stringContaining(sha(MOBILE)),
      10,
      300,
    );

    // A fresh OTP is needed because the first one was consumed above.
    fixture.redis.store.delete(`pwdreset:otp:cooldown:${sha(MOBILE)}`);
    const renewed = await fixture.service.requestMobilePasswordReset(MOBILE, fixture.request);
    const verified = await fixture.service.verifyMobilePasswordReset(MOBILE, renewed.code!, fixture.request);
    await fixture.service.confirmMobilePasswordReset(
      MOBILE,
      verified.ticket,
      'a-very-new-password',
      fixture.request,
    );
    expect(fixture.rateLimit.consume).toHaveBeenCalledWith(
      'password-reset-confirm',
      expect.stringContaining(sha(MOBILE)),
      10,
      300,
    );
  });

  it('never accepts a password change without a valid OTP-issued ticket', async () => {
    const fixture = passwordResetFixture();
    await expect(
      fixture.service.confirmMobilePasswordReset(MOBILE, 'forged-ticket', 'a-very-new-password', fixture.request),
    ).rejects.toThrow('Reset link is invalid or expired');
    expect(fixture.tx.user.update).not.toHaveBeenCalled();
    expect(fixture.sessions.revokeAllForUser).not.toHaveBeenCalled();

    const issued = await fixture.service.requestMobilePasswordReset(MOBILE, fixture.request);
    const verified = await fixture.service.verifyMobilePasswordReset(MOBILE, issued.code!, fixture.request);
    await fixture.service.confirmMobilePasswordReset(MOBILE, verified.ticket, 'a-very-new-password', fixture.request);
    expect(fixture.tx.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'user-1' },
        data: expect.objectContaining({ passwordHash: 'new-hash' }),
      }),
    );
    expect(fixture.sessions.revokeAllForUser).toHaveBeenCalledWith('user-1');
    await expect(
      fixture.service.confirmMobilePasswordReset(MOBILE, verified.ticket, 'a-very-new-password', fixture.request),
    ).rejects.toThrow('Reset link is invalid or expired');
  });

  it('rejects a ticket that was issued for a different mobile number', async () => {
    const fixture = passwordResetFixture();
    const issued = await fixture.service.requestMobilePasswordReset(MOBILE, fixture.request);
    const verified = await fixture.service.verifyMobilePasswordReset(MOBILE, issued.code!, fixture.request);

    await expect(
      fixture.service.confirmMobilePasswordReset('+15550000000', verified.ticket, 'a-very-new-password', fixture.request),
    ).rejects.toThrow('Reset link is invalid or expired');
    expect(fixture.tx.user.update).not.toHaveBeenCalled();
  });

  it('fails closed in production when SMS delivery is unavailable', async () => {
    const fixture = passwordResetFixture({ delivered: false, environment: 'production' });
    await expect(
      fixture.service.requestMobilePasswordReset(MOBILE, fixture.request),
    ).rejects.toThrow(/Unable to send/);
    const otpKey = `pwdreset:otp:${sha(MOBILE)}`;
    expect(fixture.redis.store.has(otpKey)).toBe(false);
  });

  it('supports repeated resets for the same user without consuming a quota', async () => {
    const fixture = passwordResetFixture();
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const cooldownKey = `pwdreset:otp:cooldown:${sha(MOBILE)}`;
      fixture.redis.store.delete(cooldownKey);
      const outcome = await completeReset(fixture);
      expect(outcome.result).toEqual({ success: true });
    }
    // The constructor also hashes one dummy secret to equalise unknown-user cost.
    expect(fixture.crypto.hashSecret).toHaveBeenCalledTimes(4);
    expect(fixture.tx.user.update).toHaveBeenCalledTimes(3);
  });

  it.each([
    { role: 'SUPER_ADMIN', tenantId: null },
    { role: 'PLATFORM_STAFF', tenantId: null },
    { role: 'AUDITOR', tenantId: null },
    { role: 'ORG_ADMIN', tenantId: 'tenant-1' },
    { role: 'EXAM_ADMIN', tenantId: 'tenant-1' },
    { role: 'INVIGILATOR', tenantId: 'tenant-1' },
    { role: 'EXAMINER', tenantId: 'tenant-1' },
    { role: 'EVALUATOR', tenantId: 'tenant-1' },
    { role: 'STAFF', tenantId: 'tenant-1' },
    { role: 'CANDIDATE', tenantId: 'tenant-1' },
  ])('resets the password for a $role account registered on the profile', async ({ role, tenantId }) => {
    const fixture = passwordResetFixture({
      userOverrides: { globalRole: role, tenantId },
    });
    const outcome = await completeReset(fixture);
    expect(outcome.result).toEqual({ success: true });
    expect(fixture.tx.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'user-1' },
        data: expect.objectContaining({ passwordHash: 'new-hash' }),
      }),
    );
  });

  it('resets a candidate account whose number is on the linked candidate record', async () => {
    const fixture = passwordResetFixture({
      profilePhone: null,
      userOverrides: { tenantId: 'tenant-1' },
      candidate: { userId: 'user-1', phone: '+1 555 123 4567' },
    });
    const outcome = await completeReset(fixture);
    expect(outcome.result).toEqual({ success: true });
    expect(fixture.tx.user.update).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'user-1' } }));
  });

  it('resets the primary organisation administrator using the registration contact number', async () => {
    const fixture = passwordResetFixture({
      profilePhone: null,
      userOverrides: { tenantId: 'tenant-1', globalRole: 'ORG_ADMIN' },
      organisation: { id: 'tenant-1', contactPhone: '+15551234567' },
    });
    const outcome = await completeReset(fixture);
    expect(outcome.result).toEqual({ success: true });
  });

  it('does not use an organisation contact number for non-primary members', async () => {
    const fixture = passwordResetFixture({
      profilePhone: null,
      organisation: { id: 'tenant-1', contactPhone: MOBILE, isPrimary: false },
    });
    await expect(
      fixture.service.requestMobilePasswordReset(MOBILE, fixture.request),
    ).rejects.toThrow(MISMATCH_MESSAGE);
  });

  it('does not reactivate suspended or organisation-restricted accounts', async () => {
    const fixture = passwordResetFixture({
      userOverrides: { status: 'SUSPENDED', tenantId: 'tenant-1', globalRole: 'ORG_ADMIN' },
      organisation: { id: 'tenant-1', contactPhone: MOBILE },
    });
    const outcome = await completeReset(fixture);
    expect(outcome.result).toEqual({ success: true });
    const update = (fixture.tx.user.update as jest.Mock).mock.calls[0][0] as { data: Record<string, unknown> };
    expect(update.data).not.toHaveProperty('status');
    expect(update.data).not.toHaveProperty('lockedUntil');
    expect(fixture.audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'auth.password_reset.completed', outcome: 'SUCCESS' }),
    );
  });

  it('combines a selected country code with a local number before matching', async () => {
    const fixture = passwordResetFixture({ profilePhone: '+91 99129 88310', useRaw: true });
    const issued = await fixture.service.requestMobilePasswordReset('99129 88310', fixture.request, '+91');

    expect(issued.code).toMatch(/^\d{5}$/);
    expect(fixture.notifications.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({ channel: 'SMS', recipient: '+919912988310' }),
      fixture.request,
    );
    const stored = JSON.parse(fixture.redis.store.get(`pwdreset:otp:${sha('+919912988310')}`)!) as {
      userId: string;
    };
    expect(stored.userId).toBe('user-1');
  });

  it('matches legacy stored values containing spaces through the SQL lookup', async () => {
    const fixture = passwordResetFixture({ profilePhone: '+1 (555) 123-4567', useRaw: true });
    const issued = await fixture.service.requestMobilePasswordReset('+1 555 123 4567', fixture.request);

    expect(issued.code).toMatch(/^\d{5}$/);
    expect((fixture.tx as unknown as { $queryRaw: jest.Mock }).$queryRaw).toHaveBeenCalledTimes(3);
    expect(fixture.notifications.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({ recipient: '+15551234567' }),
      fixture.request,
    );
  });

  it('rejects unknown country codes and numbers that do not name the registered subscriber', async () => {
    const malformed = passwordResetFixture({ useRaw: true });
    await expect(
      malformed.service.requestMobilePasswordReset('+999123456789', malformed.request),
    ).rejects.toThrow(MISMATCH_MESSAGE);
    expect(malformed.notifications.dispatch).not.toHaveBeenCalled();

    const mismatch = passwordResetFixture({ profilePhone: '+15551234567', useRaw: true });
    await expect(
      mismatch.service.requestMobilePasswordReset('+15551234568', mismatch.request),
    ).rejects.toThrow(MISMATCH_MESSAGE);
    expect(mismatch.notifications.dispatch).not.toHaveBeenCalled();
  });

  it('does not match another subscriber merely because both share a calling code', async () => {
    const fixture = passwordResetFixture({ profilePhone: '555 123 4567' });
    await expect(
      fixture.service.requestMobilePasswordReset('+15551234568', fixture.request),
    ).rejects.toThrow(MISMATCH_MESSAGE);
    expect(fixture.notifications.dispatch).not.toHaveBeenCalled();
  });

  it('matches an ISO region code combined with a local number and dispatches to E.164', async () => {
    const fixture = passwordResetFixture({ profilePhone: '+91 99129 88310', useRaw: true });
    const issued = await fixture.service.requestMobilePasswordReset('99129 88310', fixture.request, 'IN');

    expect(issued.code).toMatch(/^\d{5}$/);
    expect(fixture.notifications.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({ channel: 'SMS', recipient: '+919912988310' }),
      fixture.request,
    );
    expect(fixture.redis.store.has(`pwdreset:otp:${sha('+919912988310')}`)).toBe(true);
  });

  it('expires the reset ticket five minutes after OTP verification', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-01-01T00:00:00Z'));
    try {
      const fixture = passwordResetFixture();
      const issued = await fixture.service.requestMobilePasswordReset(MOBILE, fixture.request);
      const verified = await fixture.service.verifyMobilePasswordReset(MOBILE, issued.code!, fixture.request);

      jest.setSystemTime(new Date('2026-01-01T00:05:01Z'));
      await expect(
        fixture.service.confirmMobilePasswordReset(
          MOBILE,
          verified.ticket,
          'a-very-new-password',
          fixture.request,
        ),
      ).rejects.toThrow('Reset link is invalid or expired');
      expect(fixture.tx.user.update).not.toHaveBeenCalled();
      expect(fixture.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'auth.password_reset.completed',
          outcome: 'FAILURE',
          newValues: { reason: 'invalid_or_expired_ticket' },
        }),
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not email a dead OTP when SMS delivery fails and clears Redis OTP state', async () => {
    const fixture = passwordResetFixture({ delivered: false });
    await expect(
      fixture.service.requestMobilePasswordReset(MOBILE, fixture.request),
    ).rejects.toThrow(/Unable to send the verification code by SMS/);
    expect(fixture.notifications.dispatch).toHaveBeenCalledTimes(1);
    expect(fixture.notifications.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({ channel: 'SMS', recipient: MOBILE }),
      fixture.request,
    );
    expect(fixture.redis.store.has(`pwdreset:otp:${sha(MOBILE)}`)).toBe(false);
    expect(fixture.redis.store.has(`pwdreset:otp:cooldown:${sha(MOBILE)}`)).toBe(false);
  });

  it('rejects ineligible BLACKLISTED, DISABLED, or RESTRICTED accounts before sending mobile OTP', async () => {
    for (const status of ['BLACKLISTED', 'DISABLED', 'RESTRICTED']) {
      const fixture = passwordResetFixture({ userOverrides: { status } });
      await expect(
        fixture.service.requestMobilePasswordReset(MOBILE, fixture.request),
      ).rejects.toThrow(/not currently eligible/i);
      expect(fixture.notifications.dispatch).not.toHaveBeenCalled();
    }
  });

  it('validates email format and account eligibility before initiating forgot-password email flow', async () => {
    const fixture = passwordResetFixture();
    await expect(
      fixture.service.requestPasswordReset('not-an-email', fixture.request),
    ).rejects.toThrow(/valid registered email/i);
    expect(fixture.notifications.dispatch).not.toHaveBeenCalled();

    const blocked = passwordResetFixture({ userOverrides: { status: 'DISABLED' } });
    const res = await blocked.service.requestPasswordReset('user@example.invalid', blocked.request);
    expect(res.message).toBe('If the account exists, a reset link has been issued.');
    expect(blocked.notifications.dispatch).not.toHaveBeenCalled();
    expect(blocked.audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'auth.password_forgot.blocked', outcome: 'DENIED' }),
    );
  });
});
