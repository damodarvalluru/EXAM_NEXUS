import { BadRequestException, ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { PERMISSIONS } from '@examnexus/shared';
import { AuthService } from './auth.service';
import { AUDITOR_PERMISSIONS, permissionsForGlobalRole } from './principal.service';
import {
  STEP_UP_TTL_SECONDS,
  TokenService,
  freshStepUpAt,
  latestValidStepUp,
  stepUpSessionKey,
} from './token.service';

function fakeRedis() {
  const store = new Map<string, string>();
  return {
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
}

function authFixture(overrides: Record<string, unknown> = {}) {
  const user = {
    id: 'user-1',
    email: 'admin@example.invalid',
    username: null,
    status: 'ACTIVE',
    globalRole: 'SUPER_ADMIN',
    tenantId: null,
    passwordHash: 'password-hash',
    lockedUntil: null,
    failedLoginCount: 0,
    lastLoginIp: null,
    profile: null,
    mfaMethods: [],
    memberships: [],
    recoveryCodes: [],
    superAdminPin: {
      userId: 'user-1',
      pinHash: 'pin-hash',
      failedAttempts: 0,
      lockedUntil: null,
      rotationRequired: false,
    },
    ...overrides,
  };
  const tx = {
    user: {
      findFirst: jest.fn(async () => user),
      update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({ ...user, ...data })),
      count: jest.fn(async () => 0),
    },
    superAdminCredential: {
      update: jest.fn(async () => ({})),
      upsert: jest.fn(async () => ({})),
    },
    userIdentity: {
      findUnique: jest.fn(async () => null),
      upsert: jest.fn(async () => ({})),
    },
    organisation: { findFirst: jest.fn(async () => ({ id: 'tenant-1' })) },
    organisationMembership: {
      findFirst: jest.fn(async () => ({
        tenantId: 'tenant-1',
        department: { code: 'EVALUATION' },
      })),
    },
    auditLog: { create: jest.fn(async () => ({})) },
    securityAlert: { create: jest.fn(async () => ({})) },
    userRole: {
      findMany: jest.fn(async () => []),
      findFirst: jest.fn(async () => ({ id: 'role-assignment-1' })),
    },
  };
  const prisma = {
    withElevated: jest.fn(async (work: (transaction: unknown) => Promise<unknown>) => work(tx)),
  };
  const redis = fakeRedis();
  const crypto = {
    hashSecret: jest.fn(async () => 'hash'),
    verifySecret: jest.fn(async () => true),
    decrypt: jest.fn(() => 'secret'),
    sha256: jest.fn(() => 'sha'),
    safeEqual: jest.fn(() => true),
    randomToken: jest.fn(() => 'token'),
  };
  const tokens = {
    signAccess: jest.fn(() => 'access-token'),
    signChallenge: jest.fn(async () => 'challenge-token'),
    verifyChallenge: jest.fn(async () => ({ sub: 'user-1', tid: null, am: 'PASSWORD', jti: 'jti' })),
    readStepUpFromAccess: jest.fn(async () => null),
  };
  const rateLimit = {
    consume: jest.fn(async () => undefined),
    recordFailure: jest.fn(async () => 1),
    clearFailures: jest.fn(async () => undefined),
    clearUserFailures: jest.fn(async () => undefined),
  };
  const sessions = {
    create: jest.fn(async () => ({ session: { id: 'session-1' }, token: 'refresh-token' })),
    revokeAllForUser: jest.fn(async () => undefined),
    revokeForUser: jest.fn(async () => undefined),
  };
  const request = { ip: '127.0.0.1', header: jest.fn(() => undefined), principal: undefined };
  const firebaseTokens = {
    verify: jest.fn(async () => ({ sub: 'google-sub', email: 'admin@example.invalid' })),
  };
  const authEvents = { record: jest.fn(async () => undefined) };
  const service = new AuthService(
    prisma as never,
    redis as never,
    crypto as never,
    {} as never,
    tokens as never,
    sessions as never,
    rateLimit as never,
    { record: jest.fn(async () => undefined) } as never,
    authEvents as never,
    { get: jest.fn() } as never,
    firebaseTokens as never,
    { dispatch: jest.fn(async () => true) } as never,
  );
  return { service, user, tx, redis, crypto, tokens, rateLimit, sessions, request, firebaseTokens, authEvents };
}

const internals = (service: AuthService) =>
  service as unknown as {
    expireLock: (user: unknown) => Promise<{ status: string; lockedUntil: Date | null }>;
    isLocked: (user: unknown) => boolean;
  };

describe('MFA challenge replay protection', () => {
  it('consumes a challenge on first verification and rejects a second use', async () => {
    const redis = fakeRedis();
    const config = { getOrThrow: jest.fn(() => 'test-secret') } as unknown as ConfigService;
    const tokens = new TokenService(new JwtService({}), config, redis as never);

    const token = await tokens.signChallenge('user-1', 'PASSWORD', null);
    const payload = await tokens.verifyChallenge(token);

    expect(payload.sub).toBe('user-1');
    expect(redis.client.getdel).toHaveBeenCalledTimes(1);
    await expect(tokens.verifyChallenge(token)).rejects.toBeInstanceOf(UnauthorizedException);
    expect(redis.client.getdel).toHaveBeenCalledTimes(2);
  });
});

describe('global role permissions', () => {
  it('gives auditors read-only platform access and staff scoped management', () => {
    expect(permissionsForGlobalRole('SUPER_ADMIN')).toEqual(['*']);
    expect(permissionsForGlobalRole('AUDITOR')).toEqual(AUDITOR_PERMISSIONS);
    expect(permissionsForGlobalRole('AUDITOR')).not.toContain(PERMISSIONS.PLATFORM_USERS_MANAGE);
    expect(permissionsForGlobalRole('PLATFORM_STAFF')).toContain(PERMISSIONS.PLATFORM_ORGANISATIONS_MANAGE);
    expect(permissionsForGlobalRole('PLATFORM_STAFF')).not.toContain(PERMISSIONS.PLATFORM_CONFIGURATION_MANAGE);
  });
});

describe('step-up replay window', () => {
  const now = new Date().toISOString();

  it('accepts fresh proofs and rejects stale ones', () => {
    expect(freshStepUpAt(now)).toBe(now);
    expect(freshStepUpAt(null)).toBeNull();
    expect(freshStepUpAt(new Date(Date.now() - (STEP_UP_TTL_SECONDS + 1) * 1000).toISOString())).toBeNull();
    expect(latestValidStepUp(undefined, now)).toBe(now);
  });
});

describe('time-bounded failed-login lockout', () => {
  it('ignores deadlines that have passed and reactivates the account', async () => {
    const { service, tx, rateLimit } = authFixture({
      status: 'LOCKED',
      lockedUntil: new Date(Date.now() - 60_000),
      failedLoginCount: 5,
    });
    const lockedUser = await tx.user.findFirst();
    expect(internals(service).isLocked(lockedUser)).toBe(false);

    const restored = await internals(service).expireLock(lockedUser);
    expect(restored.status).toBe('ACTIVE');
    expect(restored.lockedUntil).toBeNull();
    expect(tx.user.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'ACTIVE', failedLoginCount: 0 }) }),
    );
    expect(rateLimit.clearUserFailures).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'user-1', email: 'admin@example.invalid' }),
    );
  });

  it('still locks while the deadline is in the future', async () => {
    const { service, tx } = authFixture({
      status: 'LOCKED',
      lockedUntil: new Date(Date.now() + 60_000),
    });
    expect(internals(service).isLocked(await tx.user.findFirst())).toBe(true);
  });
});

