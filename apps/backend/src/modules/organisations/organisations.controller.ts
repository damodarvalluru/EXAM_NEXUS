import { Body, Controller, Delete, Get, Param, Patch, Post, Query, Req, Res } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { PERMISSIONS, type Principal } from '@examnexus/shared';
import { Public } from '../../common/decorators/public.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { RequireStepUp } from '../../common/decorators/require-step-up.decorator';
import { TenantScoped } from '../../common/decorators/tenant-scoped.decorator';
import { CurrentPrincipal } from '../../common/decorators/current-principal.decorator';
import type { RequestWithContext } from '../../common/middleware/request-context.middleware';
import { OrganisationsService } from './organisations.service';
import {
  AcceptInvitationDto,
  AssignCandidateExamsDto,
  AssignRolesDto,
  CandidateImportDto,
  CandidateImportPreviewDto,
  CreateCandidateDto,
  CreateDepartmentDto,
  CreateRoleDto,
  DocumentUploadDto,
  InviteUserDto,
  OrganisationQueryDto,
  PermanentlyDeleteOrganisationDto,
  RegisterOrganisationDto,
  ReviewOrganisationDto,
  UpdateCandidateStatusDto,
  UpdateDepartmentDto,
  UpdateOrganisationUserDto,
  UpdateOrganisationDto,
  UpdateResultDisplayConfigDto,
  UpdateRoleDto,
  UpdateStudentLoginConfigDto,
  UpdateUserStatusDto,
} from './dto/organisation.dto';
import { PaginationDto } from '../../common/dto/pagination.dto';
import { ProfileImageUploadDto } from '../../common/dto/profile-image.dto';

@ApiTags('organisations')
@Controller('organisations')
export class OrganisationsController {
  constructor(private readonly organisations: OrganisationsService) {}

  @Public()
  @Post('register')
  @ApiOperation({ summary: 'Public organisation registration and verification submission' })
  register(@Body() dto: RegisterOrganisationDto) {
    return this.organisations.register(dto);
  }

  @Public()
  @Post('invitations/accept')
  @ApiOperation({ summary: 'Accept an organisation invitation and set a password' })
  acceptInvitation(@Body() dto: AcceptInvitationDto) {
    return this.organisations.acceptInvitation(dto);
  }

  @Public()
  @Get('public/approved')
  @ApiOperation({ summary: 'Public list of approved organisations for user login selection' })
  listPublicApproved() {
    return this.organisations.listPublicApprovedOrganisations();
  }

  @Public()
  @Get('public/:slug/departments')
  @ApiOperation({ summary: 'Public list of departments and staff roles for a selected approved organisation' })
  listPublicDepartments(@Param('slug') slug: string) {
    return this.organisations.listPublicOrganisationDepartments(slug);
  }

  @Public()
  @Get('slug/:slug')
  @ApiOperation({ summary: 'Resolve an organisation by slug (public profile data only)' })
  findBySlug(@Param('slug') slug: string) {
    return this.organisations.findBySlug(slug);
  }

  @Public()
  @Get('top-exam-providers')
  @ApiOperation({
    summary: 'Public list of approved organisations, ranked by completed examinations',
  })
  topExamProviders() {
    return this.organisations.topExamProviders();
  }

  @Get()
  @RequirePermissions(PERMISSIONS.PLATFORM_ORGANISATIONS_READ)
  @ApiOperation({ summary: 'List organisations with filters and pagination' })
  list(@Query() query: OrganisationQueryDto) {
    return this.organisations.list(query);
  }

  @TenantScoped()
  @RequirePermissions(PERMISSIONS.ORG_DASHBOARD_READ)
  @Get('me/dashboard')
  @ApiOperation({ summary: 'Organisation administrator dashboard from live tenant data' })
  dashboard(@CurrentPrincipal() principal: Principal) {
    return this.organisations.dashboard(principal.tenantId!);
  }

  /** Profile-specific contract; kept separate from the dashboard payload. */
  @TenantScoped()
  @RequirePermissions(PERMISSIONS.ORG_DASHBOARD_READ)
  @Get('me/profile')
  @ApiOperation({ summary: 'Current organisation profile (OrganisationView)' })
  profile(@CurrentPrincipal() principal: Principal) {
    return this.organisations.profile(principal.tenantId!);
  }

