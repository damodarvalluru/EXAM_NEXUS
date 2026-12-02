import { Type } from 'class-transformer';
import { IsDateString, IsEmail, IsIn, IsOptional, IsString, Matches, MaxLength } from 'class-validator';
import { PIN_PATTERN } from '@examnexus/shared';
import { PaginationDto } from '../../../common/dto/pagination.dto';
import { IsStrongPassword } from '../../../common/validators/strong-password.decorator';

export class AdminQueryDto extends PaginationDto {
  @IsOptional()
  @IsString()
  @MaxLength(120)
  status?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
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
  @IsIn(['ACTIVE', 'INACTIVE', 'SUSPENDED', 'LOCKED'])
  status!: string;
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