describe('step-up authorisation', () => {
  it('refuses step-up while the Super Admin PIN is locked', async () => {
    const { service, crypto, rateLimit, request } = authFixture({
      superAdminPin: {
        userId: 'user-1',
        pinHash: 'pin-hash',
        failedAttempts: 5,
        lockedUntil: new Date(Date.now() + 60_000),
        rotationRequired: false,
      },
    });
    await expect(
      service.stepUp({ pin: '0123456789ab' }, { userId: 'user-1', tenantId: null, sessionId: 'session-1', authMethod: 'PASSWORD' }, request as never),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(crypto.verifySecret).not.toHaveBeenCalled();
    expect(rateLimit.recordFailure).toHaveBeenCalled();
  });

  it('refuses step-up for an inactive account before checking the proof', async () => {
    const { service, crypto, request } = authFixture({ status: 'SUSPENDED' });
    await expect(
      service.stepUp({ password: 'correct-password' }, { userId: 'user-1', tenantId: null, sessionId: 'session-1', authMethod: 'PASSWORD' }, request as never),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(crypto.verifySecret).not.toHaveBeenCalled();
  });

  it('binds successful step-up proof to the session until its expiry', async () => {
    const { service, redis, tokens, request } = authFixture();
    const result = await service.stepUp(
      { password: 'correct-password' },
      { userId: 'user-1', tenantId: null, sessionId: 'session-1', authMethod: 'PASSWORD' },
      request as never,
    );
    expect(redis.client.set).toHaveBeenCalledWith(
      stepUpSessionKey('session-1'),
      result.stepUpVerifiedAt,
      'EX',
      STEP_UP_TTL_SECONDS,
    );
    expect(tokens.signAccess).toHaveBeenCalledWith(
      expect.objectContaining({ stepUpVerifiedAt: result.stepUpVerifiedAt }),
      STEP_UP_TTL_SECONDS,
    );
  });
});

describe('email verification', () => {
  it('cannot reactivate a suspended account', async () => {
    const { service, tx, redis } = authFixture({ status: 'SUSPENDED' });
    const config = { getOrThrow: jest.fn(() => 'test-secret') } as unknown as ConfigService;
    const crypto = { sha256: jest.fn(() => 'hashed-token') } as never;
    Object.assign(service, { config, crypto });
    redis.client.get.mockResolvedValueOnce(JSON.stringify({ userId: 'user-1', tenantId: null }));

    await expect(service.verifyEmail('token')).rejects.toBeInstanceOf(ForbiddenException);
    expect(tx.user.update).not.toHaveBeenCalled();
    expect(redis.client.del).not.toHaveBeenCalled();
  });

  it('activates an account that is pending verification', async () => {
    const { service, tx, redis } = authFixture({ status: 'PENDING_VERIFICATION' });
    const config = { getOrThrow: jest.fn(() => 'test-secret') } as unknown as ConfigService;
    const crypto = { sha256: jest.fn(() => 'hashed-token') } as never;
    Object.assign(service, { config, crypto });
    redis.client.get.mockResolvedValueOnce(JSON.stringify({ userId: 'user-1', tenantId: null }));

    await expect(service.verifyEmail('token')).resolves.toEqual({ verified: true });
    expect(tx.user.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'ACTIVE' }) }),
    );
    expect(redis.client.del).toHaveBeenCalledWith('emailverify:hashed-token');
  });
});