  /** Backwards-compatible dashboard alias; /me/dashboard is the canonical route. */
  @TenantScoped()
  @RequirePermissions(PERMISSIONS.ORG_DASHBOARD_READ)
  @Get('me')
  @ApiOperation({ summary: 'Current organisation dashboard' })
  me(@CurrentPrincipal() principal: Principal) {
    return this.organisations.dashboard(principal.tenantId!);
  }

  @TenantScoped()
  @RequirePermissions(PERMISSIONS.ORG_PROFILE_MANAGE)
  @Patch('me')
  @ApiOperation({ summary: 'Update organisation profile and branding' })
  updateProfile(
    @Body() dto: UpdateOrganisationDto,
    @CurrentPrincipal() principal: Principal,
    @Req() request: RequestWithContext,
  ) {
    return this.organisations.updateProfile(principal.tenantId!, dto, principal, request);
  }

  @TenantScoped()
  @RequirePermissions(PERMISSIONS.ORG_PROFILE_MANAGE)
  @Post('me/logo')
  @ApiOperation({ summary: 'Upload or replace the organisation profile image (max 2 MB)' })
  uploadLogo(
    @Body() dto: ProfileImageUploadDto,
    @CurrentPrincipal() principal: Principal,
    @Req() request: RequestWithContext,
  ) {
    return this.organisations.uploadLogo(principal.tenantId!, dto, principal, request);
  }

  @TenantScoped()
  @RequirePermissions(PERMISSIONS.ORG_PROFILE_MANAGE)
  @Delete('me/logo')
  @ApiOperation({ summary: 'Remove the organisation profile image' })
  deleteLogo(@CurrentPrincipal() principal: Principal, @Req() request: RequestWithContext) {
    return this.organisations.deleteLogo(principal.tenantId!, principal, request);
  }

  @Public()
  @Get(':id/logo')
  @ApiOperation({ summary: 'Read an organisation profile image' })
  async readLogo(@Param('id') id: string, @Res() response: Response): Promise<void> {
    const image = await this.organisations.readLogo(id);
    response.setHeader('Content-Type', image.mimeType);
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Cache-Control', 'public, max-age=300');
    response.end(image.bytes);
  }

  @TenantScoped()
  @RequirePermissions(PERMISSIONS.ORG_USERS_READ)
  @Get('me/users')
  @ApiOperation({ summary: 'List organisation members' })
  listUsers(@Query() query: PaginationDto, @CurrentPrincipal() principal: Principal) {
    return this.organisations.listMembers(principal.tenantId!, query);
  }

  @TenantScoped()
  @RequirePermissions(PERMISSIONS.ORG_USERS_READ)
  @Get('me/departments')
  @ApiOperation({ summary: 'List the organisation department catalogue' })
  listDepartments(@CurrentPrincipal() principal: Principal) {
    return this.organisations.listDepartments(principal.tenantId!);
  }

  @TenantScoped()
  @RequirePermissions(PERMISSIONS.ORG_USERS_MANAGE)
  @Post('me/departments')
  @ApiOperation({ summary: 'Create a department inside the current organisation' })
  createDepartment(
    @Body() dto: CreateDepartmentDto,
    @CurrentPrincipal() principal: Principal,
    @Req() request: RequestWithContext,
  ) {
    return this.organisations.createDepartment(principal.tenantId!, dto, principal, request);
  }

  @TenantScoped()
  @RequirePermissions(PERMISSIONS.ORG_USERS_MANAGE)
  @Patch('me/departments/:departmentId')
  @ApiOperation({ summary: 'Update an organisation department' })
  updateDepartment(
    @Param('departmentId') departmentId: string,
    @Body() dto: UpdateDepartmentDto,
    @CurrentPrincipal() principal: Principal,
    @Req() request: RequestWithContext,
  ) {
    return this.organisations.updateDepartment(
      principal.tenantId!,
      departmentId,
      dto,
      principal,
      request,
    );
  }

  @TenantScoped()
  @RequirePermissions(PERMISSIONS.ORG_USERS_MANAGE)
  @Delete('me/departments/:departmentId')
  @ApiOperation({ summary: 'Delete an unused organisation department' })
  deleteDepartment(
    @Param('departmentId') departmentId: string,
    @CurrentPrincipal() principal: Principal,
    @Req() request: RequestWithContext,
  ) {
    return this.organisations.deleteDepartment(principal.tenantId!, departmentId, principal, request);
  }

