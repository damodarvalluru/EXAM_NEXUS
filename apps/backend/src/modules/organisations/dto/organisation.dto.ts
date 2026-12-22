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
  @MaxLength(14_000_000)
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

  @IsEmail()
  @MaxLength(320)
  officialEmail!: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  registrationNumber?: string;

  /** Required for mobile-based password recovery and verification contact. */
  @IsString()
  @MinLength(6)
  @MaxLength(32)
  contactPhone!: string;

  /** Optional dial code (`+91`) or ISO region (`IN`) used to normalise `contactPhone` to E.164. */
  @IsOptional()
  @IsString()
  @Matches(/^(\+?[0-9]{1,4}|[A-Za-z]{2})$/)
  contactCountryCode?: string;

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
  @IsIn([
    'DRAFT',
    'SUBMITTED',
    'UNDER_REVIEW',
    'VERIFICATION_REQUIRED',
    'APPROVED',
    'REJECTED',
    'SUSPENDED',
    'DISABLED',
    'BLACKLISTED',
    'RE_REGISTRATION_REQUIRED',
  ])
  status?: string;
}

export class ReviewOrganisationDto {
  @IsIn([
    'APPROVE',
    'REJECT',
    'REQUEST_INFO',
    'SUSPEND',
    'REACTIVATE',
    'RE_REGISTER',
    'BLACKLIST',
    'DISABLE',
  ])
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

export class PermanentlyDeleteOrganisationDto {
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  confirmedSlug!: string;

  @IsString()
  @MinLength(4)
  @MaxLength(512)
  backupReference!: string;

  @IsBoolean()
  backupVerified!: boolean;

  @IsIn(['PERMANENTLY DELETE'])
  confirmationPhrase!: string;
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
  @Matches(/^(\+?[0-9]{1,4}|[A-Za-z]{2})$/)
  contactCountryCode?: string;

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
  @MaxLength(14_000_000)
  contentBase64!: string;
}

export class CreateDepartmentDto {
  @IsString()
  @MinLength(2)
  @MaxLength(200)
  name!: string;

  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(40)
  @Matches(/^[A-Za-z0-9_-]+$/, {
    message: 'Department code may only contain letters, numbers, hyphens and underscores',
  })
  code?: string;
}

export class UpdateDepartmentDto {
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(200)
  name?: string;

  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(40)
  @Matches(/^[A-Za-z0-9_-]+$/, {
    message: 'Department code may only contain letters, numbers, hyphens and underscores',
  })
  code?: string;
}

export class InviteUserDto {
  @IsEmail()
  @MaxLength(320)
  email!: string;

  @IsOptional()
  @IsString()
  @MinLength(3)
  @MaxLength(64)
  username?: string;

  @IsString()
  @MinLength(1)
  @MaxLength(120)
  firstName!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(120)
  lastName!: string;

  /** Mandatory mobile number for OTP recovery and admin communications. */
  @IsString()
  @MinLength(6)
  @MaxLength(32)
  phone!: string;

  /** Optional dial code (`+91`) or ISO region (`IN`) used to normalise `phone` to E.164. */
  @IsOptional()
  @IsString()
  @Matches(/^(\+?[0-9]{1,4}|[A-Za-z]{2})$/)
  phoneCountryCode?: string;

  @IsString()
  @MinLength(1)
  @MaxLength(40)
  departmentCode!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(160)
  designation!: string;

  @IsArray()
  @IsString({ each: true })
  roleNames!: string[];

  @IsOptional()
  @IsStrongPassword()
  password?: string;

  @IsOptional()
  @IsBoolean()
  mustChangePassword?: boolean;

  @IsOptional()
  @IsIn(['ACTIVE', 'INACTIVE'])
  status?: 'ACTIVE' | 'INACTIVE';
}

export class UpdateOrganisationUserDto {
  @IsOptional()
  @IsString()
  @MaxLength(120)
  firstName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  lastName?: string;

  @IsOptional()
  @IsString()
  @MinLength(6)
  @MaxLength(32)
  phone?: string;

