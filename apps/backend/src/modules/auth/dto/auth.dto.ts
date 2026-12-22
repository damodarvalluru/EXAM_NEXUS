import {
  IsEmail,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';
import { PIN_PATTERN } from '@examnexus/shared';
import { IsStrongPassword } from '../../../common/validators/strong-password.decorator';

export class LoginDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(320)
  identifier!: string;

  @IsString()
  @MinLength(8)
  @MaxLength(200)
  password!: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  organisationSlug?: string;

  @IsOptional()
  @IsIn(['ORG_ADMIN', 'ORG_USER'])
  accountType?: 'ORG_ADMIN' | 'ORG_USER';

  @IsOptional()
  @IsString()
  @MaxLength(120)
  roleName?: string;

  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(40)
  departmentCode?: string;
}

/** Google ID token from the Firebase browser SDK; never logged or persisted. */
export class FirebaseLoginDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(4096)
  idToken!: string;
}

export class PinLoginDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(320)
  identifier!: string;

  /** PINs are digits-only secrets, separate from the password field. */
  @IsString()
  @Matches(PIN_PATTERN, { message: 'PIN must be 6-12 digits' })
  pin!: string;
}

/**
 * Super Admin login accepts the password and PIN as distinct fields so each
 * can keep its own validation rules. `secret` remains optional so older
 * clients that used the combined field continue to work.
 */
export class AdminLoginDto {
  /** Password login: letters, numbers and special characters are allowed. */
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  password?: string;

  /** PIN login: digits only. */
  @IsOptional()
  @IsString()
  @Matches(PIN_PATTERN, { message: 'PIN must be 6-12 digits' })
  pin?: string;

  /** Legacy combined field. New clients must send `password` or `pin`. */
  @IsOptional()
  @IsString()
  @MinLength(6)
  @MaxLength(200)
  secret?: string;
}

export class ChangeAdminCredentialsDto {
  @IsString()
  @MinLength(6)
  @MaxLength(200)
  currentSecret!: string;

  @IsOptional()
  @IsString()
  @IsStrongPassword()
  @MaxLength(200)
  newPassword?: string;

  @IsOptional()
  @IsString()
  @Matches(PIN_PATTERN, { message: 'PIN must be 6-12 digits' })
  newPin?: string;
}

export class MfaVerifyDto {
  @IsString()
  @IsNotEmpty()
  challengeToken!: string;

  @IsOptional()
  @IsString()
  @Matches(/^\d{6}$/)
  code?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  recoveryCode?: string;
}

export class StepUpDto {
  @IsOptional()
  @IsString()
  @MaxLength(200)
  password?: string;

  @IsOptional()
  @IsString()
  @Matches(PIN_PATTERN, { message: 'PIN must be 6-12 digits' })
  pin?: string;

  @IsOptional()
  @IsString()
  @Matches(/^\d{6}$/)
  code?: string;
}

export class MfaConfirmDto {
  @IsString()
  @Matches(/^\d{6}$/)
  code!: string;
}

export class VerifyEmailDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  token!: string;
}

export class VerifyPhoneDto {
  @IsString()
  @Matches(/^\d{5}$/, { message: 'OTP must be a 5-digit code' })
  code!: string;
}

export class ChangePasswordDto {
  @IsString()
  @MinLength(8)
  @MaxLength(200)
  currentPassword!: string;

  @IsStrongPassword()
  @MaxLength(200)
  newPassword!: string;
}

export class FirstLoginPasswordChangeDto extends ChangePasswordDto {}

export class ForgotPasswordDto {
  @IsEmail()
  @MaxLength(320)
  email!: string;
}

export class ResetPasswordDto {
  @IsString()
  @IsNotEmpty()
  token!: string;

  @IsStrongPassword()
  @MaxLength(200)
  newPassword!: string;
}

export class RequestMobilePasswordResetDto {
  /** Normalised server-side; an unregistered value produces the standard message. */
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  mobile!: string;

  /** Selected dialling code (`+91`) or ISO region code (`IN`); optional when `mobile` is E.164. */
  @IsOptional()
  @IsString()
  @Matches(/^(\+?[0-9]{1,4}|[A-Za-z]{2})$/)
  countryCode?: string;
}

export class VerifyMobilePasswordResetDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  mobile!: string;

  @IsOptional()
  @IsString()
  @Matches(/^(\+?[0-9]{1,4}|[A-Za-z]{2})$/)
  countryCode?: string;

  @IsString()
  @Matches(/^\d{5}$/, { message: 'OTP must be a 5-digit code' })
  code!: string;
}

export class ConfirmMobilePasswordResetDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  mobile!: string;

  @IsOptional()
  @IsString()
  @Matches(/^(\+?[0-9]{1,4}|[A-Za-z]{2})$/)
  countryCode?: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  ticket!: string;

  @IsStrongPassword()
  @MaxLength(200)
  newPassword!: string;
}
