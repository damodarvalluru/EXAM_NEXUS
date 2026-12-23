import { Body, Controller, Delete, Get, Param, Patch, Post, Query, Req } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { PERMISSIONS, type Principal } from '@examnexus/shared';
import { CurrentPrincipal } from '../../common/decorators/current-principal.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { TenantScoped } from '../../common/decorators/tenant-scoped.decorator';
import type { RequestWithContext } from '../../common/middleware/request-context.middleware';
import { ExaminationsService } from './examinations.service';
import { ExaminationAccessLinksService } from './examination-access-links.service';
import {
  BulkQuestionsDto,
  ChangeExaminationStudentPasswordDto,
  CreateCandidateCredentialsDto,
  CreateExaminationDto,
  CreateQuestionBankDto,
  EligibilityDto,
  ExaminationQueryDto,
  GenerateAiQuestionsDto,
  QuestionImportDto,
  QuestionImportPreviewDto,
  UpdateExamStatusDto,
  UpdateExaminationDto,
  UpdateExaminationStudentLoginConfigDto,
  UpdateQuestionDto,
} from './dto/examination.dto';

@ApiTags('examinations')
@TenantScoped()
@Controller('examinations')
export class ExaminationsController {
  constructor(
    private readonly examinations: ExaminationsService,
    private readonly accessLinks: ExaminationAccessLinksService,
  ) {}

  @Get('question-banks')
  @RequirePermissions(PERMISSIONS.ORG_QUESTION_BANK_READ)
  @ApiOperation({ summary: 'List tenant question banks' })
  banks(@CurrentPrincipal() principal: Principal) {
    return this.examinations.listBanks(principal.tenantId!);
  }

  @Post('question-banks')
  @RequirePermissions(PERMISSIONS.ORG_QUESTION_BANK_MANAGE)
  @ApiOperation({ summary: 'Create a question bank' })
  createBank(@Body() dto: CreateQuestionBankDto, @CurrentPrincipal() principal: Principal, @Req() request: RequestWithContext) {
    return this.examinations.createBank(principal.tenantId!, dto, principal, request);
  }

  @Post('question-banks/:bankId/questions')
  @RequirePermissions(PERMISSIONS.ORG_QUESTION_BANK_MANAGE)
  @ApiOperation({ summary: 'Add one or many questions to a bank (max 200)' })
  createQuestions(
    @Param('bankId') bankId: string,
    @Body() dto: BulkQuestionsDto,
    @CurrentPrincipal() principal: Principal,
    @Req() request: RequestWithContext,
  ) {
    return this.examinations.createQuestions(principal.tenantId!, bankId, dto, principal, request);
  }

  @Post('question-banks/:bankId/import/preview')
  @RequirePermissions(PERMISSIONS.ORG_QUESTION_BANK_MANAGE)
  @ApiOperation({ summary: 'Preview and validate question bank import from Word (.docx), Excel, CSV, JSON or text' })
  previewQuestionImport(@Body() dto: QuestionImportPreviewDto) {
    return this.examinations.previewQuestionImport(dto);
  }

  @Post('question-banks/:bankId/import')
  @RequirePermissions(PERMISSIONS.ORG_QUESTION_BANK_MANAGE)
  @ApiOperation({ summary: 'Import validated questions into a question bank from Word (.docx), Excel, CSV, JSON or text' })
  importQuestions(
    @Param('bankId') bankId: string,
    @Body() dto: QuestionImportDto,
    @CurrentPrincipal() principal: Principal,
    @Req() request: RequestWithContext,
  ) {
    return this.examinations.importQuestions(principal.tenantId!, bankId, dto, principal, request);
  }

  @Post('question-banks/:bankId/generate-ai')
  @RequirePermissions(PERMISSIONS.ORG_QUESTION_BANK_MANAGE)
  @ApiOperation({ summary: 'Generate AI-assisted question drafts for faculty review (never auto-published)' })
  generateAiQuestions(
    @Param('bankId') bankId: string,
    @Body() dto: GenerateAiQuestionsDto,
    @CurrentPrincipal() principal: Principal,
    @Req() request: RequestWithContext,
  ) {
    return this.examinations.generateAiQuestions(principal.tenantId!, bankId, dto, principal, request);
  }

