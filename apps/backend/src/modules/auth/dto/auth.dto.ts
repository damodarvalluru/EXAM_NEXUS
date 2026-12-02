import {
  IsEmail,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';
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

  /** PINs are long secrets, never a four-digit bypass. */
  @IsString()
  @MinLength(12)
  @MaxLength(200)
  pin!: string;
}

/** Super Admin login intentionally asks for one secret only: password or PIN. */
export class AdminLoginDto {
  @IsString()
  @MinLength(6)
  @MaxLength(200)
  secret!: string;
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
  @MinLength(6)
  @MaxLength(200)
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
  @MaxLength(200)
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
  @Matches(/^\d{6}$/)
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

  /** Selected dialling code (for example `+91`); optional when `mobile` is E.164. */
  @IsOptional()
  @IsString()
  @Matches(/^\+?[0-9]{1,4}$/)
  countryCode?: string;
}

export class VerifyMobilePasswordResetDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  mobile!: string;

  @IsOptional()
  @IsString()
  @Matches(/^\+?[0-9]{1,4}$/)
  countryCode?: string;

  @IsString()
  @Matches(/^\d{6}$/)
  code!: string;
}

export class ConfirmMobilePasswordResetDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  mobile!: string;

  @IsOptional()
  @IsString()
  @Matches(/^\+?[0-9]{1,4}$/)
  countryCode?: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  ticket!: string;

  @IsStrongPassword()
  @MaxLength(200)
  newPassword!: string;
}