  @TenantScoped()
  @RequirePermissions(PERMISSIONS.ORG_USERS_MANAGE)
  @Post('me/users')
  @ApiOperation({ summary: 'Invite an organisation user' })
  inviteUser(
    @Body() dto: InviteUserDto,
    @CurrentPrincipal() principal: Principal,
    @Req() request: RequestWithContext,
  ) {
    return this.organisations.inviteUser(principal.tenantId!, dto, principal, request);
  }

  @TenantScoped()
  @RequirePermissions(PERMISSIONS.ORG_USERS_MANAGE)
  @Patch('me/users/:userId')
  @ApiOperation({ summary: 'Update an organisation user profile, department and roles' })
  updateUser(
    @Param('userId') userId: string,
    @Body() dto: UpdateOrganisationUserDto,
    @CurrentPrincipal() principal: Principal,
    @Req() request: RequestWithContext,
  ) {
    return this.organisations.updateMember(principal.tenantId!, userId, dto, principal, request);
  }

  @TenantScoped()
  @RequirePermissions(PERMISSIONS.ORG_USERS_MANAGE)
  @Post('me/users/:userId/status')
  @ApiOperation({ summary: 'Change an organisation user status' })
  updateUserStatus(
    @Param('userId') userId: string,
    @Body() dto: UpdateUserStatusDto,
    @CurrentPrincipal() principal: Principal,
    @Req() request: RequestWithContext,
  ) {
    return this.organisations.updateUserStatus(
      principal.tenantId!,
      userId,
      dto,
      principal,
      request,
    );
  }

  @TenantScoped()
  @RequirePermissions(PERMISSIONS.ORG_USERS_MANAGE)
  @Post('me/users/:userId/roles')
  @ApiOperation({ summary: 'Replace an organisation user role assignments' })
  assignRoles(
    @Param('userId') userId: string,
    @Body() dto: AssignRolesDto,
    @CurrentPrincipal() principal: Principal,
    @Req() request: RequestWithContext,
  ) {
    return this.organisations.assignRoles(principal.tenantId!, userId, dto, principal, request);
  }

  @TenantScoped()
  @RequirePermissions(PERMISSIONS.ORG_ROLES_READ)
  @Get('me/permissions')
  @ApiOperation({ summary: 'Global permission catalogue available to tenant roles' })
  permissions() {
    return this.organisations.permissions();
  }

  @TenantScoped()
  @RequirePermissions(PERMISSIONS.ORG_ROLES_READ)
  @Get('me/roles')
  @ApiOperation({ summary: 'List organisation roles and their permissions' })
  listRoles(@CurrentPrincipal() principal: Principal) {
    return this.organisations.listRoles(principal.tenantId!);
  }

  @TenantScoped()
  @RequirePermissions(PERMISSIONS.ORG_ROLES_MANAGE)
  @Post('me/roles')
  @ApiOperation({ summary: 'Create a custom organisation role' })
  createRole(
    @Body() dto: CreateRoleDto,
    @CurrentPrincipal() principal: Principal,
    @Req() request: RequestWithContext,
  ) {
    return this.organisations.createRole(principal.tenantId!, dto, principal, request);
  }

  @TenantScoped()
  @RequirePermissions(PERMISSIONS.ORG_ROLES_MANAGE)
  @Patch('me/roles/:roleId')
  @ApiOperation({ summary: 'Update a custom organisation role' })
  updateRole(
    @Param('roleId') roleId: string,
    @Body() dto: UpdateRoleDto,
    @CurrentPrincipal() principal: Principal,
    @Req() request: RequestWithContext,
  ) {
    return this.organisations.updateRole(principal.tenantId!, roleId, dto, principal, request);
  }

  @TenantScoped()
  @RequirePermissions(PERMISSIONS.ORG_ROLES_MANAGE)
  @Delete('me/roles/:roleId')
  @ApiOperation({ summary: 'Delete a custom organisation role' })
  deleteRole(
    @Param('roleId') roleId: string,
    @CurrentPrincipal() principal: Principal,
    @Req() request: RequestWithContext,
  ) {
    return this.organisations.deleteRole(principal.tenantId!, roleId, principal, request);
  }