  @Get('question-banks/:bankId/export')
  @RequirePermissions(PERMISSIONS.ORG_QUESTION_BANK_READ)
  @ApiOperation({ summary: 'Export a question bank as JSON or CSV' })
  exportQuestions(
    @Param('bankId') bankId: string,
    @Query('format') format: 'csv' | 'json' | undefined,
    @CurrentPrincipal() principal: Principal,
  ) {
    return this.examinations.exportQuestions(principal.tenantId!, bankId, format === 'csv' ? 'csv' : 'json');
  }

  @Get('questions')
  @RequirePermissions(PERMISSIONS.ORG_QUESTION_BANK_READ)
  @ApiOperation({ summary: 'List questions, optionally filtered by bank' })
  questions(@Query('bankId') bankId: string | undefined, @CurrentPrincipal() principal: Principal) {
    return this.examinations.listQuestions(principal.tenantId!, bankId);
  }

  @Patch('questions/:questionId')
  @RequirePermissions(PERMISSIONS.ORG_QUESTION_BANK_MANAGE)
  @ApiOperation({ summary: 'Update a question and its options' })
  updateQuestion(
    @Param('questionId') questionId: string,
    @Body() dto: UpdateQuestionDto,
    @CurrentPrincipal() principal: Principal,
    @Req() request: RequestWithContext,
  ) {
    return this.examinations.updateQuestion(principal.tenantId!, questionId, dto, principal, request);
  }

  @Delete('questions/:questionId')
  @RequirePermissions(PERMISSIONS.ORG_QUESTION_BANK_MANAGE)
  @ApiOperation({ summary: 'Delete an unused question' })
  deleteQuestion(
    @Param('questionId') questionId: string,
    @CurrentPrincipal() principal: Principal,
    @Req() request: RequestWithContext,
  ) {
    return this.examinations.deleteQuestion(principal.tenantId!, questionId, principal, request);
  }

  @Get('attempts')
  @RequirePermissions(PERMISSIONS.ORG_EXAMINATIONS_READ)
  @ApiOperation({ summary: 'List examination attempts for live monitoring' })
  attempts(@Query('examinationId') examId: string | undefined, @CurrentPrincipal() principal: Principal) {
    return this.examinations.listAttempts(principal.tenantId!, examId);
  }

  @Post('candidates/:candidateId/credentials')
  @RequirePermissions(PERMISSIONS.ORG_CANDIDATES_MANAGE)
  @ApiOperation({ summary: 'Enable candidate portal access with configured or generated temporary password' })
  createCredentials(
    @Param('candidateId') candidateId: string,
    @Body() dto: CreateCandidateCredentialsDto,
    @CurrentPrincipal() principal: Principal,
    @Req() request: RequestWithContext,
  ) {
    return this.examinations.createCandidateCredentials(principal.tenantId!, candidateId, dto, principal, request);
  }

  @Post('candidates/:candidateId/credentials/reset')
  @RequirePermissions(PERMISSIONS.ORG_CANDIDATES_MANAGE)
  @ApiOperation({ summary: 'Reset candidate portal password and deliver new temporary credentials' })
  resetCredentials(
    @Param('candidateId') candidateId: string,
    @Body() dto: CreateCandidateCredentialsDto,
    @CurrentPrincipal() principal: Principal,
    @Req() request: RequestWithContext,
  ) {
    return this.examinations.resetCandidateCredentials(principal.tenantId!, candidateId, dto, principal, request);
  }

  @Get()
  @RequirePermissions(PERMISSIONS.ORG_EXAMINATIONS_READ)
  @ApiOperation({ summary: 'List examinations with filters and pagination' })
  list(@Query() query: ExaminationQueryDto, @CurrentPrincipal() principal: Principal) {
    return this.examinations.list(principal.tenantId!, query);
  }

  @Post()
  @RequirePermissions(PERMISSIONS.ORG_EXAMINATIONS_MANAGE)
  @ApiOperation({ summary: 'Create a draft examination with sections and security policy' })
  create(@Body() dto: CreateExaminationDto, @CurrentPrincipal() principal: Principal, @Req() request: RequestWithContext) {
    return this.examinations.create(principal.tenantId!, dto, principal, request);
  }

