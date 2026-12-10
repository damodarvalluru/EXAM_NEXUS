import { Controller, Get, Param, Post, Req } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { PERMISSIONS, type Principal } from '@examnexus/shared';
import { CurrentPrincipal } from '../../common/decorators/current-principal.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { TenantScoped } from '../../common/decorators/tenant-scoped.decorator';
import type { RequestWithContext } from '../../common/middleware/request-context.middleware';
import { ExaminationAccessLinksService } from './examination-access-links.service';

@ApiTags('student-portal-requests')
@TenantScoped()
@Controller('organisations/me/student-access-requests')
export class StudentPortalRequestsController {
  constructor(private readonly accessLinks: ExaminationAccessLinksService) {}

  @Get()
  @RequirePermissions(PERMISSIONS.ORG_DASHBOARD_READ)
  @ApiOperation({ summary: 'List student enrolment requests and access issue notifications' })
  list(@CurrentPrincipal() principal: Principal) {
    return this.accessLinks.listStudentPortalRequests(principal.tenantId!);
  }

  @Post(':requestId/handle')
  @RequirePermissions(PERMISSIONS.ORG_CANDIDATES_MANAGE)
  @ApiOperation({ summary: 'Mark a student enrolment request or notification as handled' })
  handle(
    @Param('requestId') requestId: string,
    @CurrentPrincipal() principal: Principal,
    @Req() request: RequestWithContext,
  ) {
    return this.accessLinks.handleStudentPortalRequest(
      principal.tenantId!,
      requestId,
      principal,
      request,
    );
  }
}
