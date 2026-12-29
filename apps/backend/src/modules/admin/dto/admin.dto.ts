import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsDateString,
  IsEmail,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { PIN_PATTERN } from '@examnexus/shared';
import { PaginationDto } from '../../../common/dto/pagination.dto';
import { IsStrongPassword } from '../../../common/validators/strong-password.decorator';

export class AdminQueryDto extends PaginationDto {
  @IsOptional()
  @IsString()
  @MaxLength(120)
  status?: string;

  @IsOptional()
  @IsIn(['SUCCESS', 'FAILURE', 'DENIED', 'ERROR'])
  outcome?: string;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  action?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  method?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  tenantId?: string;

  @IsOptional()
  @IsDateString()
  from?: string;

  @IsOptional()
  @IsDateString()
  to?: string;
}

export class UpdatePlatformUserStatusDto {
  @IsIn(['ACTIVE', 'INACTIVE', 'SUSPENDED', 'LOCKED', 'RESTRICTED', 'DISABLED', 'BLACKLISTED'])
  status!: string;
}

export class RestrictUserDto {
  @IsOptional()
  @IsDateString()
  restrictedUntil?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(3650)
  @Type(() => Number)
  durationValue?: number;

  @IsOptional()
  @IsIn(['MINUTES', 'HOURS', 'DAYS', 'MONTHS'])
  durationUnit?: 'MINUTES' | 'HOURS' | 'DAYS' | 'MONTHS';

  @IsString()
  @MinLength(3)
  @MaxLength(2000)
  reason!: string;

  @IsOptional()
  @IsBoolean()
  notifyEmail?: boolean;

  @IsOptional()
  @IsBoolean()
  notifySms?: boolean;
}

export class DisableUserDto {
  @IsString()
  @MinLength(3)
  @MaxLength(2000)
  reason!: string;

  @IsOptional()
  @IsBoolean()
  notifyEmail?: boolean;

  @IsOptional()
  @IsBoolean()
  notifySms?: boolean;
}

export class BlacklistUserDto {
  @IsString()
  @MinLength(3)
  @MaxLength(2000)
  reason!: string;

  @IsOptional()
  @IsBoolean()
  notifyEmail?: boolean;

  @IsOptional()
  @IsBoolean()
  notifySms?: boolean;
}

export class UserLifecycleActionDto {
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  reason?: string;

  @IsOptional()
  @IsBoolean()
  notifyEmail?: boolean;

  @IsOptional()
  @IsBoolean()
  notifySms?: boolean;
}

export class RotatePinDto {
  @IsString()
  @Matches(PIN_PATTERN, { message: 'PIN must be 6-12 digits' })
  newPin!: string;
}

export class CreatePlatformUserDto {
  @IsEmail()
  @MaxLength(320)
  email!: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  username?: string;

  @IsStrongPassword()
  @MaxLength(200)
  password!: string;

  @IsIn(['SUPER_ADMIN', 'PLATFORM_STAFF', 'AUDITOR'])
  globalRole!: 'SUPER_ADMIN' | 'PLATFORM_STAFF' | 'AUDITOR';
}

export class UpdatePlatformUserRoleDto {
  @IsIn(['SUPER_ADMIN', 'PLATFORM_STAFF', 'AUDITOR'])
  globalRole!: 'SUPER_ADMIN' | 'PLATFORM_STAFF' | 'AUDITOR';
}
