import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpException,
  Param,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ConfigService } from '@nestjs/config';
import type { CookieOptions, Request, Response } from 'express';
import { ERROR_CODES, PERMISSIONS } from '@examnexus/shared';
import { Public } from '../../common/decorators/public.decorator';
import { CurrentPrincipal } from '../../common/decorators/current-principal.decorator';
import type { Principal } from '@examnexus/shared';
import type { RequestWithContext } from '../../common/middleware/request-context.middleware';
import { AuthService } from './auth.service';
import { ProfileImageUploadDto } from '../../common/dto/profile-image.dto';
import { SessionService, REFRESH_TOKEN_TTL_SECONDS } from './session.service';
import {
  AdminLoginDto,
  ChangeAdminCredentialsDto,
  ChangePasswordDto,
  ConfirmMobilePasswordResetDto,
  FirebaseLoginDto,
  FirstLoginPasswordChangeDto,
  ForgotPasswordDto,
  LoginDto,
  MfaConfirmDto,
  MfaVerifyDto,
  PinLoginDto,
  RequestMobilePasswordResetDto,
  ResetPasswordDto,
  StepUpDto,
  VerifyEmailDto,
  VerifyMobilePasswordResetDto,
  VerifyPhoneDto,
} from './dto/auth.dto';

const REFRESH_COOKIE = 'ex_refresh';

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly sessions: SessionService,
    private readonly config: ConfigService,
  ) {}

  @Public()
  @Post('login')
  @ApiOperation({ summary: 'Password login for every account type' })
  async login(@Body() dto: LoginDto, @Req() request: RequestWithContext, @Res({ passthrough: true }) response: Response) {
    const outcome = await this.auth.login(dto, request);
    if (outcome.refreshToken) this.setRefreshCookie(response, outcome.refreshToken);
    return outcome.result;
  }

  @Public()
  @Post('firebase')
  @ApiOperation({ summary: 'Google organisation sign-in with a Firebase ID token' })
  async firebaseLogin(
    @Body() dto: FirebaseLoginDto,
    @Req() request: RequestWithContext,
    @Res({ passthrough: true }) response: Response,
  ) {
    const outcome = await this.auth.firebaseLogin(dto, request);
    if (outcome.refreshToken) this.setRefreshCookie(response, outcome.refreshToken);
    return outcome.result;
  }

  @Public()
  @Post('pin')
  @ApiOperation({ summary: 'Dedicated Super Admin PIN login (requires MFA)' })
  async pinLogin(@Body() dto: PinLoginDto, @Req() request: RequestWithContext, @Res({ passthrough: true }) response: Response) {
    const outcome = await this.auth.pinLogin(dto, request);
    if (outcome.refreshToken) this.setRefreshCookie(response, outcome.refreshToken);
    return outcome.result;
  }

  @Public()
  @Post('admin/login')
  @ApiOperation({ summary: 'Super Admin login with one secret (password or PIN)' })
  async adminLogin(@Body() dto: AdminLoginDto, @Req() request: RequestWithContext, @Res({ passthrough: true }) response: Response) {
    const outcome = await this.auth.adminLogin(dto, request);
    if (outcome.refreshToken) this.setRefreshCookie(response, outcome.refreshToken);
    return outcome.result;
  }

  @Post('admin/credentials')
  @ApiOperation({ summary: 'Change the Super Admin password and/or PIN' })
  async changeAdminCredentials(
    @Body() dto: ChangeAdminCredentialsDto,
    @CurrentPrincipal() principal: Principal,
    @Req() request: RequestWithContext,
  ) {
    return this.auth.changeAdminCredentials(principal.userId, dto, principal, request);
  }

  @Public()
  @Post('mfa/verify')
  @ApiOperation({ summary: 'Complete an MFA challenge with TOTP or a recovery code' })
  async verifyMfa(
    @Body() dto: MfaVerifyDto,
    @Req() request: RequestWithContext,
    @Res({ passthrough: true }) response: Response,
  ) {
    const outcome = await this.auth.verifyMfa(dto, request);
    this.setRefreshCookie(response, outcome.refreshToken ?? '');
    return outcome.result;
  }

  @Public()
  @Post('refresh')
  @ApiOperation({ summary: 'Rotate the refresh cookie and issue a new access token' })
  async refresh(@Req() request: Request, @Res({ passthrough: true }) response: Response) {
    this.assertOrigin(request);
    const token = this.readRefreshCookie(request);
    try {
      const outcome = await this.auth.refresh(token, request);
      this.setRefreshCookie(response, outcome.refreshToken ?? '');
      return outcome.result;
    } catch (error) {
      if (error instanceof HttpException && (error.getStatus() === 401 || error.getStatus() === 403)) {
        this.clearRefreshCookie(response);
      }
      throw error;
    }
  }

  @Post('logout')
  @ApiOperation({ summary: 'Revoke the current session' })
  async logout(
    @CurrentPrincipal() principal: Principal,
    @Req() request: RequestWithContext,
    @Res({ passthrough: true }) response: Response,
  ) {
    await this.auth.logout(principal.sessionId ?? '', request);
    this.clearRefreshCookie(response);
    return { success: true };
  }

  @Get('me')
  @ApiOperation({ summary: 'Current authenticated user' })
  async me(@CurrentPrincipal() principal: Principal) {
    return this.auth.userView(principal.userId, principal.tenantId);
  }

  @Get('activity')
  @ApiOperation({ summary: 'Recent actions by the authenticated account' })
  async activity(@CurrentPrincipal() principal: Principal) {
    const readable = new Set([
      PERMISSIONS.ORG_EXAMINATIONS_READ,
      PERMISSIONS.ORG_CANDIDATES_READ,
      PERMISSIONS.ORG_EVALUATION_READ,
      PERMISSIONS.ORG_EVALUATION_MANAGE,
      PERMISSIONS.ORG_PROCTORING_READ,
      '*',
    ]);
    const canReadExamDetails = principal.permissions.some((permission) => readable.has(permission));
    const canReadStudentDetails = [
      PERMISSIONS.ORG_CANDIDATES_READ,
      PERMISSIONS.ORG_EVALUATION_READ,
      PERMISSIONS.ORG_EVALUATION_MANAGE,
      PERMISSIONS.ORG_PROCTORING_READ,
      '*',
    ].some((permission) => principal.permissions.includes(permission));
    return this.auth.activity(principal.userId, principal.tenantId, canReadExamDetails, canReadStudentDetails);
  }

  @Post('me/avatar')
  @ApiOperation({ summary: 'Upload or replace the current user profile image (max 2 MB)' })
  uploadAvatar(
    @Body() dto: ProfileImageUploadDto,
    @CurrentPrincipal() principal: Principal,
  ) {
    return this.auth.uploadAvatar(principal.userId, dto);
  }

  @Delete('me/avatar')
  @ApiOperation({ summary: 'Remove the current user profile image' })
  deleteAvatar(@CurrentPrincipal() principal: Principal) {
    return this.auth.deleteAvatar(principal.userId);
  }

  @Public()
  @Get('users/:id/avatar')
  @ApiOperation({ summary: 'Read a public profile image' })
  async readAvatar(@Param('id') id: string, @Res() response: Response): Promise<void> {
    const image = await this.auth.readAvatar(id);
    response.setHeader('Content-Type', image.mimeType);
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Cache-Control', 'public, max-age=300');
    response.end(image.bytes);
  }

  @Get('sessions')
  @ApiOperation({ summary: 'Active sessions for the current user' })
  async listSessions(@CurrentPrincipal() principal: Principal) {
    return this.sessions.list(principal.userId, principal.sessionId);
  }

  @Post('sessions/:id/revoke')
  @ApiOperation({ summary: 'Revoke one session' })
  async revokeSession(@Param('id') id: string, @CurrentPrincipal() principal: Principal): Promise<{ success: true }> {
    await this.sessions.revokeForUser(id, principal.userId);
    return { success: true };
  }

  @Post('step-up')
  @ApiOperation({ summary: 'Obtain a short-lived step-up token' })
  async stepUp(@Body() dto: StepUpDto, @CurrentPrincipal() principal: Principal, @Req() request: RequestWithContext) {
    return this.auth.stepUp(
      dto,
      {
        userId: principal.userId,
        tenantId: principal.tenantId,
        sessionId: principal.sessionId ?? '',
        authMethod: principal.authMethod ?? 'PASSWORD',
      },
      request,
    );
  }

  @Post('mfa/enroll')
  @ApiOperation({ summary: 'Begin TOTP enrollment' })
  async enrollMfa(@CurrentPrincipal() principal: Principal) {
    return this.auth.enrollMfa(principal.userId);
  }

  @Post('mfa/confirm')
  @ApiOperation({ summary: 'Confirm enrollment and receive one-time recovery codes' })
  async confirmMfa(@Body() dto: MfaConfirmDto, @CurrentPrincipal() principal: Principal) {
    return this.auth.confirmMfa(principal.userId, dto.code);
  }

  @Post('mfa/recovery-codes')
  @ApiOperation({ summary: 'Regenerate recovery codes (requires current TOTP code)' })
  async regenerateRecoveryCodes(@Body() dto: MfaConfirmDto, @CurrentPrincipal() principal: Principal) {
    return this.auth.regenerateRecoveryCodes(principal.userId, dto.code);
  }

  @Post('phone/request')
  @ApiOperation({ summary: 'Request a phone verification OTP' })
  async requestPhoneOtp(@CurrentPrincipal() principal: Principal, @Req() request: RequestWithContext) {
    return this.auth.requestPhoneOtp(principal.userId, request);
  }

  @Post('phone/verify')
  @ApiOperation({ summary: 'Verify a phone OTP' })
  async verifyPhone(
    @Body() dto: VerifyPhoneDto,
    @CurrentPrincipal() principal: Principal,
    @Req() request: RequestWithContext,
  ) {
    return this.auth.verifyPhone(principal.userId, dto.code, request);
  }

  @Post('password/change')
  @ApiOperation({ summary: 'Change password and revoke all sessions' })
  async changePassword(@Body() dto: ChangePasswordDto, @CurrentPrincipal() principal: Principal) {
    return this.auth.changePassword(principal.userId, dto);
  }

  @Post('password/first-login')
  @ApiOperation({ summary: 'Complete required first-login temporary password change and issue a fresh session' })
  async firstLoginPasswordChange(
    @Body() dto: FirstLoginPasswordChangeDto,
    @CurrentPrincipal() principal: Principal,
    @Req() request: RequestWithContext,
    @Res({ passthrough: true }) response: Response,
  ) {
    const outcome = await this.auth.firstLoginPasswordChange(principal.userId, dto, request);
    if (outcome.refreshToken) this.setRefreshCookie(response, outcome.refreshToken);
    return outcome.result;
  }

  @Public()
  @Post('password/forgot')
  @ApiOperation({ summary: 'Issue a single-use password reset token' })
  async forgotPassword(@Body() dto: ForgotPasswordDto, @Req() request: RequestWithContext) {
    return this.auth.requestPasswordReset(dto.email, request);
  }

  @Public()
  @Post('password/reset')
  @ApiOperation({ summary: 'Reset a password with a valid token' })
  async resetPassword(@Body() dto: ResetPasswordDto, @Req() request: RequestWithContext) {
    return this.auth.resetPassword(dto.token, dto.newPassword, request);
  }

  @Public()
  @Post('password/mobile/request')
  @ApiOperation({ summary: 'Send a password-reset OTP to the mobile number used at registration' })
  async requestMobilePasswordReset(
    @Body() dto: RequestMobilePasswordResetDto,
    @Req() request: RequestWithContext,
  ) {
    return this.auth.requestMobilePasswordReset(dto.mobile, request, dto.countryCode);
  }

  @Public()
  @Post('password/mobile/verify')
  @ApiOperation({ summary: 'Verify a password-reset OTP and issue a short-lived reset ticket' })
  async verifyMobilePasswordReset(
    @Body() dto: VerifyMobilePasswordResetDto,
    @Req() request: RequestWithContext,
  ) {
    return this.auth.verifyMobilePasswordReset(dto.mobile, dto.code, request, dto.countryCode);
  }

  @Public()
  @Post('password/mobile/confirm')
  @ApiOperation({ summary: 'Set a new password with an OTP-issued reset ticket' })
  async confirmMobilePasswordReset(
    @Body() dto: ConfirmMobilePasswordResetDto,
    @Req() request: RequestWithContext,
  ) {
    return this.auth.confirmMobilePasswordReset(dto.mobile, dto.ticket, dto.newPassword, request, dto.countryCode);
  }

  @Public()
  @Post('verify-email')
  @ApiOperation({ summary: 'Verify an organisation administrators email address' })
  async verifyEmail(@Body() dto: VerifyEmailDto, @Req() request: RequestWithContext) {
    return this.auth.verifyEmail(dto.token, request);
  }

  private setRefreshCookie(response: Response, refreshToken: string): void {
    const production = this.config.get<string>('app.environment') === 'production';
    const options: CookieOptions = {
      httpOnly: true,
      secure: production,
      sameSite: 'lax',
      path: '/api/v1/auth',
      maxAge: REFRESH_TOKEN_TTL_SECONDS * 1000,
    };
    const domain = this.config.get<string>('app.cookieDomain');
    if (domain && domain !== 'localhost') options.domain = domain;
    response.cookie(REFRESH_COOKIE, refreshToken, options);
  }

  private clearRefreshCookie(response: Response): void {
    const options: CookieOptions = { path: '/api/v1/auth' };
    const domain = this.config.get<string>('app.cookieDomain');
    if (domain && domain !== 'localhost') options.domain = domain;
    response.clearCookie(REFRESH_COOKIE, options);
  }

  private readRefreshCookie(request: Request): string {
    const cookies = (request as Request & { cookies?: Record<string, string> }).cookies ?? {};
    const token = cookies[REFRESH_COOKIE];
    if (!token) {
      throw new ForbiddenException({
        code: ERROR_CODES.UNAUTHENTICATED,
        message: 'Refresh token is missing',
      });
    }
    return token;
  }

  private assertOrigin(request: Request): void {
    if (this.config.get<string>('app.environment') !== 'production') return;
    const origin = request.header('origin');
    const expected = this.config.getOrThrow<string[]>('app.corsOrigins');
    if (!origin || !expected.includes(origin)) {
      throw new ForbiddenException({ code: ERROR_CODES.FORBIDDEN, message: 'Origin check failed' });
    }
  }
}
