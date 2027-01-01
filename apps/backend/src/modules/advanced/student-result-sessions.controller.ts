import { Body, Controller, Get, Headers, Param, Post, Req } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsInt, IsString, Max, MaxLength, Min, MinLength } from 'class-validator';
import { Type } from 'class-transformer';
import { PERMISSIONS, type Principal } from '@examnexus/shared';
import { CurrentPrincipal } from '../../common/decorators/current-principal.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { TenantScoped } from '../../common/decorators/tenant-scoped.decorator';
import type { RequestWithContext } from '../../common/middleware/request-context.middleware';
import { StudentResultSessionsService } from './student-result-sessions.service';

export class CreateResultSessionBodyDto {
  @IsString()
  @MinLength(3)
  @MaxLength(180)
  title!: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(59)
  durationMinutes!: number;

  @IsString()
  @MinLength(8)
  @MaxLength(128)
  password!: string;
}

export class VerifyResultSessionBodyDto {
  @IsString()
  @MinLength(1)
  @MaxLength(320)
  identifier!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(128)
  studentPassword!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(128)
  sessionPassword!: string;
}

@ApiTags('student-result-sessions')
@TenantScoped()
@Controller('advanced/result-sessions')
export class StudentResultSessionsController {
  constructor(private readonly sessions: StudentResultSessionsService) {}

  @Get()
  @RequirePermissions(PERMISSIONS.ORG_PROFILE_MANAGE)
  @ApiOperation({ summary: 'List student result-access sessions and 7-day quota (ORG_ADMIN only)' })
  list(@CurrentPrincipal() principal: Principal) {
    return this.sessions.list(principal.tenantId!, principal);
  }

  @Post()
  @RequirePermissions(PERMISSIONS.ORG_PROFILE_MANAGE)
  @ApiOperation({ summary: 'Create a student result-access session (ORG_ADMIN only, max 59m, 2 per 7 days)' })
  create(
    @Body() dto: CreateResultSessionBodyDto,
    @CurrentPrincipal() principal: Principal,
    @Req() request: RequestWithContext,
  ) {
    return this.sessions.create(principal.tenantId!, dto, principal, request);
  }

  @Post(':id/revoke')
  @RequirePermissions(PERMISSIONS.ORG_PROFILE_MANAGE)
  @ApiOperation({ summary: 'Revoke a student result-access session immediately (ORG_ADMIN only)' })
  revoke(
    @Param('id') id: string,
    @CurrentPrincipal() principal: Principal,
    @Req() request: RequestWithContext,
  ) {
    return this.sessions.revoke(principal.tenantId!, id, principal, request);
  }
}

@ApiTags('public-result-sessions')
@Public()
@Controller('public/result-sessions')
export class PublicStudentResultSessionsController {
  constructor(private readonly sessions: StudentResultSessionsService) {}

  @Get('me')
  @ApiOperation({ summary: 'Read strictly the verified student’s own result session portal data' })
  me(@Headers('authorization') authorization: string | undefined) {
    return this.sessions.getStudentPortal(authorization);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Public status info for a student result-access session' })
  info(@Param('id') id: string) {
    return this.sessions.getPublicSessionInfo(id);
  }

  @Post(':id/verify')
  @ApiOperation({ summary: 'Verify student credentials and common session password' })
  verify(
    @Param('id') id: string,
    @Body() dto: VerifyResultSessionBodyDto,
    @Req() request: RequestWithContext,
  ) {
    return this.sessions.verifyStudentAccess(id, dto, request);
  }
}
