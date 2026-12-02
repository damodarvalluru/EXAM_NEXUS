import { Type } from 'class-transformer';
import {
  IsArray,
  IsBase64,
  IsBoolean,
  IsDateString,
  IsEmail,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { PaginationDto } from '../../../common/dto/pagination.dto';
import { IsStrongPassword } from '../../../common/validators/strong-password.decorator';
import type { ReviewDecision } from '@examnexus/shared';

const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Only these values may become part of a verification document object key. */
export const VERIFICATION_DOCUMENT_TYPES = [
  'ADDITIONAL',
  'REGISTRATION',
  'GOVERNMENT_APPROVAL',
  'ID_PROOF',
  'ADDRESS_PROOF',
] as const;
export type VerificationDocumentType = (typeof VERIFICATION_DOCUMENT_TYPES)[number];

export class RegisterAdminDto {
  /** Optional for compatibility; the organisation's official email is the default sign-in. */
  @IsOptional()
  @IsEmail()
  @MaxLength(320)
  email?: string;

  @IsStrongPassword()
  @MaxLength(200)
  password!: string;

  @IsString()
  @MaxLength(120)
  firstName!: string;

  @IsString()
  @MaxLength(120)
  lastName!: string;
}

export class RegisterAddressDto {
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  line!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(120)
  city!: string;

  @IsString()
  @MinLength(2)
  @MaxLength(120)
  country!: string;
}

export class RegisterDocumentDto {
  @IsIn(VERIFICATION_DOCUMENT_TYPES)
  documentType!: string;

  @IsString()
  @MaxLength(255)
  fileName!: string;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  mimeType?: string;

  @IsString()
  @IsBase64()
  @MaxLength(12_000_000)
  contentBase64!: string;
}

export class RegisterOrganisationDto {
  /** Official organisation name shown across the platform. */
  @IsString()
  @MinLength(2)
  @MaxLength(255)
  name!: string;

  /** Registered legal name, which may differ from the trading name. */
  @IsString()
  @MinLength(2)
  @MaxLength(255)
  legalName!: string;

  @IsString()
  @Matches(SLUG_PATTERN)
  @MaxLength(120)
  slug!: string;

  @IsEmail()
  @MaxLength(320)
  officialEmail!: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  registrationNumber?: string;

  /** Required for mobile-based password recovery and verification contact. */
  @IsString()
  @MinLength(8)
  @MaxLength(32)
  contactPhone!: string;

  @IsString()
  @MinLength(3)
  @MaxLength(500)
  website!: string;

  @IsInt()
  @Min(1)
  @Max(10_000_000)
  @Type(() => Number)
  totalStudents!: number;

  @IsObject()
  @ValidateNested()
  @Type(() => RegisterAddressDto)
  address!: RegisterAddressDto;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  @MaxLength(120, { each: true })
  documentKeys?: string[];

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => RegisterDocumentDto)
  documents?: RegisterDocumentDto[];

  @IsObject()
  @ValidateNested()
  @Type(() => RegisterAdminDto)
  admin!: RegisterAdminDto;
}

export class OrganisationQueryDto extends PaginationDto {
  @IsOptional()
  @IsIn(['DRAFT', 'SUBMITTED', 'UNDER_REVIEW', 'VERIFICATION_REQUIRED', 'APPROVED', 'REJECTED', 'SUSPENDED'])
  status?: string;
}

export class ReviewOrganisationDto {
  @IsIn(['APPROVE', 'REJECT', 'REQUEST_INFO', 'SUSPEND', 'REACTIVATE'])
  decision!: ReviewDecision;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  reason?: string;

  /** Required for SUSPEND only. Authorized administrators must reinstate manually. */
  @IsOptional()
  @IsDateString()
  suspendedUntil?: string;
}

export class UpdateOrganisationDto {
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(255)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  contactPhone?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  website?: string;

  @IsOptional()
  @IsString()
  @MaxLength(16)
  primaryColour?: string;

  @IsOptional()
  @IsObject()
  address?: Record<string, unknown>;
}

export class DocumentUploadDto {
  @IsIn(VERIFICATION_DOCUMENT_TYPES)
  documentType!: string;

  @IsString()
  @MaxLength(255)
  fileName!: string;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  mimeType?: string;

  @IsString()
  @IsBase64()
  @MaxLength(12_000_000)
  contentBase64!: string;
}

export class InviteUserDto {
  @IsEmail()
  @MaxLength(320)
  email!: string;

  @IsString()
  @MaxLength(120)
  firstName!: string;

  @IsString()
  @MaxLength(120)
  lastName!: string;

  @IsArray()
  @IsString({ each: true })
  roleNames!: string[];
}

export class AssignRolesDto {
  @IsArray()
  @IsString({ each: true })
  roleNames!: string[];
}

export class UpdateUserStatusDto {
  @IsIn(['ACTIVE', 'INACTIVE', 'SUSPENDED'])
  status!: string;
}

export class UpdateCandidateStatusDto {
  @IsIn(['ACTIVE', 'INACTIVE', 'SUSPENDED'])
  status!: string;
}

export class CreateRoleDto {
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  description?: string;

  @IsArray()
  @IsString({ each: true })
  permissions!: string[];
}

export class UpdateRoleDto extends CreateRoleDto {}

export class CreateCandidateDto {
  @IsString()
  @MaxLength(80)
  candidateCode!: string;

  @IsString()
  @MaxLength(120)
  firstName!: string;

  @IsString()
  @MaxLength(120)
  lastName!: string;

  @IsEmail()
  @MaxLength(320)
  email!: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  phone?: string;
}

export class AcceptInvitationDto {
  @IsString()
  @MaxLength(200)
  token!: string;

  @IsStrongPassword()
  @MaxLength(200)
  password!: string;
}

export class InviteQueryDto extends PaginationDto {
  @IsOptional()
  @IsBoolean()
  @Type(() => Boolean)
  verified?: boolean;
}