  @TenantScoped()
  @RequirePermissions(PERMISSIONS.ORG_CANDIDATES_READ)
  @Get('me/candidates')
  @ApiOperation({ summary: 'List candidates in the current organisation' })
  listCandidates(@Query() query: PaginationDto, @CurrentPrincipal() principal: Principal) {
    return this.organisations.listCandidates(principal.tenantId!, query);
  }

  @TenantScoped()
  @RequirePermissions(PERMISSIONS.ORG_CANDIDATES_MANAGE)
  @Post('me/candidates')
  @ApiOperation({ summary: 'Register a candidate in the current organisation' })
  createCandidate(
    @Body() dto: CreateCandidateDto,
    @CurrentPrincipal() principal: Principal,
    @Req() request: RequestWithContext,
  ) {
    return this.organisations.createCandidate(principal.tenantId!, dto, principal, request);
  }

  @TenantScoped()
  @RequirePermissions(PERMISSIONS.ORG_CANDIDATES_MANAGE)
  @Get('me/candidates/import/template')
  @ApiOperation({ summary: 'Download sample Excel template for bulk student import' })
  async downloadCandidateImportTemplate(@Res() response: Response): Promise<void> {
    const file = await this.organisations.buildCandidateImportTemplate();
    response.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    response.setHeader('Content-Disposition', `attachment; filename="${file.fileName}"`);
    response.setHeader('Cache-Control', 'no-store');
    response.send(file.buffer);
  }

  @TenantScoped()
  @RequirePermissions(PERMISSIONS.ORG_CANDIDATES_MANAGE)
  @Post('me/candidates/import/preview')
  @ApiOperation({ summary: 'Parse an Excel/CSV candidate file and return column mapping preview' })
  previewCandidateImport(@Body() dto: CandidateImportPreviewDto) {
    return this.organisations.previewCandidateImport(dto);
  }

  @TenantScoped()
  @RequirePermissions(PERMISSIONS.ORG_CANDIDATES_MANAGE)
  @Post('me/candidates/import')
  @ApiOperation({
    summary:
      'Bulk import candidates from Excel/CSV with mapping, validation, exam assignment and credentials',
  })
  importCandidates(
    @Body() dto: CandidateImportDto,
    @CurrentPrincipal() principal: Principal,
    @Req() request: RequestWithContext,
  ) {
    return this.organisations.importCandidates(principal.tenantId!, dto, principal, request);
  }

  @TenantScoped()
  @RequirePermissions(PERMISSIONS.ORG_CANDIDATES_MANAGE)
  @Post('me/candidates/:candidateId/exams')
  @ApiOperation({ summary: 'Associate a candidate with one or more published examinations' })
  assignCandidateExams(
    @Param('candidateId') candidateId: string,
    @Body() dto: AssignCandidateExamsDto,
    @CurrentPrincipal() principal: Principal,
    @Req() request: RequestWithContext,
  ) {
    return this.organisations.assignCandidateExams(
      principal.tenantId!,
      candidateId,
      dto.examinationIds,
      principal,
      request,
    );
  }

  @TenantScoped()
  @RequirePermissions(PERMISSIONS.ORG_DASHBOARD_READ)
  @Get('me/student-login-config')
  @ApiOperation({ summary: 'Get student login identifier and password configuration' })
  getStudentLoginConfig(@CurrentPrincipal() principal: Principal) {
    return this.organisations.getStudentLoginConfig(principal.tenantId!);
  }

  @TenantScoped()
  @RequirePermissions(PERMISSIONS.ORG_PROFILE_MANAGE)
  @Patch('me/student-login-config')
  @ApiOperation({ summary: 'Update student login identifier and password configuration' })
  updateStudentLoginConfig(
    @Body() dto: UpdateStudentLoginConfigDto,
    @CurrentPrincipal() principal: Principal,
    @Req() request: RequestWithContext,
  ) {
    return this.organisations.updateStudentLoginConfig(
      principal.tenantId!,
      dto,
      principal,
      request,
    );
  }

  @TenantScoped()
  @RequirePermissions(PERMISSIONS.ORG_DASHBOARD_READ)
  @Get('me/result-settings')
  @ApiOperation({ summary: 'Get configurable result-display settings for students' })
  getResultSettings(@CurrentPrincipal() principal: Principal) {
    return this.organisations.getResultSettings(principal.tenantId!);
  }

