import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomInt, randomUUID } from 'node:crypto';
import type { Request } from 'express';
import { Prisma } from '@prisma/client';
import {
  ERROR_CODES,
  isValidPin,
  type AuthMethod,
  type LoginResult,
  type MfaEnrollment,
  type RecoveryCodesResult,
  type StepUpResult,
  type UserView,
} from '@examnexus/shared';
import { PrismaService } from '../../database/prisma.service';
import { RedisService } from '../../database/redis.service';
import { CryptoService } from '../../common/crypto/crypto.service';
import { TotpService } from '../../common/crypto/totp.service';
import { AuditService } from '../../common/services/audit.service';
import { AuthEventService } from '../../common/services/auth-event.service';
import { RateLimitService } from '../../common/services/rate-limit.service';
import { NotificationDispatchService } from '../../common/services/notification-dispatch.service';
import { getStorageAdapter } from '../../common/storage/storage.factory';
import { decodeProfileImage, profileImageMimeType } from '../../common/storage/profile-image';
import type { ProfileImageUploadDto } from '../../common/dto/profile-image.dto';
import { mobileNumberMatches, normaliseMobileNumber } from '../../common/utils/phone';
import type { RequestWithContext } from '../../common/middleware/request-context.middleware';
import { SessionService } from './session.service';
import {
  ACCESS_TOKEN_TTL_SECONDS,
  STEP_UP_TTL_SECONDS,
  TokenService,
  latestValidStepUp,
  stepUpSessionKey,
} from './token.service';
import { permissionsForGlobalRole } from './principal.service';
import { FirebaseTokenService, type VerifiedFirebaseToken } from './firebase-token.service';
import { normalizeStudentLoginConfig } from '../examinations/result-config';
import type {
  AdminLoginDto,
  ChangeAdminCredentialsDto,
  ChangePasswordDto,
  FirebaseLoginDto,
  LoginDto,
  MfaVerifyDto,
  PinLoginDto,
  StepUpDto,
} from './dto/auth.dto';

type AuthUser = Prisma.UserGetPayload<{
  include: { profile: true; mfaMethods: true; superAdminPin: true; memberships: true; recoveryCodes: true };
}>;

const USER_INCLUDE = {
  profile: true,
  mfaMethods: true,
  superAdminPin: true,
  memberships: true,
  recoveryCodes: true,
};

const MAX_FAILED_ATTEMPTS = 5;
const LOCK_MINUTES = 15;
const MOBILE_OTP_TTL_SECONDS = 10 * 60;
const MOBILE_RESET_TICKET_TTL_SECONDS = 5 * 60;
const MOBILE_OTP_RESEND_SECONDS = 60;
const MOBILE_OTP_MAX_ATTEMPTS = 5;
const MOBILE_MISMATCH_MESSAGE = 'Please enter the mobile number used during registration.';

