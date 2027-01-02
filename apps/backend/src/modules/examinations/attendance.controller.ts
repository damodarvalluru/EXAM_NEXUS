import { Body, Controller, Get, Param, Post, Req, Res } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsIn, IsString, MaxLength, MinLength } from 'class-validator';
import type { Response } from 'express';
import {
  EXAM_ATTENDANCE_STATUSES,
  PERMISSIONS,
  type Principal,
} from '@examnexus/shared';
import { CurrentPrincipal } from '../../common/decorators/current-principal.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { TenantScoped } from '../../common/decorators/tenant-scoped.decorator';
import type { RequestWithContext } from '../../common/middleware/request-context.middleware';
import { AttendanceService } from './attendance.service';

export class UploadAttendanceSheetDto {
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  fileName!: string;

  @IsString()
  @MinLength(1)
  contentBase64!: string;
}

export class MarkCandidateAttendanceDto {
  @IsIn([...EXAM_ATTENDANCE_STATUSES])
  status!: string;
}

@ApiTags('exam-attendance')
@TenantScoped()
@Controller('examinations')
export class AttendanceController {
  constructor(private readonly attendance: AttendanceService) {}

  @Get(':examId/attendance')
  @RequirePermissions(PERMISSIONS.ORG_EXAMINATIONS_READ, PERMISSIONS.ORG_EXAMINATIONS_MANAGE)
  @ApiOperation({ summary: 'Get uploaded attendance sheet and status counts for an examination' })
  getSheet(@Param('examId') examId: string, @CurrentPrincipal() principal: Principal) {
    return this.attendance.getSheet(principal.tenantId!, examId);
  }

  @Get(':examId/attendance/template')
  @RequirePermissions(PERMISSIONS.ORG_EXAMINATIONS_READ, PERMISSIONS.ORG_EXAMINATIONS_MANAGE)
  @ApiOperation({ summary: 'Download a sample Excel attendance sheet template for an examination' })
  async template(
    @Param('examId') examId: string,
    @CurrentPrincipal() principal: Principal,
    @Res() response: Response,
  ): Promise<void> {
    const file = await this.attendance.buildAttendanceTemplate(principal.tenantId!, examId);
    response.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    response.setHeader('Content-Disposition', `attachment; filename="${file.fileName}"`);
    response.setHeader('Cache-Control', 'no-store');
    response.send(file.buffer);
  }

  @Post(':examId/attendance/upload')
  @RequirePermissions(PERMISSIONS.ORG_EXAMINATIONS_MANAGE)
  @ApiOperation({ summary: 'Upload or update a digital attendance sheet for a published examination' })
  upload(
    @Param('examId') examId: string,
    @Body() dto: UploadAttendanceSheetDto,
    @CurrentPrincipal() principal: Principal,
    @Req() request: RequestWithContext,
  ) {
    return this.attendance.uploadSheet(principal.tenantId!, examId, dto, principal, request);
  }

  @Post(':examId/attendance/enroll-students')
  @RequirePermissions(PERMISSIONS.ORG_EXAMINATIONS_MANAGE, PERMISSIONS.ORG_CANDIDATES_MANAGE)
  @ApiOperation({ summary: 'Enroll matched students from an exam attendance sheet into that examination' })
  enroll(
    @Param('examId') examId: string,
    @CurrentPrincipal() principal: Principal,
    @Req() request: RequestWithContext,
  ) {
    return this.attendance.enrollMatchedStudents(principal.tenantId!, examId, principal, request);
  }
}

@ApiTags('candidate-attendance')
@TenantScoped()
@Controller('candidate/attempts')
export class CandidateAttendanceController {
  constructor(private readonly attendance: AttendanceService) {}

  @Get(':attemptId/attendance')
  @ApiOperation({ summary: 'Get the authenticated student’s own attendance state and server unlock timing' })
  getMyAttendance(@Param('attemptId') attemptId: string, @CurrentPrincipal() principal: Principal) {
    return this.attendance.getCandidateAttendance(principal.tenantId!, attemptId, principal);
  }

  @Post(':attemptId/attendance')
  @ApiOperation({ summary: 'Submit the authenticated student’s single attendance status after half-duration' })
  markMyAttendance(
    @Param('attemptId') attemptId: string,
    @Body() dto: MarkCandidateAttendanceDto,
    @CurrentPrincipal() principal: Principal,
    @Req() request: RequestWithContext,
  ) {
    return this.attendance.markCandidateAttendance(
      principal.tenantId!,
      attemptId,
      dto.status,
      principal,
      request,
    );
  }
}