  @Get(':id')
  @RequirePermissions(PERMISSIONS.ORG_EXAMINATIONS_READ)
  @ApiOperation({ summary: 'Examination detail including sections and question count' })
  detail(@Param('id') id: string, @CurrentPrincipal() principal: Principal) {
    return this.examinations.detail(principal.tenantId!, id);
  }

  @Patch(':id')
  @RequirePermissions(PERMISSIONS.ORG_EXAMINATIONS_MANAGE)
  @ApiOperation({ summary: 'Update a draft examination' })
  update(
    @Param('id') id: string,
    @Body() dto: UpdateExaminationDto,
    @CurrentPrincipal() principal: Principal,
    @Req() request: RequestWithContext,
  ) {
    return this.examinations.update(principal.tenantId!, id, dto, principal, request);
  }

  @Patch(':id/student-login-config')
  @RequirePermissions(PERMISSIONS.ORG_EXAMINATIONS_MANAGE)
  @ApiOperation({ summary: 'Save the required examination student identifier and password configuration' })
  updateStudentLoginConfig(
    @Param('id') id: string,
    @Body() dto: UpdateExaminationStudentLoginConfigDto,
    @CurrentPrincipal() principal: Principal,
    @Req() request: RequestWithContext,
  ) {
    return this.examinations.updateStudentLoginConfig(principal.tenantId!, id, dto, principal, request);
  }

  @Post(':id/student-password')
  @ApiOperation({ summary: 'Set a candidate examination password after verified first access' })
  changeStudentPassword(
    @Param('id') id: string,
    @Body() dto: ChangeExaminationStudentPasswordDto,
    @CurrentPrincipal() principal: Principal,
  ) {
    return this.examinations.changeExamCandidatePassword(principal.tenantId!, id, principal, dto.password);
  }

  @Post(':id/publish')
  @RequirePermissions(PERMISSIONS.ORG_EXAMINATIONS_MANAGE)
  @ApiOperation({ summary: 'Validate and publish an immutable examination version' })
  publish(@Param('id') id: string, @CurrentPrincipal() principal: Principal, @Req() request: RequestWithContext) {
    return this.examinations.publish(principal.tenantId!, id, principal, request);
  }

  @Post(':id/access-link')
  @RequirePermissions(PERMISSIONS.ORG_EXAMINATIONS_MANAGE)
  @ApiOperation({ summary: 'Regenerate the public examination access link using the organisation identifier settings' })
  regenerateAccessLink(
    @Param('id') id: string,
    @CurrentPrincipal() principal: Principal,
    @Req() request: RequestWithContext,
  ) {
    return this.accessLinks.regenerateLink(principal.tenantId!, id, principal, request);
  }

  @Post(':id/status')
  @RequirePermissions(PERMISSIONS.ORG_EXAMINATIONS_MANAGE)
  @ApiOperation({ summary: 'Transition examination status (LIVE, PAUSED, COMPLETED, CANCELLED)' })
  status(
    @Param('id') id: string,
    @Body() dto: UpdateExamStatusDto,
    @CurrentPrincipal() principal: Principal,
    @Req() request: RequestWithContext,
  ) {
    return this.examinations.updateStatus(principal.tenantId!, id, dto, principal, request);
  }

  @Get(':id/eligibility')
  @RequirePermissions(PERMISSIONS.ORG_EXAMINATIONS_READ)
  @ApiOperation({ summary: 'List candidates eligible for an examination' })
  eligibility(@Param('id') id: string, @CurrentPrincipal() principal: Principal) {
    return this.examinations.listEligibility(principal.tenantId!, id);
  }

  @Post(':id/eligibility')
  @RequirePermissions(PERMISSIONS.ORG_EXAMINATIONS_MANAGE)
  @ApiOperation({ summary: 'Replace the eligible candidate list' })
  setEligibility(
    @Param('id') id: string,
    @Body() dto: EligibilityDto,
    @CurrentPrincipal() principal: Principal,
    @Req() request: RequestWithContext,
  ) {
    return this.examinations.setEligibility(principal.tenantId!, id, dto, principal, request);
  }

  @Get(':id/attempts')
  @RequirePermissions(PERMISSIONS.ORG_LIVE_MONITORING)
  @ApiOperation({ summary: 'List attempts for a single examination' })
  examAttempts(@Param('id') id: string, @CurrentPrincipal() principal: Principal) {
    return this.examinations.listAttempts(principal.tenantId!, id);
  }
}
