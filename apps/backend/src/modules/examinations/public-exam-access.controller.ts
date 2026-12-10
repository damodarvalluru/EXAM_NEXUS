import { Body, Controller, Get, Param, Post, Req, Res } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ConfigService } from '@nestjs/config';
import { Type } from 'class-transformer';
import {
  IsEmail,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
  ValidateNested,
} from 'class-validator';
import type { CookieOptions, Response } from 'express';
import { Public } from '../../common/decorators/public.decorator';
import type { RequestWithContext } from '../../common/middleware/request-context.middleware';
import { REFRESH_TOKEN_TTL_SECONDS } from '../auth/session.service';
import { CandidateImportDto } from '../organisations/dto/organisation.dto';
import type {
  StudentEnrolmentRequestInput,
  StudentIssueNotificationInput,
} from '@examnexus/shared';
import { ExaminationAccessLinksService } from './examination-access-links.service';

const REFRESH_COOKIE = 'ex_refresh';

export class PublicCandidateDetailsDto {
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  firstName!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(120)
  lastName!: string;

  @IsOptional()
  @IsEmail()
  @MaxLength(320)
  email?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  candidateCode?: string;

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

  @IsOptional()
  @IsString()
  @MaxLength(32)
  phone?: string;
}

export class PublicExamAccessVerifyDto {
  @IsString()
  @MinLength(1)
  @MaxLength(36)
  organisationId!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(320)
  identifier!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(200)
  password!: string;
}

export class PublicInstantEnrolmentDto extends PublicExamAccessVerifyDto {
  @IsEmail()
  @MaxLength(320)
  adminEmail!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(200)
  adminPassword!: string;

  @ValidateNested()
  @Type(() => PublicCandidateDetailsDto)
  candidate!: PublicCandidateDetailsDto;
}

export class PublicBulkEnrolmentDto extends CandidateImportDto {
  @IsString()
  @MinLength(1)
  @MaxLength(36)
  organisationId!: string;

  @IsEmail()
  @MaxLength(320)
  adminEmail!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(200)
  adminPassword!: string;
}

export class PublicStudentEnrolmentRequestDto {
  @IsString()
  @MinLength(1)
  @MaxLength(36)
  organisationId!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(320)
  identifier!: string;

  @ValidateNested()
  @Type(() => PublicCandidateDetailsDto)
  candidate!: PublicCandidateDetailsDto;
}

export class PublicStudentIssueNotificationDto {
  @IsString()
  @MinLength(1)
  @MaxLength(36)
  organisationId!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(241)
  name!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(80)
  rollNumber!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(2000)
  query!: string;
}

/**
 * Public examination-access portal. All endpoints are unauthenticated and
 * strictly validate the active access link, the selected approved organisation,
 * and the student's identity before returning any examination content.
 */
@ApiTags('public-exam-access')
@Public()
@Controller('public/exam-access/links')
export class PublicExamAccessController {
  constructor(
    private readonly accessLinks: ExaminationAccessLinksService,
    private readonly config: ConfigService,
  ) {}

  @Get(':token')
  @ApiOperation({ summary: 'Get active examination access link metadata and required identification parameter' })
  getLinkInfo(@Param('token') token: string) {
    return this.accessLinks.getPublicLinkInfo(token);
  }

  @Post(':token/verify')
  @ApiOperation({ summary: 'Verify organisation, student identifier, password, enrolment and eligibility' })
  async verify(
    @Param('token') token: string,
    @Body() dto: PublicExamAccessVerifyDto,
    @Req() request: RequestWithContext,
    @Res({ passthrough: true }) response: Response,
  ) {
    const outcome = await this.accessLinks.verifyPublicAccess(
      token,
      {
        organisationId: dto.organisationId,
        identifier: dto.identifier,
        password: dto.password,
      },
      request,
    );
    if (outcome.refreshToken) this.setRefreshCookie(response, outcome.refreshToken);
    return outcome.result;
  }

  @Post(':token/enrol')
  @ApiOperation({ summary: 'Instantly enrol a student after authenticating the organisation administrator' })
  instantEnrolment(
    @Param('token') token: string,
    @Body() dto: PublicInstantEnrolmentDto,
    @Req() request: RequestWithContext,
  ) {
    return this.accessLinks.instantEnrolment(
      token,
      {
        organisationId: dto.organisationId,
        identifier: dto.identifier,
        password: dto.password,
        adminEmail: dto.adminEmail,
        adminPassword: dto.adminPassword,
        candidate: dto.candidate,
      },
      request,
    );
  }

  @Post(':token/enrol/import')
  @ApiOperation({ summary: 'Bulk enrol students from a spreadsheet after authenticating the organisation administrator' })
  bulkEnrolment(
    @Param('token') token: string,
    @Body() dto: PublicBulkEnrolmentDto,
    @Req() request: RequestWithContext,
  ) {
    return this.accessLinks.bulkEnrolment(
      token,
      {
        organisationId: dto.organisationId,
        adminEmail: dto.adminEmail,
        adminPassword: dto.adminPassword,
        fileName: dto.fileName,
        contentBase64: dto.contentBase64,
        mapping: dto.mapping,
        duplicateStrategy: dto.duplicateStrategy,
        sendEmail: dto.sendEmail,
        manualPassword: dto.manualPassword,
      },
      request,
    );
  }

  @Post(':token/enrolment-requests')
  @ApiOperation({ summary: 'Send student details to this examination organisation for enrolment' })
  requestEnrolment(
    @Param('token') token: string,
    @Body() dto: PublicStudentEnrolmentRequestDto,
    @Req() request: RequestWithContext,
  ) {
    const input: StudentEnrolmentRequestInput = {
      organisationId: dto.organisationId,
      identifier: dto.identifier,
      candidate: dto.candidate,
    };
    return this.accessLinks.createStudentEnrolmentRequest(token, input, request);
  }

  @Post(':token/notifications')
  @ApiOperation({ summary: 'Notify this examination organisation about a student access issue' })
  notifyOrganisation(
    @Param('token') token: string,
    @Body() dto: PublicStudentIssueNotificationDto,
    @Req() request: RequestWithContext,
  ) {
    const input: StudentIssueNotificationInput = {
      organisationId: dto.organisationId,
      name: dto.name,
      rollNumber: dto.rollNumber,
      query: dto.query,
    };
    return this.accessLinks.createStudentIssueNotification(token, input, request);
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
}