describe('dedicated Super Admin authentication', () => {
  it('accepts a password without any identifier or second secret', async () => {
    const { service, sessions, request } = authFixture();
    const outcome = await service.adminLogin({ secret: 'correct-password' }, request as never);
    expect(outcome.result).toEqual(expect.objectContaining({ status: 'AUTHENTICATED' }));
    expect(sessions.create).toHaveBeenCalledWith('user-1', null, 'PASSWORD', request, { transaction: false });
  });

  it('accepts the PIN in the same single-secret field', async () => {
    const { service, crypto, sessions, request } = authFixture();
    (crypto.verifySecret as jest.Mock).mockImplementation(async (hash: string) => hash === 'pin-hash');
    const outcome = await service.adminLogin({ secret: '071006' }, request as never);
    expect(outcome.result).toEqual(expect.objectContaining({ status: 'AUTHENTICATED' }));
    expect(sessions.create).toHaveBeenCalledWith('user-1', null, 'PIN', request, { transaction: false });
  });

  it('accepts the PIN through the dedicated digits-only pin field', async () => {
    const { service, crypto, sessions, request } = authFixture();
    (crypto.verifySecret as jest.Mock).mockImplementation(async (hash: string) => hash === 'pin-hash');
    const outcome = await service.adminLogin({ pin: '071006' }, request as never);
    expect(outcome.result).toEqual(expect.objectContaining({ status: 'AUTHENTICATED' }));
    expect(sessions.create).toHaveBeenCalledWith('user-1', null, 'PIN', request, { transaction: false });
  });

  it('accepts a password containing special characters through the password field', async () => {
    const { service, crypto, sessions, request } = authFixture();
    (crypto.verifySecret as jest.Mock).mockImplementation(async (hash: string) => hash === 'password-hash');
    const outcome = await service.adminLogin({ password: 'Damodarv@7106' }, request as never);
    expect(outcome.result).toEqual(expect.objectContaining({ status: 'AUTHENTICATED' }));
    expect(sessions.create).toHaveBeenCalledWith('user-1', null, 'PASSWORD', request, { transaction: false });
  });

  it('rejects a PIN that contains non-digit characters', async () => {
    const { service, sessions, request } = authFixture();
    await expect(service.adminLogin({ pin: '07a006' }, request as never)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(sessions.create).not.toHaveBeenCalled();
  });

  it('rejects an empty admin login payload', async () => {
    const { service, sessions, request } = authFixture();
    await expect(service.adminLogin({}, request as never)).rejects.toBeInstanceOf(BadRequestException);
    expect(sessions.create).not.toHaveBeenCalled();
  });

  it('rejects an invalid secret without creating a session', async () => {
    const { service, crypto, sessions, request } = authFixture();
    crypto.verifySecret.mockResolvedValue(false);
    await expect(service.adminLogin({ secret: 'wrong-secret' }, request as never)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(sessions.create).not.toHaveBeenCalled();
  });

  it('does not allow a Super Admin to obtain an organisation session', async () => {
    const { service, sessions, request } = authFixture();
    await expect(
      service.login({ identifier: 'admin@example.invalid', password: 'correct-password' }, request as never),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(sessions.create).not.toHaveBeenCalled();
  });

  it('hashes rotated credentials and revokes every existing session', async () => {
    const { service, tx, crypto, sessions, request } = authFixture();
    const principal = { userId: 'user-1', email: 'admin@example.invalid', globalRole: 'SUPER_ADMIN' };
    await expect(
      service.changeAdminCredentials(
        'user-1',
        { currentSecret: 'current-secret', newPassword: 'NewPassword123!', newPin: '123456' },
        principal as never,
        request as never,
      ),
    ).resolves.toEqual({ requiresRelogin: true });
    expect(crypto.hashSecret).toHaveBeenCalledWith('NewPassword123!');
    expect(crypto.hashSecret).toHaveBeenCalledWith('123456');
    expect(tx.superAdminCredential.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: 'user-1' } }),
    );
    expect(sessions.revokeAllForUser).toHaveBeenCalledWith('user-1');
  });

  it('rejects a new PIN that is not digits-only before writing anything', async () => {
    const { service, crypto, tx, request } = authFixture();
    const principal = { userId: 'user-1', email: 'admin@example.invalid', globalRole: 'SUPER_ADMIN' };
    // The constructor hashes a dummy secret once; ignore that baseline call.
    crypto.hashSecret.mockClear();
    await expect(
      service.changeAdminCredentials(
        'user-1',
        { currentSecret: 'current-secret', newPin: '12ab56' },
        principal as never,
        request as never,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(crypto.hashSecret).not.toHaveBeenCalled();
    expect(tx.superAdminCredential.upsert).not.toHaveBeenCalled();
  });

  it('refuses credential rotation for a non-Super Admin', async () => {
    const { service, sessions, request } = authFixture({ globalRole: 'ORG_ADMIN' });
    const principal = { userId: 'user-1', email: 'admin@example.invalid', globalRole: 'ORG_ADMIN' };
    await expect(
      service.changeAdminCredentials(
        'user-1',
        { currentSecret: 'current-secret', newPassword: 'NewPassword123!' },
        principal as never,
        request as never,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(sessions.revokeAllForUser).not.toHaveBeenCalled();
  });
});

describe('organisation login context', () => {
  const EMAIL = 'member@example.invalid';
  const context = {
    accountType: 'ORG_USER' as const,
    organisationSlug: 'exam-academy',
    roleName: 'EVALUATOR',
    departmentCode: 'EVALUATION',
  };

  function organisationUser() {
    return authFixture({
      globalRole: null,
      tenantId: 'tenant-1',
      email: EMAIL,
      memberships: [{ tenantId: 'tenant-1', status: 'ACTIVE', isPrimary: true }],
    });
  }

  it('authenticates an active user only with matching organisation, department and assigned role', async () => {
    const { service, sessions } = organisationUser();
    const outcome = await service.login(
      { identifier: EMAIL, password: 'valid-password', ...context },
      {} as never,
    );

    expect(outcome.result).toEqual(expect.objectContaining({ status: 'AUTHENTICATED' }));
    expect(sessions.create).toHaveBeenCalledWith(
      'user-1',
      'tenant-1',
      'PASSWORD',
      expect.anything(),
      { transaction: false },
    );
  });

  it('rejects a mismatched department before creating a session', async () => {
    const { service, sessions } = organisationUser();

    await expect(service.login(
      { identifier: EMAIL, password: 'valid-password', ...context, departmentCode: 'MANAGEMENT' },
      {} as never,
    )).rejects.toBeInstanceOf(UnauthorizedException);
    expect(sessions.create).not.toHaveBeenCalled();
  });
});

describe('Google organisation sign-in', () => {
  const EMAIL = 'member@example.invalid';

  function googleFixture(overrides: Record<string, unknown> = {}) {
    const fixture = authFixture({
      globalRole: null,
      tenantId: 'tenant-1',
      email: EMAIL,
      emailVerifiedAt: null,
      memberships: [{ tenantId: 'tenant-1', status: 'ACTIVE' }],
      ...overrides,
    });
    fixture.firebaseTokens.verify.mockResolvedValue({ sub: 'google-sub', email: EMAIL });
    return fixture;
  }

  it('links a verified email to an existing non-platform user and issues a GOOGLE session', async () => {
    const { service, tx, sessions, request, authEvents } = googleFixture();
    const outcome = await service.firebaseLogin({ idToken: 'id-token-never-logged' }, request as never);

    expect(outcome.result).toEqual(expect.objectContaining({ status: 'AUTHENTICATED' }));
    expect(sessions.create).toHaveBeenCalledWith('user-1', 'tenant-1', 'GOOGLE', request, { transaction: false });
    expect(tx.userIdentity.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { provider_providerUserId: { provider: 'GOOGLE', providerUserId: 'google-sub' } },
        create: expect.objectContaining({
          provider: 'GOOGLE',
          providerUserId: 'google-sub',
          email: EMAIL,
          lastUsedAt: expect.any(Date),
        }),
        update: expect.objectContaining({ lastUsedAt: expect.any(Date) }),
      }),
    );
    expect(tx.user.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ emailVerifiedAt: expect.any(Date) }) }),
    );
    expect(authEvents.record).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'GOOGLE',
        outcome: 'SUCCESS',
        metadata: expect.objectContaining({ linkedBy: 'verified_email' }),
      }),
    );
    expect(JSON.stringify(authEvents.record.mock.calls)).not.toContain('id-token-never-logged');
  });

  it('prefers an existing provider identity even when its email differs', async () => {
    const { service, tx, sessions, request, firebaseTokens } = googleFixture({
      email: 'other@example.invalid',
    });
    (tx.userIdentity.findUnique as jest.Mock).mockResolvedValueOnce({
      userId: 'user-1',
      providerUserId: 'google-sub',
    });
    firebaseTokens.verify.mockResolvedValueOnce({ sub: 'google-sub', email: 'changed@example.invalid' });

    const outcome = await service.firebaseLogin({ idToken: 'token' }, request as never);
    expect(outcome.result).toEqual(expect.objectContaining({ status: 'AUTHENTICATED' }));
    expect(sessions.create).toHaveBeenCalledWith('user-1', 'tenant-1', 'GOOGLE', request, { transaction: false });
  });

  it('does not create a user when no email matches', async () => {
    const { service, tx, sessions, request, firebaseTokens } = googleFixture();
    firebaseTokens.verify.mockResolvedValueOnce({ sub: 'new-sub', email: 'unknown@example.invalid' });
    const findUser = tx.user.findFirst as jest.Mock;
    const original = findUser.getMockImplementation();
    findUser.mockImplementation(async (args: { where: { email?: string } }) =>
      args.where.email === EMAIL ? original?.(args) : null,
    );

    await expect(service.firebaseLogin({ idToken: 'token' }, request as never)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(tx.userIdentity.upsert).not.toHaveBeenCalled();
    expect(sessions.create).not.toHaveBeenCalled();
  });

  it.each(['SUPER_ADMIN', 'PLATFORM_STAFF', 'AUDITOR'])(
    'refuses platform accounts (%s) even with a valid Google token',
    async (globalRole) => {
      const { service, tx, sessions, request, authEvents } = googleFixture({ globalRole });
      await expect(service.firebaseLogin({ idToken: 'token' }, request as never)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expect(tx.userIdentity.upsert).not.toHaveBeenCalled();
      expect(sessions.create).not.toHaveBeenCalled();
      expect(authEvents.record).toHaveBeenCalledWith(
        expect.objectContaining({ method: 'GOOGLE', outcome: 'FAILURE' }),
      );
    },
  );

  it('does not re-link an account already bound to another Google identity', async () => {
    const { service, tx, sessions, request } = googleFixture();
    (tx.userIdentity.findUnique as jest.Mock).mockImplementation(async () => ({
      userId: 'user-1',
      providerUserId: 'other-sub',
    }));

    await expect(service.firebaseLogin({ idToken: 'token' }, request as never)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(tx.userIdentity.upsert).not.toHaveBeenCalled();
    expect(sessions.create).not.toHaveBeenCalled();
  });

  it('refuses access without an approved membership', async () => {
    const { service, sessions, request, tx } = googleFixture();
    (tx.organisation.findFirst as jest.Mock).mockResolvedValueOnce(null);

    await expect(service.firebaseLogin({ idToken: 'token' }, request as never)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(tx.userIdentity.upsert).not.toHaveBeenCalled();
    expect(sessions.create).not.toHaveBeenCalled();
  });

  it('returns an MFA challenge for Google login when TOTP is enrolled', async () => {
    const { service, tokens, request, sessions } = googleFixture({
      mfaMethods: [{ enabled: true, type: 'TOTP', secretEncrypted: 'secret' }],
    });
    const outcome = await service.firebaseLogin({ idToken: 'token' }, request as never);

    expect(outcome.result).toEqual(expect.objectContaining({ status: 'MFA_REQUIRED' }));
    expect(tokens.signChallenge).toHaveBeenCalledWith('user-1', 'GOOGLE', 'tenant-1');
    expect(sessions.create).not.toHaveBeenCalled();
  });

  it('records a FAILURE event and issues no session when verification fails', async () => {
    const { service, sessions, request, authEvents, firebaseTokens } = googleFixture();
    firebaseTokens.verify.mockRejectedValueOnce(new UnauthorizedException('bad token'));

    await expect(service.firebaseLogin({ idToken: 'bad-token' }, request as never)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(sessions.create).not.toHaveBeenCalled();
    expect(authEvents.record).toHaveBeenCalledWith(
      expect.objectContaining({ method: 'GOOGLE', outcome: 'FAILURE' }),
    );
  });
});

describe('public account recovery and verification rate limits', () => {
  it('throttles email password-reset requests by identity and IP', async () => {
    const { service, rateLimit, request } = authFixture();
    await service.requestPasswordReset('admin@example.invalid', request as never);

    expect(rateLimit.consume).toHaveBeenCalledWith('password-forgot-request', expect.stringContaining('127.0.0.1:'), 5, 900);
    expect(rateLimit.consume).toHaveBeenCalledWith('password-forgot-ip', '127.0.0.1', 30, 900);
  });

  it('throttles token redemption, email verification and phone OTP checks', async () => {
    const { service, rateLimit, redis, request } = authFixture();
    Object.assign(service, { crypto: { sha256: jest.fn(() => 'hashed-token') } });
    redis.client.get.mockResolvedValue(null);

    await expect(service.resetPassword('token', 'new-password', request as never)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.verifyEmail('token', request as never)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.verifyPhone('user-1', '12345', request as never)).rejects.toBeInstanceOf(ForbiddenException);
    await service.requestPhoneOtp('user-1', request as never);

    expect(rateLimit.consume).toHaveBeenCalledWith('password-reset-redeem', '127.0.0.1:hashed-token', 10, 300);
    expect(rateLimit.consume).toHaveBeenCalledWith('email-verify', '127.0.0.1:hashed-token', 10, 300);
    expect(rateLimit.consume).toHaveBeenCalledWith('phone-otp-request', '127.0.0.1:user-1', 5, 900);
    expect(rateLimit.consume).toHaveBeenCalledWith('phone-otp-verify', '127.0.0.1:user-1', 8, 300);
  });
});