/** Internal shape: refresh tokens are never serialised into a response body. */
export interface AuthOutcome<T> {
  result: T;
  refreshToken?: string;
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
  private readonly dummyHash: Promise<string>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly crypto: CryptoService,
    private readonly totp: TotpService,
    private readonly tokens: TokenService,
    private readonly sessions: SessionService,
    private readonly rateLimit: RateLimitService,
    private readonly audit: AuditService,
    private readonly authEvents: AuthEventService,
    private readonly config: ConfigService,
    private readonly firebaseTokens: FirebaseTokenService,
    private readonly notifications: NotificationDispatchService,
  ) {
    // Equalise verification cost for unknown identifiers.
    this.dummyHash = this.crypto.hashSecret('not-a-real-password-9f8e7d6c');
  }

  async login(dto: LoginDto, request: RequestWithContext): Promise<AuthOutcome<LoginResult>> {
    const rawIdentifier = dto.identifier.trim();
    const identifier = rawIdentifier.toLowerCase();
    const organisationSlug = dto.organisationSlug?.trim().toLowerCase() || undefined;
    const key = `${request.ip ?? 'unknown'}:${organisationSlug ?? ''}:${identifier}`;
    await this.rateLimit.consume('login', key, 10, 300);

    const user = await this.findUser(rawIdentifier, organisationSlug);
    const passwordValid = await this.crypto.verifySecret(
      user?.passwordHash ?? (await this.dummyHash),
      dto.password,
    );

    // A Super Admin must never obtain an organisation session through the
    // organisation login route, even when the correct password is supplied.
    if (user?.globalRole === 'SUPER_ADMIN' && passwordValid) {
      await this.authEvents.record({
        userId: user.id,
        tenantId: user.tenantId,
        email: user.email,
        method: 'PASSWORD',
        outcome: 'FAILURE',
        request,
        metadata: { reason: 'super_admin_must_use_admin_login' },
      });
      throw new ForbiddenException({
        code: ERROR_CODES.FORBIDDEN,
        message: 'Use the Super Admin sign-in page',
      });
    }

    if (!user || !passwordValid || !user.passwordHash || this.isLocked(user)) {
      if (user && !passwordValid && !this.isLocked(user)) {
        await this.registerFailure(user, 'login', key, request);
      }
      await this.authEvents.record({
        userId: user?.id ?? null,
        tenantId: user?.tenantId ?? null,
        email: user?.email ?? identifier,
        method: 'PASSWORD',
        outcome: 'FAILURE',
        request,
      });
      throw new UnauthorizedException({
        code: ERROR_CODES.UNAUTHENTICATED,
        message: 'Invalid credentials or account unavailable',
      });
    }
    if (user.status === 'RESTRICTED') {
      throw new ForbiddenException({
        code: ERROR_CODES.FORBIDDEN,
        message: user.restrictedUntil
          ? `Your account access is restricted until ${user.restrictedUntil.toLocaleString()}. Neither you nor an administrator can remove this restriction early.`
          : 'Your account access is currently restricted.',
      });
    }
    if (user.status === 'DISABLED') {
      throw new ForbiddenException({
        code: ERROR_CODES.FORBIDDEN,
        message: user.disabledUntil
          ? `Your account is disabled until ${user.disabledUntil.toLocaleString()}. Contact the platform administrator for details.`
          : 'Your account is currently disabled.',
      });
    }
    if (user.status === 'BLACKLISTED') {
      throw new ForbiddenException({
        code: ERROR_CODES.FORBIDDEN,
        message: 'Your account has been blacklisted from ExamNexus. Contact the platform administrator.',
      });
    }
    if (user.status !== 'ACTIVE') {
      throw new ForbiddenException({
        code: ERROR_CODES.FORBIDDEN,
        message: 'Account is not active',
      });
    }
    const loginTenantId = await this.validateOrganisationLoginContext(user, dto);
    if (loginTenantId === false) {
      await this.authEvents.record({
        userId: user.id,
        tenantId: user.tenantId,
        email: user.email,
        method: 'PASSWORD',
        outcome: 'FAILURE',
        request,
        metadata: { reason: 'organisation_login_context_mismatch' },
      });
      throw new UnauthorizedException({
        code: ERROR_CODES.UNAUTHENTICATED,
        message: 'Invalid credentials or assigned organisation details',
      });
    }
    await this.assertApprovedOrganisation(user, loginTenantId ?? undefined);

    await this.onSuccess(user, 'login', key, request);
    return this.issueLogin(user, 'PASSWORD', request, false, loginTenantId ?? undefined);
  }

  /**
   * Google sign-in only authenticates an existing, approved organisation user.
   * A valid Google token never creates a user, a membership or a platform role.
   */
  async firebaseLogin(dto: FirebaseLoginDto, request: RequestWithContext): Promise<AuthOutcome<LoginResult>> {
    const ipKey = `${request.ip ?? 'unknown'}:google`;
    await this.rateLimit.consume('firebase-login', ipKey, 10, 300);

    let verified: VerifiedFirebaseToken;
    try {
      verified = await this.firebaseTokens.verify(dto.idToken);
    } catch (error) {
      await this.recordFirebaseFailure(request, { reason: 'google_token_rejected' });
      throw error;
    }

    const email = verified.email.toLowerCase();
    const key = `${request.ip ?? 'unknown'}:${email}`;
    const identity = await this.prisma.withElevated((tx) =>
      tx.userIdentity.findUnique({
        where: {
          provider_providerUserId: { provider: 'GOOGLE', providerUserId: verified.sub },
        },
      }),
    );

    const user = identity ? await this.findUserById(identity.userId) : await this.findUserByEmail(email);
    if (!user) {
      await this.rateLimit.recordFailure('firebase-login', key, 15 * 60);
      await this.recordFirebaseFailure(request, { email, reason: 'no_linked_account' });
      throw new UnauthorizedException({
        code: ERROR_CODES.UNAUTHENTICATED,
        message: 'No account is linked to this Google identity',
      });
    }

    const userKey = `${request.ip ?? 'unknown'}:${user.email}`;
    if (user.globalRole) {
      await this.rateLimit.recordFailure('firebase-login', userKey, 15 * 60);
      await this.recordFirebaseFailure(request, {
        userId: user.id,
        email: user.email,
        reason: 'platform_account_google_denied',
      });
      throw new ForbiddenException({
        code: ERROR_CODES.FORBIDDEN,
        message: 'Google sign-in is not available for platform accounts',
      });
    }

    const linkedIdentity = await this.prisma.withElevated((tx) =>
      tx.userIdentity.findUnique({ where: { userId_provider: { userId: user.id, provider: 'GOOGLE' } } }),
    );
    if (linkedIdentity && linkedIdentity.providerUserId !== verified.sub) {
      await this.recordFirebaseFailure(request, {
        userId: user.id,
        tenantId: user.tenantId,
        email: user.email,
        reason: 'account_linked_to_another_google_identity',
      });
      throw new ForbiddenException({
        code: ERROR_CODES.FORBIDDEN,
        message: 'This account is linked to a different Google identity',
      });
    }

    if (this.isLocked(user)) {
      await this.registerFailure(user, 'firebase-login', userKey, request);
      await this.recordFirebaseFailure(request, {
        userId: user.id,
        tenantId: user.tenantId,
        email: user.email,
        reason: 'account_locked',
      });
      throw new UnauthorizedException({
        code: ERROR_CODES.UNAUTHENTICATED,
        message: 'Invalid credentials or account unavailable',
      });
    }
    if (user.status !== 'ACTIVE') {
      await this.recordFirebaseFailure(request, {
        userId: user.id,
        tenantId: user.tenantId,
        email: user.email,
        reason: 'account_not_active',
      });
      throw new ForbiddenException({ code: ERROR_CODES.FORBIDDEN, message: 'Account is not active' });
    }

    // Mirror PrincipalService: the tenant chosen for the session must belong to
    // an approved, non-deleted organisation with an active membership.
    const tenantId = user.memberships.find((membership) => membership.status === 'ACTIVE')?.tenantId;
    const approved = tenantId
      ? await this.prisma.withElevated((tx) =>
          tx.organisation.findFirst({
            where: { id: tenantId, status: 'APPROVED', deletedAt: null },
            select: { id: true },
          }),
        )
      : null;
    if (!approved) {
      await this.recordFirebaseFailure(request, {
        userId: user.id,
        tenantId: user.tenantId,
        email: user.email,
        reason: 'no_approved_membership',
      });
      throw new ForbiddenException({
        code: ERROR_CODES.FORBIDDEN,
        message: 'Account has no approved organisation membership',
      });
    }

    const now = new Date();
    await this.prisma.withElevated(async (tx) => {
      await tx.userIdentity.upsert({
        where: { provider_providerUserId: { provider: 'GOOGLE', providerUserId: verified.sub } },
        create: {
          tenantId,
          userId: user.id,
          provider: 'GOOGLE',
          providerUserId: verified.sub,
          email,
          lastUsedAt: now,
        },
        update: { tenantId, email, lastUsedAt: now },
      });
      if (!user.emailVerifiedAt) {
        await tx.user.update({ where: { id: user.id }, data: { emailVerifiedAt: now } });
      }
    });

    await this.onSuccess(user, 'firebase-login', userKey, request, 'GOOGLE', {
      provider: 'GOOGLE',
      linkedBy: identity ? 'provider_identity' : 'verified_email',
    });
    return this.issueLogin(user, 'GOOGLE', request);
  }

  async pinLogin(dto: PinLoginDto, request: RequestWithContext): Promise<AuthOutcome<LoginResult>> {
    const identifier = dto.identifier.trim().toLowerCase();
    const key = `${request.ip ?? 'unknown'}:${identifier}`;
    await this.rateLimit.consume('pin', key, 5, 300);

    const user = await this.findUser(identifier);
    const pinValid =
      user?.superAdminPin && !this.isPinLocked(user.superAdminPin)
        ? await this.crypto.verifySecret(user.superAdminPin.pinHash, dto.pin)
        : await this.crypto.verifySecret(await this.dummyHash, dto.pin);

    const allowed = Boolean(
      user && user.globalRole === 'SUPER_ADMIN' && user.superAdminPin && pinValid && !this.isPinLocked(user.superAdminPin),
    );
    if (!allowed || !user) {
      if (user?.superAdminPin) {
        await this.registerPinFailure(user, key, request);
      }
      await this.authEvents.record({
        userId: user?.id ?? null,
        email: user?.email ?? identifier,
        method: 'PIN',
        outcome: 'FAILURE',
        request,
        metadata: { reason: 'invalid_pin_or_not_super_admin' },
      });
      throw new UnauthorizedException({
        code: ERROR_CODES.UNAUTHENTICATED,
        message: 'Invalid PIN or account unavailable',
      });
    }
    if (user.status !== 'ACTIVE') {
      throw new ForbiddenException({ code: ERROR_CODES.FORBIDDEN, message: 'Account is not active' });
    }

    if (!user.mfaMethods.some((method) => method.enabled && method.type === 'TOTP')) {
      // PIN login for a Super Admin without MFA is refused; MFA is mandatory.
      // Check before onSuccess so a rejected attempt never clears failure
      // counters or is recorded as a successful authentication.
      await this.authEvents.record({
        userId: user.id,
        tenantId: user.tenantId,
        email: user.email,
        method: 'PIN',
        outcome: 'FAILURE',
        request,
        metadata: { reason: 'totp_factor_required' },
      });
      throw new ForbiddenException({
        code: ERROR_CODES.STEP_UP_REQUIRED,
        message: 'A TOTP factor must be enrolled before PIN authentication can be used',
      });
    }
    await this.onSuccess(user, 'pin', key, request);
    return this.issueLogin(user, 'PIN', request);
  }

  /**
   * Dedicated Super Admin sign-in. The password and PIN are separate fields
   * with separate validation rules; `secret` is still accepted from older
   * clients and checks both. No identifier, second secret or MFA step is
   * required, while Redis rate limits and lockouts still apply.
   */
  async adminLogin(dto: AdminLoginDto, request: RequestWithContext): Promise<AuthOutcome<LoginResult>> {
    const key = `admin:${request.ip ?? 'unknown'}`;
    await this.rateLimit.consume('admin-login', key, 10, 300);

    if (dto.password && dto.pin) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Provide either the password or the PIN, not both',
      });
    }
    if (dto.pin && !isValidPin(dto.pin)) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'PIN must be 6-12 digits',
      });
    }
    const password = dto.password ?? (dto.pin ? undefined : dto.secret);
    const pin = dto.pin ?? (dto.password ? undefined : dto.secret);
    if (!password && !pin) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Provide the Super Admin password or PIN',
      });
    }

    const user = await this.withAvailabilityGuard(() =>
      this.withTransientDbRetry(() => this.findAdminUser()),
    );
    const dummyHash = await this.dummyHash;
    const passwordValid = password
      ? await this.crypto.verifySecret(user?.passwordHash ?? dummyHash, password)
      : false;
    const pinValid = pin
      ? user?.superAdminPin && !this.isPinLocked(user.superAdminPin)
        ? await this.crypto.verifySecret(user.superAdminPin.pinHash, pin)
        : await this.crypto.verifySecret(dummyHash, pin)
      : false;
    // Explicit fields keep their own method for audit purposes. A legacy
    // combined `secret` is classified by whichever verification succeeded.
    const method: AuthMethod = dto.password
      ? 'PASSWORD'
      : dto.pin
        ? 'PIN'
        : passwordValid
          ? 'PASSWORD'
          : 'PIN';

    if (
      !user ||
      user.globalRole !== 'SUPER_ADMIN' ||
      user.status !== 'ACTIVE' ||
      this.isLocked(user) ||
      (!passwordValid && !pinValid)
    ) {
      // Recording the failure is best-effort and must not delay the 401 when the
      // database link degrades: run both writes concurrently and bound them.
      await Promise.all([
        this.bestEffort(
          'Admin login failure state update',
          user ? this.registerFailure(user, 'admin-login', key, request) : Promise.resolve(),
        ),
        this.bestEffort(
          'Admin login failure event recording',
          this.authEvents.record({
            userId: user?.id ?? null,
            tenantId: null,
            email: user?.email ?? null,
            method,
            outcome: 'FAILURE',
            request,
            metadata: { route: 'admin-login' },
          }),
        ),
      ]);
      throw new UnauthorizedException({
        code: ERROR_CODES.UNAUTHENTICATED,
        message: 'Invalid Super Admin secret or account unavailable',
      });
    }

    await this.onSuccess(user, 'admin-login', key, request, method);
    const hasTotp = user.mfaMethods.some((item) => item.enabled && item.type === 'TOTP');
    return this.withAvailabilityGuard(() => this.issueLogin(user, method, request, !hasTotp));
  }

  /** Authenticated Super Admin credential rotation; stores only new salted hashes. */
  async changeAdminCredentials(
    userId: string,
    dto: ChangeAdminCredentialsDto,
    principal: RequestWithContext['principal'],
    request: RequestWithContext,
  ): Promise<{ requiresRelogin: true }> {
    const key = `admin-credentials:${userId}`;
    await this.rateLimit.consume('admin-credentials', key, 5, 300);
    if (!dto.newPassword && !dto.newPin) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Provide a new password, a new PIN, or both',
      });
    }
    if (dto.newPin && !isValidPin(dto.newPin)) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'PIN must be 6-12 digits',
      });
    }

    const user = await this.findUserById(userId);
    if (!user || user.globalRole !== 'SUPER_ADMIN') {
      throw new ForbiddenException({
        code: ERROR_CODES.FORBIDDEN,
        message: 'Only the Super Admin can change Super Admin credentials',
      });
    }

    const dummyHash = await this.dummyHash;
    const currentPasswordValid = user.passwordHash
      ? await this.crypto.verifySecret(user.passwordHash, dto.currentSecret)
      : await this.crypto.verifySecret(dummyHash, dto.currentSecret);
    const currentPinValid = user.superAdminPin && !this.isPinLocked(user.superAdminPin)
      ? await this.crypto.verifySecret(user.superAdminPin.pinHash, dto.currentSecret)
      : await this.crypto.verifySecret(dummyHash, dto.currentSecret);
    if (!currentPasswordValid && !currentPinValid) {
      await this.rateLimit.recordFailure('admin-credentials', key, 15 * 60);
      await this.audit.record({
        actorUserId: userId,
        actorEmail: principal?.email ?? user.email,
        action: 'auth.admin_credentials.change_failed',
        resourceType: 'super_admin_credential',
        outcome: 'FAILURE',
        request,
      });
      throw new UnauthorizedException({
        code: ERROR_CODES.UNAUTHENTICATED,
        message: 'Current Super Admin secret is incorrect',
      });
    }

    const passwordHash = dto.newPassword ? await this.crypto.hashSecret(dto.newPassword) : null;
    const pinHash = dto.newPin ? await this.crypto.hashSecret(dto.newPin) : null;
    const now = new Date();
    await this.prisma.withElevated(async (tx) => {
      if (passwordHash) {
        await tx.user.update({
          where: { id: userId },
          data: { passwordHash, passwordChangedAt: now, failedLoginCount: 0, lockedUntil: null, status: 'ACTIVE' },
        });
      }
      if (pinHash) {
        await tx.superAdminCredential.upsert({
          where: { userId },
          create: {
            userId,
            pinHash,
            pinUpdatedAt: now,
            rotationRequired: false,
            failedAttempts: 0,
            lockedUntil: null,
          },
          update: {
            pinHash,
            pinUpdatedAt: now,
            rotationRequired: false,
            failedAttempts: 0,
            lockedUntil: null,
          },
        });
      }
    });
    await this.sessions.revokeAllForUser(userId);
    await this.rateLimit.clearFailures('admin-credentials', key);
    await this.rateLimit.clearUserFailures({ userId, email: user.email, username: user.username });
    await this.audit.record({
      actorUserId: userId,
      actorEmail: principal?.email ?? user.email,
      action: 'auth.admin_credentials.changed',
      resourceType: 'super_admin_credential',
      resourceId: userId,
      newValues: { passwordChanged: Boolean(passwordHash), pinChanged: Boolean(pinHash) },
      request,
    });
    return { requiresRelogin: true };
  }

  async verifyMfa(dto: MfaVerifyDto, request: RequestWithContext): Promise<AuthOutcome<{
    accessToken: string;
    expiresIn: number;
    user: UserView;
  }>> {
    if (!dto.code && !dto.recoveryCode) {
      throw new ForbiddenException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Provide a TOTP code or a recovery code',
      });
    }
    const challenge = await this.tokens.verifyChallenge(dto.challengeToken);
    await this.rateLimit.consume('mfa', challenge.sub, 8, 300);
    const user = await this.findUserById(challenge.sub);
    if (!user || user.status !== 'ACTIVE') {
      throw new UnauthorizedException({ code: ERROR_CODES.UNAUTHENTICATED, message: 'Account unavailable' });
    }
    // An organisation may have been suspended or rejected after the password
    // step; MFA must not complete a login that the password step would refuse.
    await this.assertApprovedOrganisation(user, challenge.tid);

    let accepted = false;
    if (dto.code) {
      const method = user.mfaMethods.find((item) => item.enabled && item.type === 'TOTP' && item.secretEncrypted);
      if (method?.secretEncrypted) {
        accepted = this.totp.verify(this.crypto.decrypt(method.secretEncrypted), dto.code);
      }
    } else if (dto.recoveryCode) {
      const codeHash = this.crypto.sha256(dto.recoveryCode.trim().toUpperCase());
      const recovery = user.recoveryCodes.find((item) => item.codeHash === codeHash && !item.usedAt);
      if (recovery) {
        await this.prisma.withElevated((tx) =>
          tx.recoveryCode.update({ where: { id: recovery.id }, data: { usedAt: new Date() } }),
        );
        accepted = true;
      }
    }

    if (!accepted) {
      await this.authEvents.record({
        userId: user.id,
        tenantId: user.tenantId,
        email: user.email,
        method: 'TOTP',
        outcome: 'FAILURE',
        request,
      });
      throw new UnauthorizedException({
        code: ERROR_CODES.UNAUTHENTICATED,
        message: 'Invalid second factor',
      });
    }

    // Use the same identity as the MFA rate-limit counter (challenge.sub).
    await this.onSuccess(user, 'mfa', challenge.sub, request);
    const session = await this.sessions.create(user.id, challenge.tid, challenge.am, request);
    const token = this.tokens.signAccess({
      userId: user.id,
      sessionId: session.session.id,
      tenantId: challenge.tid,
      authMethod: 'TOTP',
    });
    return {
      result: {
        accessToken: token,
        expiresIn: ACCESS_TOKEN_TTL_SECONDS,
        user: await this.userViewFromUser(user, challenge.tid),
      },
      refreshToken: session.token,
    };
  }

  /** Validates a refresh cookie and issues a new access token. */
  async refresh(token: string, request: Request): Promise<AuthOutcome<{ accessToken: string; expiresIn: number; user: UserView }>> {
    return this.withAvailabilityGuard(async () => {
      const rotated = await this.withTransientDbRetry(() => this.sessions.rotate(token, request));
      const user = await this.withTransientDbRetry(() => this.findUserById(rotated.userId));
      if (!user || user.status !== 'ACTIVE') {
        await this.sessions.revoke(rotated.session.id);
        throw new UnauthorizedException({ code: ERROR_CODES.UNAUTHENTICATED, message: 'Account unavailable' });
      }
      const [tokenStepUp, sessionStepUp] = await Promise.all([
        this.tokens.readStepUpFromAccess(
          request.header('authorization') ?? undefined,
          rotated.session.id,
          rotated.userId,
        ),
        this.redis.client.get(stepUpSessionKey(rotated.session.id)),
      ]);
      const stepUpVerifiedAt = latestValidStepUp(tokenStepUp, sessionStepUp);
      return {
        result: {
          accessToken: this.tokens.signAccess({
            userId: user.id,
            sessionId: rotated.session.id,
            tenantId: rotated.session.tenantId,
            authMethod: rotated.session.authMethod,
            stepUpVerifiedAt,
          }),
          expiresIn: ACCESS_TOKEN_TTL_SECONDS,
          user: await this.userViewFromUser(user, rotated.session.tenantId),
        },
        refreshToken: rotated.token,
      };
    });
  }

  async logout(sessionId: string, request: RequestWithContext): Promise<void> {
    await this.sessions.revoke(sessionId);
    await this.redis.client.del(stepUpSessionKey(sessionId));
    await this.audit.record({
      actorUserId: request.principal?.userId,
      actorEmail: request.principal?.email,
      tenantId: request.principal?.tenantId,
      action: 'auth.logout',
      resourceType: 'session',
      resourceId: sessionId,
      request,
    });
  }

  /** Requires a fresh password, PIN or TOTP proof and returns a short-lived token. */
  async stepUp(
    dto: StepUpDto,
    principal: { userId: string; tenantId: string | null; sessionId: string; authMethod: string },
    request: RequestWithContext,
  ): Promise<StepUpResult> {
    await this.rateLimit.consume('step-up', principal.userId, 5, 300);
    const user = await this.findUserById(principal.userId);
    if (!user) throw new UnauthorizedException({ code: ERROR_CODES.UNAUTHENTICATED, message: 'Account unavailable' });
    if (user.status !== 'ACTIVE') {
      throw new ForbiddenException({ code: ERROR_CODES.FORBIDDEN, message: 'Account is not active' });
    }
    // Identical identity to pinLogin so a bad or locked PIN is counted in the
    // same failure window and cannot be bypassed through step-up.
    const pinKey = `${request.ip ?? 'unknown'}:${user.email.toLowerCase()}`;
    const pinAttempted = Boolean(dto.pin);

    let verified = false;
    if (dto.password && user.passwordHash) {
      verified = await this.crypto.verifySecret(user.passwordHash, dto.password);
    }
    if (
      !verified &&
      dto.pin &&
      user.globalRole === 'SUPER_ADMIN' &&
      user.superAdminPin &&
      !this.isPinLocked(user.superAdminPin)
    ) {
      verified = await this.crypto.verifySecret(user.superAdminPin.pinHash, dto.pin);
    }
    if (!verified && dto.code) {
      const method = user.mfaMethods.find((item) => item.enabled && item.type === 'TOTP' && item.secretEncrypted);
      if (method?.secretEncrypted) {
        verified = this.totp.verify(this.crypto.decrypt(method.secretEncrypted), dto.code);
      }
    }
    if (!verified) {
      if (pinAttempted) await this.registerPinFailure(user, pinKey, request);
      await this.audit.record({
        actorUserId: user.id,
        tenantId: user.tenantId,
        action: 'auth.step_up',
        resourceType: 'session',
        outcome: 'FAILURE',
        request,
      });
      throw new UnauthorizedException({ code: ERROR_CODES.UNAUTHENTICATED, message: 'Second-factor proof failed' });
    }

    const stepUpVerifiedAt = new Date().toISOString();
    // Session-bound proof survives access-token rotation until this TTL expires.
    await this.redis.client.set(
      stepUpSessionKey(principal.sessionId),
      stepUpVerifiedAt,
      'EX',
      STEP_UP_TTL_SECONDS,
    );
    await this.audit.record({
      actorUserId: user.id,
      tenantId: user.tenantId,
      action: 'auth.step_up',
      resourceType: 'session',
      request,
    });
    return {
      accessToken: this.tokens.signAccess(
        {
          userId: user.id,
          sessionId: principal.sessionId,
          tenantId: principal.tenantId,
          authMethod: (principal.authMethod as AuthMethod) ?? 'PASSWORD',
          stepUpVerifiedAt,
        },
        STEP_UP_TTL_SECONDS,
      ),
      expiresIn: STEP_UP_TTL_SECONDS,
      stepUpVerifiedAt,
    };
  }

  async enrollMfa(userId: string): Promise<MfaEnrollment> {
    const secret = this.totp.generateSecret();
    const encrypted = this.crypto.encrypt(secret);
    await this.prisma.withElevated(async (tx) => {
      const existing = await tx.mfaMethod.findFirst({ where: { userId, type: 'TOTP' } });
      if (existing) {
        await tx.mfaMethod.update({
          where: { id: existing.id },
          data: { secretEncrypted: encrypted, enabled: false, verifiedAt: null },
        });
      } else {
        await tx.mfaMethod.create({
          data: { tenantId: null, userId, type: 'TOTP', label: 'Authenticator app', secretEncrypted: encrypted },
        });
      }
    });
    return { secret, otpauthUri: this.totp.otpauthUri(secret, userId) };
  }

  async confirmMfa(userId: string, code: string): Promise<RecoveryCodesResult> {
    const method = await this.prisma.withElevated((tx) =>
      tx.mfaMethod.findFirst({ where: { userId, type: 'TOTP', enabled: false } }),
    );
    if (!method?.secretEncrypted || !this.totp.verify(this.crypto.decrypt(method.secretEncrypted), code)) {
      throw new ForbiddenException({ code: ERROR_CODES.VALIDATION_ERROR, message: 'Invalid authenticator code' });
    }
    const codes = this.totp.generateRecoveryCodes();
    await this.prisma.withElevated(async (tx) => {
      await tx.mfaMethod.update({
        where: { id: method.id },
        data: { enabled: true, verifiedAt: new Date() },
      });
      await tx.recoveryCode.deleteMany({ where: { userId } });
      await tx.recoveryCode.createMany({
        data: codes.map((value) => ({
          tenantId: null,
          userId,
          codeHash: this.crypto.sha256(value),
        })),
      });
    });
    return { codes, warning: 'Store these codes offline. They are shown only once.' };
  }

  async regenerateRecoveryCodes(userId: string, code: string): Promise<RecoveryCodesResult> {
    const method = await this.prisma.withElevated((tx) =>
      tx.mfaMethod.findFirst({ where: { userId, type: 'TOTP', enabled: true } }),
    );
    if (!method?.secretEncrypted || !this.totp.verify(this.crypto.decrypt(method.secretEncrypted), code)) {
      throw new ForbiddenException({ code: ERROR_CODES.VALIDATION_ERROR, message: 'Invalid authenticator code' });
    }
    const codes = this.totp.generateRecoveryCodes();
    await this.prisma.withElevated(async (tx) => {
      await tx.recoveryCode.deleteMany({ where: { userId } });
      await tx.recoveryCode.createMany({
        data: codes.map((value) => ({ tenantId: null, userId, codeHash: this.crypto.sha256(value) })),
      });
    });
    return { codes, warning: 'Store these codes offline. They are shown only once.' };
  }

  async changePassword(userId: string, dto: ChangePasswordDto): Promise<{ requiresRelogin: true }> {
    const user = await this.findUserById(userId);
    if (!user?.passwordHash || !(await this.crypto.verifySecret(user.passwordHash, dto.currentPassword))) {
      throw new UnauthorizedException({ code: ERROR_CODES.UNAUTHENTICATED, message: 'Current password is incorrect' });
    }
    const passwordHash = await this.crypto.hashSecret(dto.newPassword);
    await this.prisma.withElevated((tx) =>
      tx.user.update({
        where: { id: userId },
        data: { passwordHash, passwordChangedAt: new Date(), mustChangePassword: false },
      }),
    );
    await this.sessions.revokeAllForUser(userId);
    return { requiresRelogin: true };
  }

  async firstLoginPasswordChange(
    userId: string,
    dto: ChangePasswordDto,
    request: RequestWithContext,
  ): Promise<AuthOutcome<LoginResult>> {
    const user = await this.findUserById(userId);
    if (!user?.passwordHash || !(await this.crypto.verifySecret(user.passwordHash, dto.currentPassword))) {
      throw new UnauthorizedException({ code: ERROR_CODES.UNAUTHENTICATED, message: 'Current temporary password is incorrect' });
    }
    if (dto.currentPassword === dto.newPassword) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'New password must be different from your temporary password',
      });
    }
    const passwordHash = await this.crypto.hashSecret(dto.newPassword);
    await this.prisma.withElevated((tx) =>
      tx.user.update({
        where: { id: userId },
        data: { passwordHash, passwordChangedAt: new Date(), mustChangePassword: false },
      }),
    );
    await this.sessions.revokeAllForUser(userId);
    await this.audit.record({
      actorUserId: userId,
      actorEmail: user.email,
      tenantId: user.tenantId,
      action: 'auth.first_login_password_changed',
      resourceType: 'user',
      resourceId: userId,
      request,
    });
    const refreshed = await this.findUserById(userId);
    if (!refreshed) {
      throw new UnauthorizedException({ code: ERROR_CODES.UNAUTHENTICATED, message: 'Account unavailable' });
    }
    return this.issueLogin(refreshed, 'PASSWORD', request, true);
  }

  private frontendOrigin(): string {
    const origins = this.config.get<string[]>('app.corsOrigins');
    return origins?.[0] ?? 'http://localhost:5173';
  }

  /** Persists an outbox row and delivers it via the configured notification provider. */
  private async dispatchAccountEmail(
    user: { id: string; tenantId: string | null; email: string | null },
    templateKey: string,
    subject: string,
    body: string,
  ): Promise<boolean> {
    const recipient = user.email;
    if (!recipient) return false;
    try {
      const notification = await this.prisma.withElevated((tx) =>
        tx.notification.create({
          data: {
            tenantId: user.tenantId,
            userId: user.id,
            channel: 'EMAIL',
            templateKey,
            recipient,
            subject,
            body,
            status: 'PENDING',
          },
          select: {
            id: true,
            tenantId: true,
            channel: true,
            templateKey: true,
            recipient: true,
            subject: true,
            body: true,
            status: true,
          },
        }),
      );
      return await this.notifications.dispatch(notification);
    } catch (error) {
      this.logger.warn(
        `Failed to dispatch ${templateKey} email: ${error instanceof Error ? error.message : 'unknown'}`,
      );
      return false;
    }
  }

  /** Used by organisation registration; the token is single-use and expires. */
  async issueEmailVerification(userId: string, tenantId: string): Promise<string> {
    const token = this.crypto.randomToken(32);
    await this.redis.client.set(
      `emailverify:${this.crypto.sha256(token)}`,
      JSON.stringify({ userId, tenantId }),
      'EX',
      24 * 60 * 60,
    );
    const user = await this.findUserById(userId);
    if (user) {
      await this.dispatchAccountEmail(
        user,
        'auth.email_verification.link',
        'Verify your ExamNexus email address',
        `Hello,\n\nVerify your ExamNexus email address using this token: ${token}\n\nLink: ${this.frontendOrigin()}/verify-email?token=${token}\n\nThis link expires in 24 hours.`,
      );
    }
    return token;
  }

  async verifyEmail(token: string, request?: RequestWithContext): Promise<{ verified: true }> {
    const tokenHash = this.crypto.sha256(token);
    await this.rateLimit.consume('email-verify', `${request?.ip ?? 'unknown'}:${tokenHash}`, 10, 300);
    const key = `emailverify:${tokenHash}`;
    const raw = await this.redis.client.get(key);
    if (!raw) throw new ForbiddenException({ code: ERROR_CODES.VALIDATION_ERROR, message: 'Verification link is invalid or expired' });
    const { userId } = JSON.parse(raw) as { userId: string };
    const user = await this.findUserById(userId);
    if (!user || user.status !== 'PENDING_VERIFICATION') {
      throw new ForbiddenException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Account is not awaiting email verification',
      });
    }
    await this.assertApprovedOrganisation(user);
    await this.prisma.withElevated((tx) =>
      tx.user.update({ where: { id: userId }, data: { emailVerifiedAt: new Date(), status: 'ACTIVE' } }),
    );
    await this.redis.client.del(key);
    return { verified: true };
  }

  async requestPhoneOtp(
    userId: string,
    request?: RequestWithContext,
  ): Promise<{ code?: string; expiresIn: number; delivered?: boolean }> {
    await this.rateLimit.consume('phone-otp-request', `${request?.ip ?? 'unknown'}:${userId}`, 5, 15 * 60);
    const cooldownKey = `phoneotp:cooldown:${userId}`;
    const cooldownUntilRaw = await this.redis.client.get(cooldownKey);
    const cooldownUntil = Number(cooldownUntilRaw);
    if (cooldownUntilRaw !== null && (!Number.isFinite(cooldownUntil) || cooldownUntil > Date.now())) {
      throw new HttpException(
        {
          code: ERROR_CODES.RATE_LIMITED,
          message: 'Please wait before requesting another code.',
          details: { retryAfterSeconds: MOBILE_OTP_RESEND_SECONDS },
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const code = String(randomInt(10_000, 100_000));
    const codeHash = this.crypto.sha256(`${code}:${userId}:phoneotp`);
    const expiresAt = new Date(Date.now() + MOBILE_OTP_TTL_SECONDS * 1000).toISOString();
    await this.rateLimit.clearFailures?.('phone-otp', userId);
    await this.redis.client.set(
      `phoneotp:${userId}`,
      JSON.stringify({ codeHash, expiresAt }),
      'EX',
      MOBILE_OTP_TTL_SECONDS,
    );
    await this.redis.client.set(
      cooldownKey,
      String(Date.now() + MOBILE_OTP_RESEND_SECONDS * 1000),
      'EX',
      MOBILE_OTP_RESEND_SECONDS,
    );

    const user = await this.findUserById(userId);
    let delivered = false;
    if (user?.profile?.phone) {
      const normalized = this.normaliseMobile(user.profile.phone);
      if (normalized) {
        const notification = await this.prisma.withElevated((tx) =>
          tx.notification.create({
            data: {
              tenantId: user.tenantId,
              userId: user.id,
              channel: 'SMS',
              templateKey: 'auth.phone_verify.otp',
              recipient: normalized,
              subject: null,
              body: 'Your ExamNexus phone verification code was sent by SMS. It expires in 10 minutes.',
              status: 'PENDING',
            },
            select: {
              id: true,
              tenantId: true,
              channel: true,
              templateKey: true,
              recipient: true,
              subject: true,
              body: true,
              status: true,
            },
          }),
        );
        delivered = await this.notifications.dispatch({
          ...notification,
          body: `Your ExamNexus phone verification code is ${code}. It expires in 10 minutes.`,
        });
      }
    }
    const dev = this.config.get<string>('app.environment') !== 'production';
    return { ...(dev ? { code } : {}), expiresIn: MOBILE_OTP_TTL_SECONDS, delivered };
  }

  async verifyPhone(userId: string, code: string, request?: RequestWithContext): Promise<{ verified: true }> {
    await this.rateLimit.consume('phone-otp-verify', `${request?.ip ?? 'unknown'}:${userId}`, 8, 300);
    const key = `phoneotp:${userId}`;
    const raw = await this.redis.client.get(key);
    let stored: { codeHash?: string; expiresAt?: string } | null = null;
    if (raw) {
      try {
        stored = JSON.parse(raw) as { codeHash?: string; expiresAt?: string };
      } catch {
        stored = null;
      }
    }
    if (!stored?.codeHash || !stored.expiresAt) {
      throw new ForbiddenException({ code: ERROR_CODES.VALIDATION_ERROR, message: 'Invalid or expired OTP' });
    }
    if (Date.parse(stored.expiresAt) <= Date.now()) {
      await this.redis.client.del(key);
      throw new ForbiddenException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'The verification code has expired. Please request a new one.',
      });
    }
    const expectedHash = this.crypto.sha256(`${code}:${userId}:phoneotp`);
    if (!this.crypto.safeEqual(stored.codeHash, expectedHash)) {
      const failures = (await this.rateLimit.recordFailure?.('phone-otp', userId, 15 * 60)) ?? 1;
      if (failures >= MOBILE_OTP_MAX_ATTEMPTS) await this.redis.client.del(key);
      throw new ForbiddenException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message:
          failures >= MOBILE_OTP_MAX_ATTEMPTS
            ? 'Too many incorrect codes. Please request a new code.'
            : 'Invalid or expired OTP',
      });
    }
    await this.rateLimit.clearFailures?.('phone-otp', userId);
    await this.prisma.withElevated((tx) =>
      tx.user.update({ where: { id: userId }, data: { phoneVerifiedAt: new Date() } }),
    );
    await this.redis.client.del(key);
    return { verified: true };
  }

  /** Password reset tokens are stored hashed in Redis and are single-use. */
  async requestPasswordReset(email: string, request?: RequestWithContext): Promise<{ token?: string; message: string }> {
    const normalizedEmail = email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(normalizedEmail)) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Please enter a valid registered email address.',
      });
    }
    const ip = request?.ip ?? 'unknown';
    const identityHash = this.crypto.sha256(normalizedEmail);
    await this.rateLimit.consume('password-forgot-request', `${ip}:${identityHash}`, 5, 15 * 60);
    await this.rateLimit.consume('password-forgot-ip', ip, 30, 15 * 60);
    const user = await this.findUser(normalizedEmail);
    if (!user) {
      return { message: 'If the account exists, a reset link has been issued.' };
    }
    if (['BLACKLISTED', 'DISABLED', 'RESTRICTED'].includes(user.status)) {
      await this.audit.record({
        actorUserId: user.id,
        tenantId: user.tenantId,
        action: 'auth.password_forgot.blocked',
        resourceType: 'user',
        resourceId: user.id,
        outcome: 'DENIED',
        newValues: { status: user.status },
        request,
      });
      return { message: 'If the account exists, a reset link has been issued.' };
    }
    const token = this.crypto.randomToken(32);
    await this.redis.client.set(`pwdreset:${this.crypto.sha256(token)}`, user.id, 'EX', 15 * 60);
    await this.dispatchAccountEmail(
      user,
      'auth.password_reset.token_link',
      'ExamNexus password reset',
      `Hello,\n\nUse this token to reset your ExamNexus password: ${token}\n\nLink: ${this.frontendOrigin()}/password/reset?token=${token}\n\nThis link expires in 15 minutes. If you did not request a password reset, please ignore this message.`,
    );
    if (this.config.get<string>('app.environment') === 'production') {
      return { message: 'If the account exists, a reset link has been issued.' };
    }
    return { token, message: 'Development token returned for end-to-end testing.' };
  }

  async resetPassword(token: string, newPassword: string, request?: RequestWithContext): Promise<{ success: true }> {
    const tokenHash = this.crypto.sha256(token);
    await this.rateLimit.consume('password-reset-redeem', `${request?.ip ?? 'unknown'}:${tokenHash}`, 10, 300);
    const key = `pwdreset:${tokenHash}`;
    const userId = await this.redis.client.get(key);
    if (!userId) throw new ForbiddenException({ code: ERROR_CODES.VALIDATION_ERROR, message: 'Reset link is invalid or expired' });
    const passwordHash = await this.crypto.hashSecret(newPassword);
    await this.prisma.withElevated((tx) =>
      tx.user.update({ where: { id: userId }, data: { passwordHash, passwordChangedAt: new Date(), mustChangePassword: false } }),
    );
    await this.sessions.revokeAllForUser(userId);
    await this.redis.client.del(key);
    return { success: true };
  }

  /**
   * Mobile-number recovery for every account type: the number must already be
   * registered on a user profile, a linked candidate or the primary admin's
   * organisation record. OTP state lives in Redis with its own expiry, so no
   * schema change is needed.
   */
  async requestMobilePasswordReset(
    mobile: string,
    request: RequestWithContext,
    countryCode?: string | null,
  ): Promise<{ message: string; expiresIn: number; code?: string }> {
    const normalized = this.normaliseMobile(mobile, countryCode);
    const identityKey = normalized ?? mobile.trim().toLowerCase();
    const identityHash = this.crypto.sha256(identityKey);
    const ip = request.ip ?? 'unknown';
    await this.rateLimit.consume('password-reset-request', `${ip}:${identityHash}`, 5, 15 * 60);
    await this.rateLimit.consume('password-reset-ip', ip, 30, 15 * 60);

    if (!normalized) {
      await this.audit.record({
        action: 'auth.password_reset.requested',
        resourceType: 'user',
        outcome: 'FAILURE',
        newValues: { reason: 'invalid_mobile_format' },
        request,
      });
      throw new BadRequestException({ code: ERROR_CODES.VALIDATION_ERROR, message: MOBILE_MISMATCH_MESSAGE });
    }

    const user = await this.findUserByRegisteredMobile(normalized);
    if (!user) {
      await this.audit.record({
        action: 'auth.password_reset.requested',
        resourceType: 'user',
        outcome: 'FAILURE',
        newValues: { reason: 'mobile_not_registered' },
        request,
      });
      throw new BadRequestException({ code: ERROR_CODES.VALIDATION_ERROR, message: MOBILE_MISMATCH_MESSAGE });
    }
    if (['BLACKLISTED', 'DISABLED', 'RESTRICTED'].includes(user.status)) {
      await this.audit.record({
        actorUserId: user.id,
        tenantId: user.tenantId,
        action: 'auth.password_reset.requested',
        resourceType: 'user',
        resourceId: user.id,
        outcome: 'DENIED',
        newValues: { reason: 'account_ineligible', status: user.status },
        request,
      });
      throw new ForbiddenException({
        code: ERROR_CODES.FORBIDDEN,
        message: 'This account is not currently eligible for mobile OTP password reset. Contact support.',
      });
    }

    // A per-number cap still applies when an attacker rotates source IPs.
    await this.rateLimit.consume('password-reset-mobile', identityHash, 5, 15 * 60);

    const cooldownKey = `pwdreset:otp:cooldown:${identityHash}`;
    const cooldownUntilRaw = await this.redis.client.get(cooldownKey);
    const cooldownUntil = Number(cooldownUntilRaw);
    if (cooldownUntilRaw !== null && (!Number.isFinite(cooldownUntil) || cooldownUntil > Date.now())) {
      throw new HttpException(
        {
          code: ERROR_CODES.RATE_LIMITED,
          message: 'Please wait before requesting another code.',
          details: { retryAfterSeconds: MOBILE_OTP_RESEND_SECONDS },
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const code = String(randomInt(10_000, 100_000));
    const otpKey = `pwdreset:otp:${identityHash}`;
    const codeHash = this.crypto.sha256(`${code}:${user.id}:${identityHash}`);
    const expiresAt = new Date(Date.now() + MOBILE_OTP_TTL_SECONDS * 1000).toISOString();
    // A resend starts a fresh OTP attempt window; stale failures must not be
    // allowed to consume a code the user has not received yet.
    await this.rateLimit.clearFailures('password-reset-otp', identityHash);
    await this.redis.client.set(
      otpKey,
      JSON.stringify({ userId: user.id, codeHash, expiresAt }),
      'EX',
      MOBILE_OTP_TTL_SECONDS,
    );
    await this.redis.client.set(
      cooldownKey,
      String(Date.now() + MOBILE_OTP_RESEND_SECONDS * 1000),
      'EX',
      MOBILE_OTP_RESEND_SECONDS,
    );

    // Use the existing notification pipeline so SMS delivery follows the
    // deployment's configured webhook/Twilio provider and stays auditable.
    // The persisted row deliberately omits the OTP; only the in-memory object
    // handed to the provider carries the secret, so a database read cannot
    // reveal a code that may still be valid.
    const notification = await this.prisma.withElevated((tx) =>
      tx.notification.create({
        data: {
          tenantId: user.tenantId,
          userId: user.id,
          channel: 'SMS',
          templateKey: 'auth.password_reset.otp',
          recipient: normalized,
          subject: null,
          body: 'Your ExamNexus password reset code was sent by SMS. It expires in 10 minutes.',
          status: 'PENDING',
        },
        select: {
          id: true,
          tenantId: true,
          channel: true,
          templateKey: true,
          recipient: true,
          subject: true,
          body: true,
          status: true,
        },
      }),
    );
    const delivered = await this.notifications.dispatch(
      {
        ...notification,
        body: `Your ExamNexus password reset code is ${code}. It expires in 10 minutes.`,
      },
      request,
    );
    const development = this.config.get<string>('app.environment') !== 'production';
    if (!delivered) {
      await this.redis.client.del(otpKey);
      await this.redis.client.del(cooldownKey);
      await this.audit.record({
        actorUserId: user.id,
        tenantId: user.tenantId,
        action: 'auth.password_reset.requested',
        resourceType: 'user',
        resourceId: user.id,
        outcome: 'FAILURE',
        newValues: { reason: 'sms_delivery_failed', notificationId: notification.id },
        request,
      });
      throw new ServiceUnavailableException({
        code: ERROR_CODES.INTERNAL_ERROR,
        message: 'Unable to send the verification code by SMS. Verify the SMS sender configuration and try again later.',
      });
    }
    // Only send the email copy after SMS succeeds and the OTP remains active in Redis.
    if (user.email) {
      try {
        const emailNotif = await this.prisma.withElevated((tx) =>
          tx.notification.create({
            data: {
              tenantId: user.tenantId,
              userId: user.id,
              channel: 'EMAIL',
              templateKey: 'auth.password_reset.otp.email',
              recipient: user.email,
              subject: 'ExamNexus Password Reset Verification Code',
              body: 'Your ExamNexus password reset code was sent by email. It expires in 10 minutes.',
              status: 'PENDING',
            },
            select: {
              id: true,
              tenantId: true,
              channel: true,
              templateKey: true,
              recipient: true,
              subject: true,
              body: true,
              status: true,
            },
          }),
        );
        await this.notifications.dispatch(
          {
            ...emailNotif,
            body: `Hello,\n\nYour ExamNexus password reset verification code is: ${code}\n\nThis 5-digit code expires in 10 minutes. If you did not request a password reset, please ignore this message.`,
          },
          request,
        );
      } catch (emailError) {
        this.logger.warn(`Failed to send password reset OTP email copy: ${emailError instanceof Error ? emailError.message : 'unknown'}`);
      }
    }

    await this.audit.record({
      actorUserId: user.id,
      tenantId: user.tenantId,
      action: 'auth.password_reset.requested',
      resourceType: 'user',
      resourceId: user.id,
      outcome: 'SUCCESS',
      newValues: { recipient: this.maskMobile(normalized), notificationId: notification.id, delivered },
      request,
    });
    return {
      message: 'Verification code sent.',
      expiresIn: MOBILE_OTP_TTL_SECONDS,
      ...(development ? { code } : {}),
    };
  }

  /** Consumes a valid OTP and issues a short-lived, single-use reset ticket. */
  async verifyMobilePasswordReset(
    mobile: string,
    code: string,
    request: RequestWithContext,
    countryCode?: string | null,
  ): Promise<{ ticket: string; expiresIn: number }> {
    const normalized = this.normaliseMobile(mobile, countryCode);
    if (!normalized) {
      throw new BadRequestException({ code: ERROR_CODES.VALIDATION_ERROR, message: MOBILE_MISMATCH_MESSAGE });
    }
    const identityHash = this.crypto.sha256(normalized);
    const ip = request.ip ?? 'unknown';
    await this.rateLimit.consume('password-reset-verify', `${ip}:${identityHash}`, 10, 300);

    const otpKey = `pwdreset:otp:${identityHash}`;
    const raw = await this.redis.client.get(otpKey);
    const stored = raw ? (JSON.parse(raw) as { userId?: string; codeHash?: string; expiresAt?: string }) : null;
    if (!stored?.userId || !stored.codeHash || !stored.expiresAt) {
      await this.rateLimit.recordFailure('password-reset-otp', identityHash, 15 * 60);
      await this.audit.record({
        action: 'auth.password_reset.otp_failed',
        resourceType: 'user',
        resourceId: stored?.userId ?? null,
        outcome: 'FAILURE',
        newValues: { reason: 'missing_or_consumed_otp' },
        request,
      });
      throw new ForbiddenException({ code: ERROR_CODES.VALIDATION_ERROR, message: 'Invalid or expired OTP' });
    }

    if (Date.parse(stored.expiresAt) <= Date.now()) {
      await this.redis.client.del(otpKey);
      await this.audit.record({
        actorUserId: stored.userId,
        action: 'auth.password_reset.otp_failed',
        resourceType: 'user',
        resourceId: stored.userId,
        outcome: 'FAILURE',
        newValues: { reason: 'otp_expired' },
        request,
      });
      throw new ForbiddenException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'The verification code has expired. Please request a new one.',
      });
    }

    const expectedHash = this.crypto.sha256(`${code}:${stored.userId}:${identityHash}`);
    if (!this.crypto.safeEqual(stored.codeHash, expectedHash)) {
      const failures = await this.rateLimit.recordFailure('password-reset-otp', identityHash, 15 * 60);
      if (failures >= MOBILE_OTP_MAX_ATTEMPTS) await this.redis.client.del(otpKey);
      await this.audit.record({
        actorUserId: stored.userId,
        action: 'auth.password_reset.otp_failed',
        resourceType: 'user',
        resourceId: stored.userId,
        outcome: 'FAILURE',
        newValues: { reason: 'invalid_code', failures },
        request,
      });
      throw new ForbiddenException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message:
          failures >= MOBILE_OTP_MAX_ATTEMPTS
            ? 'Too many incorrect codes. Please request a new code.'
            : 'Invalid or expired OTP',
      });
    }

    await this.rateLimit.clearFailures('password-reset-otp', identityHash);
    await this.redis.client.del(otpKey);
    const user = await this.findUserById(stored.userId);
    if (!user) {
      throw new ForbiddenException({ code: ERROR_CODES.VALIDATION_ERROR, message: 'Invalid or expired OTP' });
    }

    const ticket = this.crypto.randomToken(32);
    const ticketKey = `pwdreset:ticket:${this.crypto.sha256(ticket)}`;
    await this.redis.client.set(
      ticketKey,
      JSON.stringify({
        userId: user.id,
        mobileHash: identityHash,
        expiresAt: new Date(Date.now() + MOBILE_RESET_TICKET_TTL_SECONDS * 1000).toISOString(),
      }),
      'EX',
      MOBILE_RESET_TICKET_TTL_SECONDS,
    );
    await this.audit.record({
      actorUserId: user.id,
      tenantId: user.tenantId,
      action: 'auth.password_reset.otp_verified',
      resourceType: 'user',
      resourceId: user.id,
      outcome: 'SUCCESS',
      request,
    });
    return { ticket, expiresIn: MOBILE_RESET_TICKET_TTL_SECONDS };
  }

  /** The new password is written only after an OTP-issued ticket is verified. */
  async confirmMobilePasswordReset(
    mobile: string,
    ticket: string,
    newPassword: string,
    request: RequestWithContext,
    countryCode?: string | null,
  ): Promise<{ success: true }> {
    const normalized = this.normaliseMobile(mobile, countryCode);
    const identityHash = this.crypto.sha256(normalized ?? mobile.trim().toLowerCase());
    await this.rateLimit.consume(
      'password-reset-confirm',
      `${request.ip ?? 'unknown'}:${identityHash}`,
      10,
      300,
    );
    if (!normalized) {
      throw new BadRequestException({ code: ERROR_CODES.VALIDATION_ERROR, message: MOBILE_MISMATCH_MESSAGE });
    }

    const raw = await this.redis.client.getdel(`pwdreset:ticket:${this.crypto.sha256(ticket)}`);
    const payload = raw
      ? (JSON.parse(raw) as { userId?: string; mobileHash?: string; expiresAt?: string })
      : null;
    if (
      !payload?.userId ||
      payload.mobileHash !== identityHash ||
      !payload.expiresAt ||
      Date.parse(payload.expiresAt) <= Date.now()
    ) {
      await this.audit.record({
        action: 'auth.password_reset.completed',
        resourceType: 'user',
        resourceId: payload?.userId ?? null,
        outcome: 'FAILURE',
        newValues: { reason: 'invalid_or_expired_ticket' },
        request,
      });
      throw new ForbiddenException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Reset link is invalid or expired',
      });
    }

    const user = await this.findUserById(payload.userId);
    if (!user) {
      throw new ForbiddenException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Reset link is invalid or expired',
      });
    }
    const passwordHash = await this.crypto.hashSecret(newPassword);
    await this.prisma.withElevated((tx) =>
      tx.user.update({
        where: { id: user.id },
        data: { passwordHash, passwordChangedAt: new Date(), mustChangePassword: false },
      }),
    );
    await this.sessions.revokeAllForUser(user.id);
    await this.audit.record({
      actorUserId: user.id,
      tenantId: user.tenantId,
      action: 'auth.password_reset.completed',
      resourceType: 'user',
      resourceId: user.id,
      outcome: 'SUCCESS',
      request,
    });
    return { success: true };
  }

  async userView(userId: string, tenantId?: string | null): Promise<UserView> {
    const user = await this.findUserById(userId);
    if (!user) throw new UnauthorizedException({ code: ERROR_CODES.UNAUTHENTICATED, message: 'Account unavailable' });
    return this.userViewFromUser(user, tenantId);
  }

  async activity(userId: string, tenantId: string | null, canReadExamDetails: boolean, canReadStudentDetails: boolean) {
    const rows = tenantId
      ? await this.prisma.withTenant(tenantId, (tx) =>
          tx.auditLog.findMany({
            where: { tenantId, actorUserId: userId },
            orderBy: { createdAt: 'desc' },
            take: 100,
            select: { id: true, action: true, resourceType: true, resourceId: true, createdAt: true },
          }),
        )
      : await this.prisma.withElevated((tx) =>
          tx.auditLog.findMany({
            where: { tenantId: null, actorUserId: userId },
            orderBy: { createdAt: 'desc' },
            take: 100,
            select: { id: true, action: true, resourceType: true, resourceId: true, createdAt: true },
          }),
        );

    const attemptIds = canReadExamDetails || canReadStudentDetails ? rows
      .filter((row) => row.resourceType === 'attempt' && row.resourceId)
      .map((row) => row.resourceId!) : [];
    const attempts = tenantId && attemptIds.length
      ? await this.prisma.withTenant(tenantId, (tx) =>
          tx.examinationAttempt.findMany({
            where: { tenantId, id: { in: attemptIds } },
            select: {
              id: true,
              ...(canReadExamDetails ? { examination: { select: { title: true } } } : {}),
              ...(canReadStudentDetails
                ? { candidate: { select: { firstName: true, lastName: true, candidateCode: true } } }
                : {}),
            },
          }),
        )
      : [];
    const attemptById = new Map(attempts.map((attempt) => [attempt.id, attempt]));
    return rows.map((row) => {
      const attempt = row.resourceId ? attemptById.get(row.resourceId) : undefined;
      return {
        id: row.id,
        action: row.action,
        resourceType: row.resourceType,
        resourceId: row.resourceId,
        examTitle: canReadExamDetails && attempt && 'examination' in attempt
          ? attempt.examination?.title ?? null
          : null,
        studentName: canReadStudentDetails && attempt && 'candidate' in attempt
          ? `${attempt.candidate.firstName} ${attempt.candidate.lastName}`.trim()
          : null,
        studentCode: canReadStudentDetails && attempt && 'candidate' in attempt
          ? attempt.candidate.candidateCode
          : null,
        createdAt: row.createdAt.toISOString(),
      };
    });
  }

  async uploadAvatar(userId: string, dto: ProfileImageUploadDto): Promise<UserView> {
    const image = decodeProfileImage(dto.contentBase64, dto.mimeType);
    const objectKey = `avatar_${randomUUID()}.${image.extension}`;
    const storage = getStorageAdapter(this.config);
    await storage.put(userId, objectKey, image.bytes);

    let previousKey: string | null = null;
    try {
      await this.prisma.withElevated(async (tx) => {
        const profile = await tx.userProfile.findUnique({
          where: { userId },
          select: { avatarKey: true },
        });
        previousKey = profile?.avatarKey ?? null;
        await tx.userProfile.upsert({
          where: { userId },
          create: { userId, avatarKey: objectKey },
          update: { avatarKey: objectKey },
        });
      });
    } catch (error) {
      await storage.delete(userId, objectKey);
      throw error;
    }

    if (previousKey && previousKey !== objectKey) {
      try {
        await storage.delete(userId, previousKey);
      } catch (error) {
        await this.prisma.withElevated((tx) =>
          tx.userProfile.update({ where: { userId }, data: { avatarKey: previousKey } }),
        );
        await storage.delete(userId, objectKey);
        throw error;
      }
    }
    return this.userView(userId);
  }

  async deleteAvatar(userId: string): Promise<UserView> {
    const storage = getStorageAdapter(this.config);
    const profile = await this.prisma.withElevated((tx) =>
      tx.userProfile.findUnique({ where: { userId }, select: { avatarKey: true } }),
    );
    if (!profile?.avatarKey) return this.userView(userId);

    await this.prisma.withElevated((tx) =>
      tx.userProfile.update({ where: { userId }, data: { avatarKey: null } }),
    );
    try {
      await storage.delete(userId, profile.avatarKey);
    } catch (error) {
      await this.prisma.withElevated((tx) =>
        tx.userProfile.update({ where: { userId }, data: { avatarKey: profile.avatarKey } }),
      );
      throw error;
    }
    return this.userView(userId);
  }

  async readAvatar(userId: string): Promise<{ bytes: Buffer; mimeType: string }> {
    const profile = await this.prisma.withElevated((tx) =>
      tx.userProfile.findUnique({ where: { userId }, select: { avatarKey: true } }),
    );
    if (!profile?.avatarKey) {
      throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Profile image not found' });
    }
    const bytes = await getStorageAdapter(this.config).get(userId, profile.avatarKey);
    return { bytes, mimeType: profileImageMimeType(profile.avatarKey) };
  }

  /**
   * Builds the public view from an already-loaded user. Login paths reuse the
   * row they just fetched instead of issuing a second heavy `findUserById` on a
   * high-latency connection.
   */
  private async userViewFromUser(user: AuthUser, tenantIdOverride?: string | null): Promise<UserView> {
    const activeMemberships = user.memberships.filter((membership) => membership.status === 'ACTIVE');
    const tenantId =
      activeMemberships.find((membership) => membership.tenantId === tenantIdOverride)?.tenantId ??
      activeMemberships.find((membership) => membership.isPrimary)?.tenantId ??
      activeMemberships[0]?.tenantId ??
      null;
    const assignments = tenantId
      ? await this.prisma.withElevated(
          (tx) =>
            tx.userRole.findMany({
              where: { tenantId, userId: user.id },
              include: { role: { include: { permissions: { include: { permission: true } } } } },
            }),
          { transaction: false },
        )
      : [];
    const membership = tenantId
      ? await this.prisma.withElevated((tx) =>
          tx.organisationMembership.findFirst({
            where: { userId: user.id, tenantId, status: 'ACTIVE' },
            include: { department: { select: { code: true } } },
          }),
        )
      : null;
    const globalPermissions = permissionsForGlobalRole(user.globalRole);
    const permissions =
      globalPermissions ??
      [...new Set(assignments.flatMap((item) => item.role.permissions.map((link) => link.permission.key)))];
    return {
      id: user.id,
      email: user.email,
      username: user.username,
      status: user.status,
      globalRole: user.globalRole,
      tenantId,
      tenantRoles: assignments.map((item) => item.role.name),
      permissions,
      mfaEnabled: user.mfaMethods.some((method) => method.enabled),
      mustChangePassword: Boolean((user as { mustChangePassword?: boolean }).mustChangePassword),
      profile: user.profile
        ? {
            firstName: user.profile.firstName,
            lastName: user.profile.lastName,
            designation: user.profile.designation,
            departmentCode: membership?.department?.code ?? null,
            avatarKey: user.profile.avatarKey,
          }
        : null,
    };
  }

  private async issueLogin(
    user: AuthUser,
    method: AuthMethod,
    request: Request,
    skipMfa = false,
    tenantIdOverride?: string | null,
  ): Promise<AuthOutcome<LoginResult>> {
    const activeMemberships = user.memberships.filter((membership) => membership.status === 'ACTIVE');
    const tenantId =
      activeMemberships.find((membership) => membership.tenantId === tenantIdOverride)?.tenantId ??
      activeMemberships.find((membership) => membership.isPrimary)?.tenantId ??
      activeMemberships[0]?.tenantId ??
      null;
    if (!skipMfa && user.mfaMethods.some((item) => item.enabled && item.type === 'TOTP')) {
      return {
        result: {
          status: 'MFA_REQUIRED',
          challengeToken: await this.tokens.signChallenge(user.id, method, tenantId),
          expiresIn: 300,
          totpConfigured: true,
        },
      };
    }
    const session = await this.withTransientDbRetry(() =>
      this.sessions.create(user.id, tenantId, method, request, { transaction: false }),
    );
    const userView = await this.withTransientDbRetry(() => this.userViewFromUser(user, tenantId));
    return {
      result: {
        status: 'AUTHENTICATED',
        accessToken: this.tokens.signAccess({
          userId: user.id,
          sessionId: session.session.id,
          tenantId,
          authMethod: method,
        }),
        expiresIn: ACCESS_TOKEN_TTL_SECONDS,
        user: userView,
      },
      refreshToken: session.token,
    };
  }

  private isTransientDbError(error: unknown): boolean {
    const code = (error as { code?: string } | null)?.code;
    // P2024 = timed out acquiring a connection from the Prisma pool.
    if (code === 'P1001' || code === 'P1002' || code === 'P1008' || code === 'P1017' || code === 'P2024') {
      return true;
    }
    const message = error instanceof Error ? error.message : String(error);
    return /Can't reach database server|Connection timed out|Server has closed the connection|Transaction API error|fetching a new connection from the connection pool|Unable to start a transaction/i.test(
      message,
    );
  }

  private async withTransientDbRetry<T>(work: () => Promise<T>, attempts = 3): Promise<T> {
    let lastError: unknown;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      try {
        return await work();
      } catch (error) {
        lastError = error;
        if (!this.isTransientDbError(error) || attempt === attempts) throw error;
        this.logger.warn(
          `Transient database error during auth operation; retrying (${attempt}/${attempts})`,
          error instanceof Error ? error.stack : String(error),
        );
        // Prisma evicts a broken pooled connection on failure, and the
        // PrismaService keep-alive refreshes the pool in the background, so the
        // retry can use a fresh connection without tearing down the whole pool.
        await new Promise((resolve) => setTimeout(resolve, 200 * attempt));
      }
    }
    throw lastError;
  }

  /**
   * Converts an exhausted transient-database retry into a clear 503 so the
   * client shows "temporarily unavailable" instead of hanging or a generic 500.
   * Non-database errors (invalid credentials, validation) pass through.
   */
  private async withAvailabilityGuard<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (this.isTransientDbError(error)) {
        this.logger.error(
          'Authentication database unavailable',
          error instanceof Error ? error.stack : String(error),
        );
        throw new ServiceUnavailableException({
          code: ERROR_CODES.INTERNAL_ERROR,
          message: 'The authentication service is temporarily unavailable. Please try again in a moment.',
        });
      }
      throw error;
    }
  }

  /**
   * Runs best-effort bookkeeping that must never block the caller's response.
   * A bounded wait keeps a degraded database link from turning a fast 401 into
   * a hang while still letting the write complete under normal conditions.
   */
  private async bestEffort(label: string, work: Promise<unknown>, timeoutMs = 3_000): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        work,
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error(`${label} timed out after ${timeoutMs}ms`)), timeoutMs);
        }),
      ]);
    } catch (error) {
      this.logger.warn(
        `${label} failed; continuing`,
        error instanceof Error ? error.stack : String(error),
      );
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private async onSuccess(
    user: AuthUser,
    scope: string,
    key: string,
    request: RequestWithContext,
    method?: AuthMethod,
    metadata?: Record<string, unknown>,
  ): Promise<void> {
    await this.rateLimit.clearFailures(scope, key);
    try {
      await this.prisma.withElevated(
        async (tx) => {
          await tx.user.update({
            where: { id: user.id },
            data: {
              status: 'ACTIVE',
              failedLoginCount: 0,
              lockedUntil: null,
              lastLoginAt: new Date(),
              lastLoginIp: request.ip ?? null,
            },
          });
          if (user.lastLoginIp && user.lastLoginIp !== request.ip) {
            const alert = await tx.securityAlert.create({
              data: {
                tenantId: user.tenantId,
                severity: 'LOW',
                category: 'NEW_LOGIN_LOCATION',
                title: 'Login from a new IP address',
                description: `Previous IP ${user.lastLoginIp}, current IP ${request.ip ?? 'unknown'}`,
                source: 'auth-service',
              },
            });
            // Best-effort alerting. Dynamic import keeps this the only edit to the
            // auth service; the process-local hook is registered by AdminModule.
            const { dispatchSecurityAlertCreated } = await import('../../common/services/alert-dispatch.service');
            await dispatchSecurityAlertCreated(alert, request);
          }
        },
        // Best-effort bookkeeping: each statement stands alone, so avoid the
        // extra BEGIN/COMMIT round trips on a high-latency TiDB link.
        { transaction: false },
      );
    } catch (error) {
      this.logger.warn(
        `Post-login state update failed for user ${user.id}; continuing with authentication`,
        error instanceof Error ? error.stack : String(error),
      );
    }
    try {
      await this.authEvents.record({
        userId: user.id,
        tenantId: user.tenantId,
        email: user.email,
        method: method ?? (scope === 'pin' ? 'PIN' : scope === 'mfa' ? 'TOTP' : 'PASSWORD'),
        outcome: 'SUCCESS',
        request,
        ...(metadata ? { metadata } : {}),
      });
    } catch (error) {
      this.logger.warn(
        `Auth success event recording failed for user ${user.id}; continuing with authentication`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  /** Auth-event metadata never carries the raw Google ID token. */
  private async recordFirebaseFailure(
    request: RequestWithContext,
    details: {
      userId?: string | null;
      tenantId?: string | null;
      email?: string | null;
      reason: string;
    },
  ): Promise<void> {
    await this.authEvents.record({
      userId: details.userId ?? null,
      tenantId: details.tenantId ?? null,
      email: details.email ?? null,
      method: 'GOOGLE',
      outcome: 'FAILURE',
      request,
      metadata: { reason: details.reason },
    });
  }

  private async registerFailure(
    user: AuthUser,
    scope: string,
    key: string,
    request: RequestWithContext,
  ): Promise<void> {
    const count = await this.rateLimit.recordFailure(scope, key, 15 * 60);
    if (count >= MAX_FAILED_ATTEMPTS) {
      await this.prisma.withElevated(
        (tx) =>
          tx.user.update({
            where: { id: user.id },
            data: { failedLoginCount: count, lockedUntil: new Date(Date.now() + LOCK_MINUTES * 60_000), status: 'LOCKED' },
          }),
        { transaction: false },
      );
      await this.audit.record({
        actorUserId: user.id,
        tenantId: user.tenantId,
        action: 'auth.account_locked',
        resourceType: 'user',
        resourceId: user.id,
        outcome: 'FAILURE',
        request,
      });
    } else {
      await this.prisma.withElevated(
        (tx) => tx.user.update({ where: { id: user.id }, data: { failedLoginCount: count } }),
        { transaction: false },
      );
    }
  }

  private async registerPinFailure(
    user: AuthUser,
    key: string,
    request: RequestWithContext,
  ): Promise<void> {
    const count = await this.rateLimit.recordFailure('pin', key, 15 * 60);
    if (!user.superAdminPin) return;
    await this.prisma.withElevated(
      (tx) =>
        tx.superAdminCredential.update({
          where: { userId: user.id },
          data: {
            failedAttempts: count,
            ...(count >= MAX_FAILED_ATTEMPTS
              ? { lockedUntil: new Date(Date.now() + LOCK_MINUTES * 60_000) }
              : {}),
          },
        }),
      { transaction: false },
    );
    if (count >= MAX_FAILED_ATTEMPTS) {
      await this.audit.record({
        actorUserId: user.id,
        action: 'auth.pin_locked',
        resourceType: 'super_admin_credential',
        outcome: 'FAILURE',
        request,
      });
    }
  }

  /** A lockout is valid only while its deadline is in the future. */
  private isLocked(user: AuthUser): boolean {
    if (user.status !== 'LOCKED') return false;
    return user.lockedUntil ? user.lockedUntil > new Date() : true;
  }

  /**
   * Automatically lifts expired login lockouts, expired non-removable
   * restrictions, and expired six-month disablements. Blacklisted accounts
   * never auto-expire.
   */
  private async expireLock(user: AuthUser): Promise<AuthUser> {
    const now = new Date();
    if (user.status === 'RESTRICTED' && user.restrictedUntil && user.restrictedUntil <= now) {
      const updated = await this.prisma.withElevated(
        async (tx) => {
          const row = await tx.user.update({
            where: { id: user.id },
            data: {
              status: 'ACTIVE',
              restrictedAt: null,
              restrictedUntil: null,
              restrictionReason: null,
              restrictedBy: null,
              lockedUntil: null,
              failedLoginCount: 0,
            },
          });
          if ((tx as unknown as { userStatusHistory?: { create: (args: unknown) => Promise<unknown> } }).userStatusHistory) {
            await tx.userStatusHistory.create({
              data: {
                userId: user.id,
                tenantId: user.tenantId,
                action: 'AUTO_RESTORE_RESTRICTION',
                previousStatus: 'RESTRICTED',
                newStatus: 'ACTIVE',
                reason: 'Restriction period expired automatically.',
                effectiveFrom: now,
              },
            });
          }
          return row;
        },
        { transaction: false },
      );
      await this.rateLimit.clearUserFailures?.({ userId: user.id, email: user.email, username: user.username });
      return { ...user, ...updated };
    }
    if (user.status === 'DISABLED' && user.disabledUntil && user.disabledUntil <= now) {
      const updated = await this.prisma.withElevated(
        async (tx) => {
          const row = await tx.user.update({
            where: { id: user.id },
            data: {
              status: 'ACTIVE',
              disabledAt: null,
              disabledUntil: null,
              disableReason: null,
              disabledBy: null,
              lockedUntil: null,
              failedLoginCount: 0,
            },
          });
          if ((tx as unknown as { userStatusHistory?: { create: (args: unknown) => Promise<unknown> } }).userStatusHistory) {
            await tx.userStatusHistory.create({
              data: {
                userId: user.id,
                tenantId: user.tenantId,
                action: 'AUTO_RESTORE_DISABLE',
                previousStatus: 'DISABLED',
                newStatus: 'ACTIVE',
                reason: 'Six-month disablement period expired automatically.',
                effectiveFrom: now,
              },
            });
          }
          return row;
        },
        { transaction: false },
      );
      await this.rateLimit.clearUserFailures?.({ userId: user.id, email: user.email, username: user.username });
      return { ...user, ...updated };
    }
    if (user.status !== 'LOCKED' || !user.lockedUntil || user.lockedUntil > now) {
      return user;
    }
    const updated = await this.prisma.withElevated(
      (tx) =>
        tx.user.update({
          where: { id: user.id },
          data: { status: 'ACTIVE', lockedUntil: null, failedLoginCount: 0 },
        }),
      { transaction: false },
    );
    // The DB deadline has passed, but Redis counters may still be at the lock
    // threshold; clear them so a single later mistake cannot re-lock instantly.
    await this.rateLimit.clearUserFailures?.({ userId: user.id, email: user.email, username: user.username });
    return { ...user, ...updated };
  }

  private isPinLocked(credential: { lockedUntil: Date | null }): boolean {
    return Boolean(credential.lockedUntil && credential.lockedUntil > new Date());
  }

  private normaliseMobile(value: string | null | undefined, countryCode?: string | null): string | null {
    return normaliseMobileNumber(value, countryCode);
  }

  private mobileMatches(stored: string | null | undefined, normalized: string): boolean {
    return mobileNumberMatches(stored, normalized);
  }

  /** Audit never stores a full phone number or an OTP. */
  private maskMobile(normalized: string): string {
    return `${normalized.slice(0, 3)}${'*'.repeat(Math.max(0, normalized.length - 5))}${normalized.slice(-2)}`;
  }

  /**
   * A number identifies exactly one account, otherwise it is treated as not
   * registered. Candidates are linked through `Candidate.userId`; platform
   * users use `UserProfile.phone`; the organisation number belongs only to its
   * primary administrator.
   *
   * Candidate rows are selected with a digits-only SQL comparison so legacy
   * values containing spaces, dashes or brackets still match. When a test or
   * non-SQL transaction double is used, the typed `contains` query is the
   * fallback.
   */
  private async findUserByRegisteredMobile(normalized: string): Promise<AuthUser | null> {
    const suffix = normalized.replace(/\D/g, '').slice(-7);
    const matches = await this.prisma.withElevated(async (tx) => {
      const hasRaw = typeof (tx as unknown as { $queryRaw?: unknown }).$queryRaw === 'function';

      let profileRows: Array<{ userId: string; phone: string | null }> = [];
      let candidates: Array<{ userId: string | null; phone: string | null }> = [];
      let organisations: Array<{ id: string; contactPhone: string | null }> = [];

      if (hasRaw) {
        const compact = (column: string): Prisma.Sql => Prisma.sql`
          REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(${Prisma.raw(column)}, ' ', ''), '-', ''), '(', ''), ')', ''), '.', '')`;
        const pattern = `%${suffix}%`;
        const profileMatches = await tx.$queryRaw<Array<{ userId: string; phone: string }>>(Prisma.sql`
          SELECT p.userId AS userId, p.phone AS phone
          FROM user_profiles p
          JOIN users u ON u.id = p.userId
          WHERE u.deletedAt IS NULL
            AND p.phone IS NOT NULL
            AND ${compact('p.phone')} LIKE ${pattern}
        `);
        const candidateMatches = await tx.$queryRaw<Array<{ userId: string | null; phone: string | null }>>(Prisma.sql`
          SELECT c.userId AS userId, c.phone AS phone
          FROM candidates c
          JOIN users u ON u.id = c.userId
          WHERE u.deletedAt IS NULL
            AND c.userId IS NOT NULL
            AND c.phone IS NOT NULL
            AND ${compact('c.phone')} LIKE ${pattern}
        `);
        const organisationMatches = await tx.$queryRaw<Array<{ id: string; contactPhone: string | null }>>(Prisma.sql`
          SELECT id, contactPhone
          FROM organisations
          WHERE deletedAt IS NULL
            AND contactPhone IS NOT NULL
            AND ${compact('contactPhone')} LIKE ${pattern}
        `);
        profileRows = profileMatches;
        candidates = candidateMatches;
        organisations = organisationMatches;
      } else {
        const profileUsers = await tx.user.findMany({
          where: { deletedAt: null, profile: { phone: { contains: suffix } } },
          include: USER_INCLUDE,
        });
        profileRows = profileUsers.map((user) => ({ userId: user.id, phone: user.profile?.phone ?? null }));
        candidates = await tx.candidate.findMany({
          where: { phone: { contains: suffix }, userId: { not: null } },
          select: { userId: true, phone: true },
        });
        organisations = await tx.organisation.findMany({
          where: { deletedAt: null, contactPhone: { contains: suffix } },
          select: { id: true, contactPhone: true },
        });
      }

      const matchedIds = new Set<string>();
      for (const row of profileRows) {
        if (this.mobileMatches(row.phone, normalized)) matchedIds.add(row.userId);
      }
      for (const candidate of candidates) {
        if (candidate.userId && this.mobileMatches(candidate.phone, normalized)) {
          matchedIds.add(candidate.userId);
        }
      }
      if (organisations.length) {
        const memberships = await tx.organisationMembership.findMany({
          where: {
            tenantId: { in: organisations.map((organisation) => organisation.id) },
            isPrimary: true,
            status: 'ACTIVE',
            user: { deletedAt: null },
          },
          select: { userId: true, tenantId: true },
        });
        for (const membership of memberships) {
          const organisation = organisations.find((row) => row.id === membership.tenantId);
          if (organisation && this.mobileMatches(organisation.contactPhone, normalized)) {
            matchedIds.add(membership.userId);
          }
        }
      }
      return matchedIds;
    });

    if (matches.size !== 1) return null;
    return this.findUserById([...matches][0]!);
  }

  /** Platform accounts have no tenant. Tenant accounts need an approved organisation. */
  private async assertApprovedOrganisation(user: AuthUser, tenantIdOverride?: string | null): Promise<void> {
    const activeMemberships = user.memberships.filter((membership) => membership.status === 'ACTIVE');
    const tenantId =
      activeMemberships.find((membership) => membership.tenantId === tenantIdOverride)?.tenantId ??
      activeMemberships.find((membership) => membership.isPrimary)?.tenantId ??
      activeMemberships[0]?.tenantId;
    if (!tenantId) return;
    const approved = await this.prisma.withElevated((tx) =>
      tx.organisation.findFirst({
        where: { id: tenantId, status: 'APPROVED', deletedAt: null },
        select: { id: true },
      }),
    );
    if (!approved) {
      throw new ForbiddenException({
        code: ERROR_CODES.FORBIDDEN,
        message: 'Organisation access requires an approved, active registration',
      });
    }
  }

  private async validateOrganisationLoginContext(
    user: AuthUser,
    dto: LoginDto,
  ): Promise<string | null | false> {
    if (!dto.accountType) return null;
    if (user.globalRole) return false;

    const membership = await this.prisma.withElevated((tx) =>
      tx.organisationMembership.findFirst({
        where: {
          userId: user.id,
          status: 'ACTIVE',
          ...(dto.organisationSlug
            ? { organisation: { slug: dto.organisationSlug.trim().toLowerCase(), deletedAt: null } }
            : { isPrimary: true }),
        },
        include: { department: { select: { code: true } } },
      }),
    );
    if (!membership) return false;

    if (dto.accountType === 'ORG_ADMIN') {
      const assignment = await this.prisma.withElevated((tx) =>
        tx.userRole.findFirst({
          where: {
            tenantId: membership.tenantId,
            userId: user.id,
            role: { name: 'ORG_ADMIN', isSystem: true },
          },
          select: { id: true },
        }),
      );
      return assignment ? membership.tenantId : false;
    }

    if (!dto.organisationSlug || !dto.roleName?.trim() || !dto.departmentCode) return false;
    if (membership.department?.code !== dto.departmentCode) return false;
    const role = await this.prisma.withElevated((tx) =>
      tx.userRole.findFirst({
        where: {
          tenantId: membership.tenantId,
          userId: user.id,
          role: { name: dto.roleName!.trim() },
        },
        select: { id: true },
      }),
    );
    return role ? membership.tenantId : false;
  }

  private async findUser(rawIdentifier: string, organisationSlug?: string): Promise<AuthUser | null> {
    const identifier = rawIdentifier.trim().toLowerCase();
    const trimmed = rawIdentifier.trim();
    const user = await this.prisma.withElevated((tx) =>
      tx.user.findFirst({
        where: {
          deletedAt: null,
          ...(organisationSlug
            ? {
                memberships: {
                  some: {
                    status: 'ACTIVE',
                    organisation: { slug: organisationSlug, deletedAt: null },
                  },
                },
              }
            : {}),
          OR: [
            { email: identifier },
            { username: identifier },
            // Organisations sign in with the official email even when the
            // primary administrator was created with a different address.
            {
              memberships: {
                some: {
                  isPrimary: true,
                  status: 'ACTIVE',
                  organisation: { officialEmail: identifier, deletedAt: null },
                },
              },
            },
          ],
        },
        include: { profile: true, mfaMethods: true, superAdminPin: true, memberships: true, recoveryCodes: true },
      }),
    );
    if (user) {
      // If this user is linked to a candidate and signed in with username/email, verify org identifier policy if configured.
      return this.expireLock(user);
    }

    const candidates = await this.prisma.withElevated(async (tx) => {
      const delegate = (tx as unknown as {
        candidate?: {
          findMany: (args: unknown) => Promise<
            Array<{
              id: string;
              userId: string | null;
              email: string;
              candidateCode: string;
              studentId: string | null;
              rollNumber: string | null;
              registrationNumber: string | null;
              username: string | null;
              organisation: { slug: string; studentLoginConfig: unknown };
            }>
          >;
        };
      }).candidate;
      if (!delegate?.findMany) return [];
      return delegate.findMany({
        where: {
          userId: { not: null },
          status: 'ACTIVE',
          organisation: {
            status: 'APPROVED',
            deletedAt: null,
            ...(organisationSlug ? { slug: organisationSlug } : {}),
          },
          OR: [
            { candidateCode: trimmed },
            { studentId: trimmed },
            { rollNumber: trimmed },
            { registrationNumber: trimmed },
            { username: identifier },
            { email: identifier },
          ],
        },
        select: {
          id: true,
          userId: true,
          email: true,
          candidateCode: true,
          studentId: true,
          rollNumber: true,
          registrationNumber: true,
          username: true,
          organisation: { select: { slug: true, studentLoginConfig: true } },
        },
        take: 10,
      });
    });

    if (!candidates.length) return null;

    const allowedMatches = candidates.filter((candidate) => {
      const cfg = normalizeStudentLoginConfig(candidate.organisation.studentLoginConfig);
      const allowed = new Set(cfg.allowedIdentifiers);
      const eq = (a: string | null | undefined, b: string) => Boolean(a && a.trim().toLowerCase() === b.toLowerCase());
      return (
        (allowed.has('EMAIL') && eq(candidate.email, identifier)) ||
        (allowed.has('USERNAME') && eq(candidate.username, identifier)) ||
        (allowed.has('STUDENT_ID') && eq(candidate.studentId, trimmed)) ||
        (allowed.has('ROLL_NUMBER') && eq(candidate.rollNumber, trimmed)) ||
        (allowed.has('REGISTRATION_NUMBER') && eq(candidate.registrationNumber, trimmed)) ||
        (allowed.has('CANDIDATE_CODE') && eq(candidate.candidateCode, trimmed))
      );
    });

    if (!allowedMatches.length) {
      throw new ForbiddenException({
        code: ERROR_CODES.FORBIDDEN,
        message: 'This login identifier type is disabled by your organisation',
      });
    }

    const distinctUsers = [...new Set(allowedMatches.map((c) => c.userId).filter((id): id is string => Boolean(id)))];
    if (distinctUsers.length > 1) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Multiple organisations match this student identifier. Enter your organisation code/slug to sign in.',
      });
    }

    return distinctUsers[0] ? this.findUserById(distinctUsers[0]) : null;
  }

  /** Google linking matches the verified email only, never a username. */
  private async findUserByEmail(email: string): Promise<AuthUser | null> {
    const user = await this.prisma.withElevated((tx) =>
      tx.user.findFirst({
        where: { email, deletedAt: null },
        include: { profile: true, mfaMethods: true, superAdminPin: true, memberships: true, recoveryCodes: true },
      }),
    );
    return user ? this.expireLock(user) : null;
  }

  /** The dedicated admin endpoint never accepts an identifier from the client. */
  private async findAdminUser(): Promise<AuthUser | null> {
    const user = await this.prisma.withElevated(
      (tx) =>
        tx.user.findFirst({
          where: { globalRole: 'SUPER_ADMIN', deletedAt: null },
          orderBy: { createdAt: 'asc' },
          include: {
            profile: true,
            mfaMethods: true,
            superAdminPin: true,
            memberships: true,
            recoveryCodes: true,
          },
        }),
      { transaction: false },
    );
    return user ? this.expireLock(user) : null;
  }

  private async findUserById(id: string): Promise<AuthUser | null> {
    const user = await this.prisma.withElevated(
      (tx) =>
        tx.user.findFirst({
          where: { id, deletedAt: null },
          include: {
            profile: true,
            mfaMethods: true,
            superAdminPin: true,
            memberships: true,
            recoveryCodes: true,
          },
        }),
      { transaction: false },
    );
    return user ? this.expireLock(user) : null;
  }
}