  @IsOptional()
  @IsString()
  @Matches(/^(\+?[0-9]{1,4}|[A-Za-z]{2})$/)
  phoneCountryCode?: string;

  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(40)
  departmentCode?: string;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  designation?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  roleNames?: string[];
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

  @IsOptional()
  @IsString()
  @MaxLength(80)
  studentId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  rollNumber?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  registrationNumber?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  username?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  customIdentifier?: string;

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

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  examinationIds?: string[];

  @IsOptional()
  @IsBoolean()
  generateCredentials?: boolean;

  @IsOptional()
  @IsStrongPassword()
  @MaxLength(200)
  password?: string;
}

export class CandidateImportPreviewDto {
  @IsString()
  @MaxLength(255)
  fileName!: string;

  @IsString()
  @IsBase64()
  @MaxLength(14_000_000)
  contentBase64!: string;
}

export class CandidateImportDto {
  @IsString()
  @MaxLength(255)
  fileName!: string;

  @IsString()
  @IsBase64()
  @MaxLength(14_000_000)
  contentBase64!: string;

  @IsOptional()
  @IsObject()
  mapping?: Record<string, string>;

  @IsOptional()
  @IsIn(['SKIP', 'FAIL', 'UPDATE'])
  duplicateStrategy?: 'SKIP' | 'FAIL' | 'UPDATE';

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  examinationIds?: string[];

  @IsOptional()
  @IsBoolean()
  generateCredentials?: boolean;

  @IsOptional()
  @IsIn(['AUTO_GENERATE', 'MANUAL'])
  passwordMode?: 'AUTO_GENERATE' | 'MANUAL';

  @IsOptional()
  @IsStrongPassword()
  @MaxLength(200)
  manualPassword?: string;

  @IsOptional()
  @IsBoolean()
  requirePasswordChange?: boolean;

  @IsOptional()
  @IsBoolean()
  sendEmail?: boolean;
}

export class AssignCandidateExamsDto {
  @IsArray()
  @IsString({ each: true })
  examinationIds!: string[];
}

export class UpdateStudentLoginConfigDto {
  @IsIn(['EMAIL', 'STUDENT_ID', 'ROLL_NUMBER', 'REGISTRATION_NUMBER', 'USERNAME', 'CANDIDATE_CODE', 'CUSTOM_IDENTIFIER'])
  primaryIdentifier!: string;

  @IsArray()
  @IsIn(['EMAIL', 'STUDENT_ID', 'ROLL_NUMBER', 'REGISTRATION_NUMBER', 'USERNAME', 'CANDIDATE_CODE', 'CUSTOM_IDENTIFIER'], { each: true })
  allowedIdentifiers!: string[];

  @IsIn(['AUTO_GENERATE', 'MANUAL'])
  passwordMode!: 'AUTO_GENERATE' | 'MANUAL';

  @IsBoolean()
  requirePasswordChangeOnFirstLogin!: boolean;
}

export class GradeBandDto {
  @IsString()
  @MinLength(1)
  @MaxLength(40)
  label!: string;

  @IsInt()
  @Min(0)
  @Max(100)
  @Type(() => Number)
  minPercentage!: number;
}

export class UpdateResultDisplayConfigDto {
  @IsBoolean()
  showTotalMarks!: boolean;

  @IsBoolean()
  showMarksObtained!: boolean;

  @IsBoolean()
  showPercentage!: boolean;

  @IsBoolean()
  showGrade!: boolean;

  @IsBoolean()
  showRank!: boolean;

  @IsBoolean()
  showSubjectWiseMarks!: boolean;

  @IsBoolean()
  showPassFailStatus!: boolean;

  @IsBoolean()
  showDetailedAnswers!: boolean;

  @IsBoolean()
  showCorrectAnswers!: boolean;

  @IsBoolean()
  showResultImmediately!: boolean;

  @IsOptional()
  @IsIn(['ROLL_NUMBER', 'STUDENT_ID', 'REGISTRATION_NUMBER', 'CANDIDATE_CODE', 'EMAIL', 'USERNAME', 'OTHER'])
  resultIdentifierType?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  resultIdentifierLabel?: string | null;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => GradeBandDto)
  gradeBands?: GradeBandDto[];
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