  @TenantScoped()
  @RequirePermissions(
    PERMISSIONS.ORG_EVALUATION_MANAGE,
    PERMISSIONS.ORG_PROFILE_MANAGE,
    PERMISSIONS.ORG_RESULTS_DISPLAY_MANAGE,
  )
  @Patch('me/result-settings')
  @ApiOperation({ summary: 'Update configurable result-display settings for students' })
  updateResultSettings(
    @Body() dto: UpdateResultDisplayConfigDto,
    @CurrentPrincipal() principal: Principal,
    @Req() request: RequestWithContext,
  ) {
    return this.organisations.updateResultSettings(principal.tenantId!, dto, principal, request);
  }

  @TenantScoped()
  @RequirePermissions(PERMISSIONS.ORG_CANDIDATES_MANAGE)
  @Post('me/candidates/:candidateId/status')
  @ApiOperation({ summary: 'Update candidate status' })
  updateCandidateStatus(
    @Param('candidateId') candidateId: string,
    @Body() dto: UpdateCandidateStatusDto,
    @CurrentPrincipal() principal: Principal,
    @Req() request: RequestWithContext,
  ) {
    return this.organisations.updateCandidateStatus(
      principal.tenantId!,
      candidateId,
      dto.status,
      principal,
      request,
    );
  }

  @TenantScoped()
  @RequirePermissions(PERMISSIONS.ORG_PROFILE_MANAGE)
  @Post('me/documents')
  @ApiOperation({ summary: 'Upload a verification document (base64, max 10 MB)' })
  uploadDocument(
    @Body() dto: DocumentUploadDto,
    @CurrentPrincipal() principal: Principal,
    @Req() request: RequestWithContext,
  ) {
    return this.organisations.uploadDocument(
      principal.tenantId!,
      principal.tenantId!,
      dto,
      principal,
      request,
    );
  }

  @RequirePermissions(PERMISSIONS.PLATFORM_VERIFICATION_REVIEW)
  @Get(':id/document')
  @ApiOperation({ summary: 'Download a verification document for review' })
  async downloadDocument(
    @Param('id') id: string,
    @Query('key') key: string,
    @CurrentPrincipal() principal: Principal,
    @Res() response: Response,
  ): Promise<void> {
    const document = await this.organisations.readDocument(principal.tenantId, id, key);
    response.setHeader('Content-Type', document.mimeType);
    response.setHeader('Content-Disposition', `inline; filename="${document.fileName}"`);
    response.end(document.bytes);
  }

  @RequirePermissions(PERMISSIONS.PLATFORM_ORGANISATIONS_READ)
  @Get(':id')
  @ApiOperation({ summary: 'Organisation detail with verification history and counts' })
  detail(@Param('id') id: string) {
    return this.organisations.detail(id);
  }

  @RequirePermissions(
    PERMISSIONS.PLATFORM_VERIFICATION_REVIEW,
    PERMISSIONS.PLATFORM_ORGANISATIONS_MANAGE,
  )
  @Post(':id/review')
  @ApiOperation({ summary: 'Approve, reject, suspend or request more information' })
  review(
    @Param('id') id: string,
    @Body() dto: ReviewOrganisationDto,
    @CurrentPrincipal() principal: Principal,
    @Req() request: RequestWithContext,
  ) {
    return this.organisations.review(id, dto, principal, request);
  }

  @RequirePermissions(PERMISSIONS.PLATFORM_ORGANISATIONS_MANAGE)
  @Get(':id/deletion-status')
  @ApiOperation({
    summary: 'Read permanent organisation deletion progress and retryable failure details',
  })
  deletionStatus(@Param('id') id: string) {
    return this.organisations.organisationDeletionStatus(id);
  }

  @RequireStepUp()
  @RequirePermissions(PERMISSIONS.PLATFORM_ORGANISATIONS_MANAGE)
  @Post(':id/permanent-delete')
  @ApiOperation({
    summary:
      'Permanently delete a rejected organisation after recording a verified backup reference',
  })
  permanentlyDelete(
    @Param('id') id: string,
    @Body() dto: PermanentlyDeleteOrganisationDto,
    @CurrentPrincipal() principal: Principal,
    @Req() request: RequestWithContext,
  ) {
    return this.organisations.permanentlyDelete(id, dto, principal, request);
  }
}
