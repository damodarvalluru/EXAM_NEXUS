import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { Prisma, type Examination, type ExaminationVersion } from '@prisma/client';
import {
  ERROR_CODES,
  ExamStatus,
  isStrongPassword,
  type AttemptSummaryView,
  type CandidateCredentialsResult,
  type EligibilityView,
  type ExamSectionView,
  type ExamView,
  type ExaminationStudentLoginConfig,
  type Principal,
  type QuestionBankItemView,
  type QuestionBankView,
  type QuestionImportPreview,
  type QuestionImportResult,
  type QuestionView,
} from '@examnexus/shared';
import { PrismaService } from '../../database/prisma.service';
import { AuditService } from '../../common/services/audit.service';
import { CryptoService } from '../../common/crypto/crypto.service';
import { NotificationDispatchService } from '../../common/services/notification-dispatch.service';
import {
  normaliseAnswer,
  snapshotHash,
  type ExaminationSnapshot,
  type SnapshotQuestion,
} from './grading';
import { parseQuestionImportFile } from './question-import';
import { AiQuestionGeneratorService } from './ai-question-generator.service';
import {
  hasExplicitResultDisplaySetting,
  normalizeResultDisplayConfig,
  normalizeStudentLoginConfig,
} from './result-config';
import { ExaminationAccessLinksService } from './examination-access-links.service';
import { ResultLinksService } from './result-links.service';
import {
  deriveExaminationPassword,
  examinationLoginConfigHash,
  normalizeExaminationStudentLoginConfig,
  passwordMatchesRule,
} from './student-login-config';
import type { RequestWithContext } from '../../common/middleware/request-context.middleware';
import type {
  BulkQuestionsDto,
  CreateCandidateCredentialsDto,
  CreateExaminationDto,
  CreateQuestionBankDto,
  CreateQuestionDto,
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

const STATUS_TRANSITIONS: Record<ExamStatus, readonly ExamStatus[]> = {
  DRAFT: ['SCHEDULED', 'CANCELLED', 'ARCHIVED'],
  SCHEDULED: ['LIVE', 'PAUSED', 'COMPLETED', 'CANCELLED'],
  LIVE: ['PAUSED', 'COMPLETED', 'CANCELLED'],
  PAUSED: ['LIVE', 'COMPLETED', 'CANCELLED'],
  COMPLETED: ['ARCHIVED'],
  CANCELLED: ['ARCHIVED'],
  ARCHIVED: [],
};

function toDate(value: string | undefined, field: string): Date | undefined {
  if (!value) return undefined;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw new BadRequestException({ code: ERROR_CODES.VALIDATION_ERROR, message: `Invalid ${field}` });
  }
  return parsed;
}

@Injectable()
export class ExaminationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly crypto: CryptoService,
    @Optional() private readonly notifications?: NotificationDispatchService,
    @Optional() private readonly resultLinks?: ResultLinksService,
    @Optional() private readonly accessLinks?: ExaminationAccessLinksService,
    @Optional() private readonly aiQuestions?: AiQuestionGeneratorService,
  ) {}

  // -------------------------------------------------------------------------
  // Question banks
  // -------------------------------------------------------------------------

  async listBanks(tenantId: string): Promise<QuestionBankView[]> {
    return this.prisma.withTenant(tenantId, async (tx) => {
      const banks = await tx.questionBank.findMany({ orderBy: { createdAt: 'desc' } });
      if (banks.length === 0) return [];

      const counts = await tx.question.groupBy({
        by: ['bankId'],
        where: { bankId: { in: banks.map((bank) => bank.id) } },
        _count: { _all: true },
      });
      const countMap = new Map(counts.map((row) => [row.bankId, row._count._all]));

      return banks.map((bank) => ({
        id: bank.id,
        name: bank.name,
        description: bank.description,
        category: bank.category,
        questionCount: countMap.get(bank.id) ?? 0,
        createdAt: bank.createdAt.toISOString(),
      }));
    });
  }

  async createBank(
    tenantId: string,
    dto: CreateQuestionBankDto,
    principal: Principal | null,
    request: RequestWithContext,
  ): Promise<QuestionBankView> {
    const bank = await this.prisma.withTenant(tenantId, (tx) =>
      tx.questionBank.create({
        data: {
          tenantId,
          name: dto.name,
          description: dto.description,
          category: dto.category,
          createdBy: principal?.userId ?? null,
        },
      }),
    );
    await this.audit.record({
      actorUserId: principal?.userId,
      tenantId,
      action: 'question_bank.create',
      resourceType: 'question_bank',
      resourceId: bank.id,
      newValues: { name: bank.name },
      request,
    });
    return { id: bank.id, name: bank.name, description: bank.description, category: bank.category, questionCount: 0, createdAt: bank.createdAt.toISOString() };
  }

  async listQuestions(tenantId: string, bankId?: string): Promise<QuestionBankItemView[]> {
    return this.prisma.withTenant(tenantId, async (tx) => {
      const questions = await tx.question.findMany({
        where: { ...(bankId ? { bankId } : {}), isActive: true },
        orderBy: { createdAt: 'desc' },
        take: 300,
        include: { options: { orderBy: { position: 'asc' } } },
      });
      return questions.map((question) => this.toQuestionBankItemView(question));
    });
  }

  async generateAiQuestions(
    tenantId: string,
    bankId: string,
    dto: GenerateAiQuestionsDto,
    principal: Principal | null,
    request: RequestWithContext,
  ) {
    if (!this.aiQuestions) {
      throw new BadRequestException({
        code: ERROR_CODES.SERVICE_UNAVAILABLE,
        message: 'AI question generation is not available on this server.',
      });
    }
    // Ensure bank belongs to tenant.
    await this.listQuestions(tenantId, bankId).then(() => undefined).catch(() => undefined);
    const bank = await this.prisma.withTenant(tenantId, (tx) =>
      tx.questionBank.findFirst({ where: { id: bankId, tenantId } }),
    );
    if (!bank) {
      throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Question bank not found' });
    }
    const result = await this.aiQuestions.generateDrafts({
      topic: dto.topic,
      questionType: dto.questionType,
      difficulty: dto.difficulty,
      count: dto.count ?? 5,
      marks: dto.marks ?? 1,
      negativeMarks: dto.negativeMarks ?? 0,
      instructions: dto.instructions,
    });
    await this.audit.record({
      actorUserId: principal?.userId,
      tenantId,
      action: 'question.ai_generated',
      resourceType: 'question_bank',
      resourceId: bankId,
      newValues: {
        topic: dto.topic,
        questionType: dto.questionType,
        difficulty: dto.difficulty,
        count: result.drafts.length,
        provider: result.provider,
        model: result.model,
      },
      request,
    });
    return result;
  }

  async exportQuestions(tenantId: string, bankId: string, format: 'csv' | 'json' = 'json') {
    const bank = await this.prisma.withTenant(tenantId, (tx) =>
      tx.questionBank.findFirst({ where: { id: bankId, tenantId } }),
    );
    if (!bank) {
      throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Question bank not found' });
    }
    const questions = await this.listQuestions(tenantId, bankId);
    if (format === 'csv') {
      const header = ['type', 'difficulty', 'prompt', 'marks', 'negativeMarks', 'explanation', 'tags', 'options'];
      const escape = (value: unknown) => {
        const text = String(value ?? '');
        return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
      };
      const rows = questions.map((q) =>
        [
          q.type,
          q.difficulty,
          q.prompt,
          q.marks,
          q.negativeMarks,
          q.explanation ?? '',
          (q.tags ?? []).join('|'),
          JSON.stringify(q.options ?? []),
        ].map(escape).join(','),
      );
      const content = [header.join(','), ...rows].join('\n');
      return {
        fileName: `${bank.name.replace(/[^a-zA-Z0-9-_]+/g, '_') || 'question-bank'}.csv`,
        contentType: 'text/csv; charset=utf-8',
        contentBase64: Buffer.from(content, 'utf8').toString('base64'),
      };
    }
    return {
      fileName: `${bank.name.replace(/[^a-zA-Z0-9-_]+/g, '_') || 'question-bank'}.json`,
      contentType: 'application/json; charset=utf-8',
      contentBase64: Buffer.from(JSON.stringify({ bank: { id: bank.id, name: bank.name }, questions }, null, 2), 'utf8').toString('base64'),
    };
  }

  async previewQuestionImport(dto: QuestionImportPreviewDto): Promise<QuestionImportPreview> {
    const buffer = Buffer.from(dto.contentBase64, 'base64');
    if (!buffer.byteLength || buffer.byteLength > 10 * 1024 * 1024) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Import file must be between 1 byte and 10 MB',
      });
    }
    try {
      const preview = await parseQuestionImportFile(dto.fileName, buffer);
      if (!preview.totalParsed) {
        throw new Error('No questions could be detected in the uploaded file');
      }
      return preview;
    } catch (error) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: error instanceof Error ? error.message : 'Unable to parse question bank file',
      });
    }
  }

  async importQuestions(
    tenantId: string,
    bankId: string,
    dto: QuestionImportDto,
    principal: Principal | null,
    request: RequestWithContext,
  ): Promise<QuestionImportResult> {
    const preview = await this.previewQuestionImport(dto);
    const validQuestions = dto.questions?.length
      ? dto.questions
      : preview.questions
          .filter((item) => item.valid)
          .map((item) => ({
            type: item.type,
            prompt: item.prompt,
            marks: item.marks,
            negativeMarks: item.negativeMarks,
            difficulty: item.difficulty as CreateQuestionDto['difficulty'],
            explanation: item.explanation,
            tags: item.tags,
            options: item.options,
          }));

    if (!validQuestions.length) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: preview.errors[0]?.message ?? 'No valid questions found to import',
        details: { errors: preview.errors },
      });
    }

    const created = await this.createQuestions(
      tenantId,
      bankId,
      { questions: validQuestions },
      principal,
      request,
    );

    await this.audit.record({
      actorUserId: principal?.userId,
      tenantId,
      action: 'question.bulk_import',
      resourceType: 'question_bank',
      resourceId: bankId,
      newValues: {
        format: preview.detectedFormat,
        totalParsed: preview.totalParsed,
        importedCount: created.length,
        failedCount: preview.invalidCount,
      },
      request,
    });

    return {
      bankId,
      totalParsed: preview.totalParsed,
      importedCount: created.length,
      failedCount: preview.invalidCount,
      errors: preview.errors,
      questions: created as QuestionBankItemView[],
    };
  }

  async createQuestions(
    tenantId: string,
    bankId: string,
    dto: BulkQuestionsDto | CreateQuestionDto,
    principal: Principal | null,
    request: RequestWithContext,
  ): Promise<QuestionView[]> {
    const inputs = 'questions' in dto ? dto.questions : [dto];
    if (!inputs.length) throw new BadRequestException({ code: ERROR_CODES.VALIDATION_ERROR, message: 'No questions supplied' });

    const created = await this.prisma.withTenant(tenantId, async (tx) => {
      const bank = await tx.questionBank.findUnique({ where: { id: bankId } });
      if (!bank) throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Question bank not found' });
      const rows: QuestionView[] = [];
      for (const input of inputs) {
        this.assertOptions(input.type, input.options ?? []);
        const question = await tx.question.create({
          data: {
            tenantId,
            bankId,
            type: input.type,
            difficulty: input.difficulty ?? 'MEDIUM',
            prompt: input.prompt,
            explanation: input.explanation,
            marks: input.marks,
            negativeMarks: input.negativeMarks ?? 0,
            tags: input.tags ?? [],
            createdBy: principal?.userId ?? null,
            options: {
              create: (input.options ?? []).map((option, index) => ({
                tenantId,
                label: option.label,
                content: option.content,
                isCorrect: option.isCorrect ?? false,
                position: option.position ?? index,
              })),
            },
          },
          include: { options: { orderBy: { position: 'asc' } } },
        });
        rows.push(this.toQuestionBankItemView(question));
      }
      return rows;
    });
    await this.audit.record({
      actorUserId: principal?.userId,
      tenantId,
      action: 'question.create',
      resourceType: 'question_bank',
      resourceId: bankId,
      newValues: { count: created.length },
      request,
    });
    return created;
  }

  async updateQuestion(
    tenantId: string,
    questionId: string,
    dto: UpdateQuestionDto,
    principal: Principal | null,
    request: RequestWithContext,
  ): Promise<QuestionView> {
    const question = await this.prisma.withTenant(tenantId, async (tx) => {
      const existing = await tx.question.findUnique({ where: { id: questionId } });
      if (!existing) throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Question not found' });
      if (await this.isPublishedQuestion(tx, tenantId, questionId)) {
        throw new ConflictException({
          code: ERROR_CODES.CONFLICT,
          message: 'Question is referenced by a published examination version and is immutable',
        });
      }
      if (dto.options) this.assertOptions(existing.type, dto.options);
      const updated = await tx.question.update({
        where: { id: questionId },
        data: {
          prompt: dto.prompt,
          marks: dto.marks,
          negativeMarks: dto.negativeMarks,
          difficulty: dto.difficulty,
          explanation: dto.explanation,
          isActive: dto.isActive,
        },
      });
      if (dto.options) {
        await tx.questionOption.deleteMany({ where: { questionId } });
        await tx.questionOption.createMany({
          data: dto.options.map((option, index) => ({
            tenantId,
            questionId,
            label: option.label,
            content: option.content,
            isCorrect: option.isCorrect ?? false,
            position: option.position ?? index,
          })),
        });
      }
      const withOptions = await tx.question.findUniqueOrThrow({
        where: { id: updated.id },
        include: { options: { orderBy: { position: 'asc' } } },
      });
      return withOptions;
    });
    await this.audit.record({
      actorUserId: principal?.userId,
      tenantId,
      action: 'question.update',
      resourceType: 'question',
      resourceId: questionId,
      newValues: dto as unknown as Record<string, unknown>,
      request,
    });
    return this.toQuestionBankItemView(question);
  }

  async deleteQuestion(tenantId: string, questionId: string, principal: Principal | null, request: RequestWithContext) {
    await this.prisma.withTenant(tenantId, async (tx) => {
      const question = await tx.question.findUnique({
        where: { id: questionId },
        include: { _count: { select: { answers: true, setItems: true } } },
      });
      if (!question) throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Question not found' });
      if (question._count.answers > 0 || question._count.setItems > 0 || await this.isPublishedQuestion(tx, tenantId, questionId)) {
        throw new ConflictException({
          code: ERROR_CODES.CONFLICT,
          message: 'Question is referenced by a published examination version or attempt and cannot be deleted',
        });
      }
      await tx.question.delete({ where: { id: questionId } });
    });
    await this.audit.record({
      actorUserId: principal?.userId,
      tenantId,
      action: 'question.delete',
      resourceType: 'question',
      resourceId: questionId,
      request,
    });
    return { success: true as const };
  }

  // -------------------------------------------------------------------------
  // Examinations
  // -------------------------------------------------------------------------

  async list(tenantId: string, query: ExaminationQueryDto) {
    return this.prisma.withTenant(tenantId, async (tx) => {
      const where: Prisma.ExaminationWhereInput = {
        ...(query.status ? { status: query.status as Prisma.ExaminationWhereInput['status'] } : {}),
        ...(query.search ? { title: { contains: query.search } } : {}),
      };
      const rows = await tx.examination.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      });
      const total = await tx.examination.count({ where });

      const items: ExamView[] = [];
      for (const row of rows) {
        items.push(await this.toExamView(tx, row));
      }

      return {
        items,
        total,
        page: query.page,
        pageSize: query.pageSize,
      };
    });
  }

  async detail(tenantId: string, examId: string): Promise<ExamView> {
    return this.prisma.withTenant((tenantId), async (tx) => {
      const exam = await tx.examination.findUnique({ where: { id: examId } });
      if (!exam) throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Examination not found' });
      return this.toExamView(tx, exam);
    });
  }

  async create(
    tenantId: string,
    dto: CreateExaminationDto,
    principal: Principal | null,
    request: RequestWithContext,
  ): Promise<ExamView> {
    const startsAt = toDate(dto.startsAt, 'startsAt');
    const endsAt = toDate(dto.endsAt, 'endsAt');
    if (startsAt && endsAt && startsAt >= endsAt) {
      throw new BadRequestException({ code: ERROR_CODES.VALIDATION_ERROR, message: 'endsAt must be after startsAt' });
    }

    const examId = await this.prisma.withTenant(tenantId, async (tx) => {
      const exam = await tx.examination.create({
        data: {
          tenantId,
          title: dto.title,
          description: dto.description,
          category: dto.category,
          type: dto.type,
          instructions: dto.instructions,
          durationMinutes: dto.durationMinutes,
          startsAt,
          endsAt,
          timezone: dto.timezone ?? 'UTC',
          maxAttempts: dto.maxAttempts ?? 1,
          passingMarks: dto.passingMarks,
          totalMarks: dto.totalMarks,
          negativeMarking: dto.negativeMarking ?? 0,
          randomiseQuestions: dto.randomiseQuestions ?? false,
          randomiseOptions: dto.randomiseOptions ?? false,
          ...(dto.resultDisplayConfig
            ? { resultDisplayConfig: normalizeResultDisplayConfig(dto.resultDisplayConfig) as unknown as Prisma.InputJsonValue }
            : {}),
          createdBy: principal?.userId ?? null,
          status: 'DRAFT',
        },
      });
      await this.replaceSections(tx, tenantId, exam.id, dto.sections ?? [], dto.type);
      if (dto.securityPolicy) {
        await tx.examinationSecurityPolicy.create({
          data: {
            tenantId,
            examinationId: exam.id,
            profile: dto.securityPolicy.profile ?? 'STANDARD_BROWSER',
            requireFullscreen: dto.securityPolicy.requireFullscreen ?? false,
            tabSwitchEvents: dto.securityPolicy.tabSwitchEvents ?? true,
            screenCapturePolicy: dto.securityPolicy.screenCapturePolicy ?? 'ALLOW',
            cameraPolicy: dto.securityPolicy.cameraPolicy ?? 'OPTIONAL',
            permittedUrls: dto.securityPolicy.permittedUrls ?? [],
            reconnectionLimit: dto.securityPolicy.reconnectionLimit ?? 3,
          },
        });
      }
      return exam.id;
    });

    await this.audit.record({
      actorUserId: principal?.userId,
      tenantId,
      action: 'examination.create',
      resourceType: 'examination',
      resourceId: examId,
      newValues: { title: dto.title, type: dto.type },
      request,
    });
    return this.detail(tenantId, examId);
  }

  async update(
    tenantId: string,
    examId: string,
    dto: UpdateExaminationDto,
    principal: Principal | null,
    request: RequestWithContext,
  ): Promise<ExamView> {
    const startsAt = toDate(dto.startsAt, 'startsAt');
    const endsAt = toDate(dto.endsAt, 'endsAt');
    await this.prisma.withTenant(tenantId, async (tx) => {
      const exam = await tx.examination.findUnique({ where: { id: examId } });
      if (!exam) throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Examination not found' });
      if (exam.publishedAt || exam.status !== 'DRAFT') {
        throw new ConflictException({
          code: ERROR_CODES.CONFLICT,
          message: 'A published examination is immutable; create a new version instead',
        });
      }
      await tx.examination.update({
        where: { id: examId },
        data: {
          title: dto.title,
          description: dto.description,
          category: dto.category,
          instructions: dto.instructions,
          durationMinutes: dto.durationMinutes,
          startsAt,
          endsAt,
          timezone: dto.timezone,
          maxAttempts: dto.maxAttempts,
          passingMarks: dto.passingMarks,
          totalMarks: dto.totalMarks,
          negativeMarking: dto.negativeMarking,
          randomiseQuestions: dto.randomiseQuestions,
          randomiseOptions: dto.randomiseOptions,
          ...(dto.resultDisplayConfig !== undefined
            ? { resultDisplayConfig: normalizeResultDisplayConfig(dto.resultDisplayConfig) as unknown as Prisma.InputJsonValue }
            : {}),
        },
      });
      if (dto.sections) await this.replaceSections(tx, tenantId, examId, dto.sections, exam.type);
      if (dto.securityPolicy) {
        const existing = await tx.examinationSecurityPolicy.findUnique({ where: { examinationId: examId } });
        const policy = {
          profile: dto.securityPolicy.profile ?? existing?.profile ?? 'STANDARD_BROWSER',
          requireFullscreen: dto.securityPolicy.requireFullscreen ?? existing?.requireFullscreen ?? false,
          tabSwitchEvents: dto.securityPolicy.tabSwitchEvents ?? existing?.tabSwitchEvents ?? true,
          screenCapturePolicy: dto.securityPolicy.screenCapturePolicy ?? existing?.screenCapturePolicy ?? 'ALLOW',
          cameraPolicy: dto.securityPolicy.cameraPolicy ?? existing?.cameraPolicy ?? 'OPTIONAL',
          permittedUrls: dto.securityPolicy.permittedUrls ?? existing?.permittedUrls ?? [],
          reconnectionLimit: dto.securityPolicy.reconnectionLimit ?? existing?.reconnectionLimit ?? 3,
        };
        await tx.examinationSecurityPolicy.upsert({
          where: { examinationId: examId },
          create: { tenantId, examinationId: examId, ...policy },
          update: policy,
        });
      }
    });
    await this.audit.record({
      actorUserId: principal?.userId,
      tenantId,
      action: 'examination.update',
      resourceType: 'examination',
      resourceId: examId,
      newValues: dto as unknown as Record<string, unknown>,
      request,
    });
    return this.detail(tenantId, examId);
  }

  async publish(
    tenantId: string,
    examId: string,
    principal: Principal | null,
    request: RequestWithContext,
  ): Promise<ExamView> {
    await this.prisma.withTenant(tenantId, async (tx) => {
      const exam = await tx.examination.findUnique({ where: { id: examId } });
      if (!exam) throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Examination not found' });
      if (exam.status !== 'DRAFT') {
        throw new ConflictException({ code: ERROR_CODES.CONFLICT, message: 'Only draft examinations can be published' });
      }
      const organisation = await tx.organisation.findUnique({
        where: { id: tenantId },
        select: { resultDisplayConfig: true },
      });
      if (!organisation || !hasExplicitResultDisplaySetting(organisation.resultDisplayConfig)) {
        throw new BadRequestException({
          code: ERROR_CODES.VALIDATION_ERROR,
          message: 'Configure whether students see scores immediately in organisation result settings before publishing.',
        });
      }
      const loginConfig = normalizeExaminationStudentLoginConfig(exam.studentLoginConfig);
      await this.synchronizeExamCredentialsTx(tx, tenantId, examId, loginConfig);
      const sections = await this.readSections(tx, tenantId, examId);
      const questionIds = sections.flatMap((section) => section.questionIds);
      if (!questionIds.length) {
        throw new BadRequestException({ code: ERROR_CODES.VALIDATION_ERROR, message: 'At least one question is required' });
      }
      const uniqueIds = [...new Set(questionIds)];
      const questions = await tx.question.findMany({
        where: { id: { in: uniqueIds }, isActive: true },
        include: { options: { orderBy: { position: 'asc' } } },
      });
      if (questions.length !== uniqueIds.length) {
        throw new BadRequestException({ code: ERROR_CODES.VALIDATION_ERROR, message: 'One or more questions are missing or inactive' });
      }
      const marks = questions.reduce((sum, question) => sum + question.marks, 0);
      if (marks > exam.totalMarks) {
        throw new BadRequestException({
          code: ERROR_CODES.VALIDATION_ERROR,
          message: 'Selected questions exceed the configured total marks',
        });
      }

      // Freeze the complete question content (including correctness and marks)
      // into this version. Delivery and grading must never read live rows.
      const sectionNameByQuestionId = new Map<string, string>();
      for (const section of sections) {
        for (const qId of section.questionIds) {
          if (!sectionNameByQuestionId.has(qId)) sectionNameByQuestionId.set(qId, section.name);
        }
      }
      const byId = new Map(questions.map((question) => [question.id, question]));
      const frozenQuestions: SnapshotQuestion[] = uniqueIds.map((id) => {
        const question = byId.get(id)!;
        const options = question.options.map((option) => ({
          id: option.id,
          label: option.label,
          content: option.content,
          position: option.position,
          isCorrect: option.isCorrect,
        }));
        const expectedAnswer = question.type === 'FILL_BLANK'
          ? normaliseAnswer(options.find((option) => option.isCorrect)?.content ?? '')
          : null;
        if (question.type === 'FILL_BLANK' && !expectedAnswer) {
          throw new BadRequestException({
            code: ERROR_CODES.VALIDATION_ERROR,
            message: 'A fill-in-the-blank question has no correct answer configured',
          });
        }
        const tags = Array.isArray(question.tags) ? question.tags.filter((t): t is string => typeof t === 'string') : [];
        const core = {
          id: question.id,
          type: question.type,
          prompt: question.prompt,
          marks: question.marks,
          // An exam-level negative marking policy overrides per-question values
          // in the frozen snapshot; 0 keeps each question's own setting.
          negativeMarks: exam.negativeMarking > 0 ? exam.negativeMarking : question.negativeMarks,
          options,
          expectedAnswer,
        };
        return {
          ...core,
          sectionId: question.sectionId,
          sectionName: sectionNameByQuestionId.get(question.id) ?? null,
          subject: tags[0] ?? sectionNameByQuestionId.get(question.id) ?? null,
          explanation: question.explanation ?? null,
          difficulty: String(question.difficulty),
          questionHash: snapshotHash(core),
        };
      });
      const contentHash = snapshotHash(frozenQuestions);

      const policy = await tx.examinationSecurityPolicy.findUnique({ where: { examinationId: examId } });
      const snapshot = {
        version: exam.version,
        title: exam.title,
        type: exam.type,
        durationMinutes: exam.durationMinutes,
        instructions: exam.instructions,
        startsAt: exam.startsAt?.toISOString() ?? null,
        endsAt: exam.endsAt?.toISOString() ?? null,
        totalMarks: exam.totalMarks,
        passingMarks: exam.passingMarks,
        negativeMarking: exam.negativeMarking,
        maxAttempts: exam.maxAttempts,
        randomiseQuestions: exam.randomiseQuestions,
        randomiseOptions: exam.randomiseOptions,
        sections,
        questions: frozenQuestions,
        contentHash,
        securityProfile: policy?.profile ?? 'STANDARD_BROWSER',
      } satisfies ExaminationSnapshot;
      const hash = snapshotHash(snapshot);
      const existing = await tx.examinationVersion.findUnique({
        where: { examinationId_version: { examinationId: examId, version: exam.version } },
      });
      if (existing) {
        throw new ConflictException({ code: ERROR_CODES.CONFLICT, message: 'This examination version already exists' });
      }
      const publishedAt = new Date();
      await tx.examinationVersion.create({
        data: {
          tenantId,
          examinationId: examId,
          version: exam.version,
          snapshot: snapshot as unknown as Prisma.InputJsonValue,
          immutableHash: hash,
          contentHash,
          publishedAt,
        },
      });
      await tx.examination.update({
        where: { id: examId },
        data: { status: exam.type === 'IMMEDIATE' ? 'LIVE' : 'SCHEDULED', publishedAt },
      });
      await this.resultLinks?.ensureActiveLinkForExamTx(
        tx,
        tenantId,
        examId,
        principal?.userId,
        publishedAt,
      );
      await this.accessLinks?.ensureActiveLinkForExamTx(
        tx,
        tenantId,
        examId,
        principal?.userId,
        publishedAt,
      );
    });
    await this.audit.record({
      actorUserId: principal?.userId,
      tenantId,
      action: 'examination.publish',
      resourceType: 'examination',
      resourceId: examId,
      request,
    });
    return this.detail(tenantId, examId);
  }

  async updateStudentLoginConfig(
    tenantId: string,
    examId: string,
    dto: UpdateExaminationStudentLoginConfigDto,
    principal: Principal,
    request: RequestWithContext,
  ): Promise<ExamView> {
    const config = normalizeExaminationStudentLoginConfig(dto);
    await this.prisma.withTenant(tenantId, async (tx) => {
      const exam = await tx.examination.findUnique({ where: { id: examId } });
      if (!exam) throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Examination not found' });
      const startedAttempts = await tx.examinationAttempt.count({
        where: { tenantId, examinationId: examId, startedAt: { not: null } },
      });
      if (startedAttempts > 0) {
        throw new ConflictException({
          code: ERROR_CODES.CONFLICT,
          message: 'Student login configuration cannot be changed after an examination attempt has started.',
        });
      }
      await tx.examination.update({
        where: { id: examId },
        data: { studentLoginConfig: config as unknown as Prisma.InputJsonValue },
      });
      if (exam.publishedAt) await this.synchronizeExamCredentialsTx(tx, tenantId, examId, config);
      await tx.examinationAccessLink.updateMany({
        where: { tenantId, examinationId: examId, status: 'ACTIVE', closedAt: null },
        data: { identifierType: config.identifierType, identifierLabel: config.identifierLabel },
      });
    });
    await this.audit.record({
      actorUserId: principal.userId,
      tenantId,
      action: 'examination.student_login_config_updated',
      resourceType: 'examination',
      resourceId: examId,
      newValues: { identifierType: config.identifierType, passwordMode: config.passwordMode },
      request,
    });
    return this.detail(tenantId, examId);
  }

  async changeExamCandidatePassword(
    tenantId: string,
    examId: string,
    principal: Principal,
    password: string,
  ): Promise<{ success: true }> {
    if (!isStrongPassword(password)) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Password does not satisfy security requirements.',
      });
    }
    await this.prisma.withTenant(tenantId, async (tx) => {
      const candidate = await tx.candidate.findFirst({
        where: { tenantId, userId: principal.userId },
      });
      if (!candidate) throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Candidate not found' });
      const assignment = await tx.candidateExamination.findUnique({
        where: { candidateId_examinationId: { candidateId: candidate.id, examinationId: examId } },
      });
      if (!assignment?.eligible) {
        throw new ConflictException({ code: ERROR_CODES.FORBIDDEN, message: 'You are not eligible for this examination.' });
      }
      const exam = await tx.examination.findUnique({ where: { id: examId } });
      if (!exam?.studentLoginConfig) {
        throw new ConflictException({ code: ERROR_CODES.CONFLICT, message: 'Examination password configuration is unavailable.' });
      }
      const config = normalizeExaminationStudentLoginConfig(exam.studentLoginConfig);
      if (config.passwordMode === 'CUSTOM_RULE' && !passwordMatchesRule(password, config.passwordRule)) {
        throw new BadRequestException({
          code: ERROR_CODES.VALIDATION_ERROR,
          message: 'Password does not meet the examination’s configured password rule.',
        });
      }
      const credential = await tx.examinationCandidateCredential.findUnique({
        where: { candidateId_examinationId: { candidateId: candidate.id, examinationId: examId } },
      });
      const user = await tx.user.findUnique({
        where: { id: principal.userId },
        select: { mustChangePassword: true },
      });
      if (!user) {
        throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Candidate portal account not found' });
      }
      if (!credential || (!credential.requirePasswordChange && !user.mustChangePassword)) {
        throw new ConflictException({ code: ERROR_CODES.CONFLICT, message: 'No first-login password change is pending.' });
      }
      const derivedMode = config.passwordMode === 'PREFIX_IDENTIFIER' || config.passwordMode === 'CUSTOM_PATTERN';
      const passwordHash = await this.crypto.hashSecret(password);
      await tx.examinationCandidateCredential.update({
        where: { candidateId_examinationId: { candidateId: candidate.id, examinationId: examId } },
        data: {
          passwordHash: derivedMode ? passwordHash : null,
          requirePasswordChange: false,
          passwordOverride: derivedMode,
        },
      });
      await tx.user.update({
        where: { id: principal.userId },
        data: {
          ...(!derivedMode || user.mustChangePassword ? { passwordHash, passwordChangedAt: new Date() } : {}),
          mustChangePassword: false,
          failedLoginCount: 0,
          lockedUntil: null,
        },
      });
    });
    return { success: true };
  }

  async updateStatus(
    tenantId: string,
    examId: string,
    dto: UpdateExamStatusDto,
    principal: Principal | null,
    request: RequestWithContext,
  ): Promise<ExamView> {
    const previous = await this.prisma.withTenant(tenantId, async (tx) => {
      const exam = await tx.examination.findUnique({ where: { id: examId } });
      if (!exam) throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Examination not found' });
      if (!STATUS_TRANSITIONS[exam.status as ExamStatus].includes(dto.status)) {
        throw new ConflictException({
          code: ERROR_CODES.CONFLICT,
          message: `Cannot change status from ${exam.status} to ${dto.status}`,
        });
      }
      if ((dto.status === 'LIVE' || dto.status === 'SCHEDULED') && !exam.publishedAt) {
        throw new BadRequestException({ code: ERROR_CODES.VALIDATION_ERROR, message: 'Publish the examination first' });
      }
      await tx.examination.update({ where: { id: examId }, data: { status: dto.status } });
      return exam.status;
    });
    await this.audit.record({
      actorUserId: principal?.userId,
      tenantId,
      action: 'examination.status_changed',
      resourceType: 'examination',
      resourceId: examId,
      previousValues: { status: previous },
      newValues: { status: dto.status },
      request,
    });
    return this.detail(tenantId, examId);
  }

  async setEligibility(
    tenantId: string,
    examId: string,
    dto: EligibilityDto,
    principal: Principal | null,
    request: RequestWithContext,
  ): Promise<EligibilityView[]> {
    await this.prisma.withTenant(tenantId, async (tx) => {
      const exam = await tx.examination.findUnique({ where: { id: examId } });
      if (!exam) throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Examination not found' });
      if (!exam.publishedAt) {
        throw new BadRequestException({ code: ERROR_CODES.VALIDATION_ERROR, message: 'Publish the examination first' });
      }
      const loginConfig = exam.studentLoginConfig
        ? normalizeExaminationStudentLoginConfig(exam.studentLoginConfig)
        : null;
      const ids = [...new Set(dto.candidateIds)];
      const candidates = await tx.candidate.findMany({ where: { id: { in: ids } }, select: { id: true } });
      if (candidates.length !== ids.length) {
        throw new BadRequestException({ code: ERROR_CODES.VALIDATION_ERROR, message: 'One or more candidates do not belong to this organisation' });
      }
      const windowStartAt = exam.startsAt ?? new Date();
      const windowEndAt = exam.endsAt ?? null;
      if (dto.replace) {
        await tx.candidateExamination.updateMany({
          where: {
            examinationId: examId,
            ...(ids.length ? { candidateId: { notIn: ids } } : {}),
          },
          data: { eligible: false },
        });
      }
      for (const candidateId of ids) {
        await tx.candidateExamination.upsert({
          where: { candidateId_examinationId: { candidateId, examinationId: examId } },
          create: { tenantId, candidateId, examinationId: examId, eligible: true, eligibleAt: new Date(), windowStartAt, windowEndAt },
          update: { eligible: true, eligibleAt: new Date(), windowStartAt, windowEndAt },
        });
      }
      if (loginConfig) await this.synchronizeExamCredentialsTx(tx, tenantId, examId, loginConfig, ids);
    });
    await this.audit.record({
      actorUserId: principal?.userId,
      tenantId,
      action: 'examination.eligibility_set',
      resourceType: 'examination',
      resourceId: examId,
      newValues: { candidateIds: dto.candidateIds },
      request,
    });
    return this.listEligibility(tenantId, examId);
  }

  async listEligibility(tenantId: string, examId: string): Promise<EligibilityView[]> {
    return this.prisma.withTenant(tenantId, async (tx) => {
      const rows = await tx.candidateExamination.findMany({
        where: { examinationId: examId },
        include: { candidate: true },
        orderBy: { createdAt: 'desc' },
      });
      return rows.map((row) => ({
        id: row.id,
        candidateId: row.candidateId,
        candidateCode: row.candidate.candidateCode,
        candidateName: `${row.candidate.firstName} ${row.candidate.lastName}`,
        eligible: row.eligible,
        windowStartAt: row.windowStartAt?.toISOString() ?? null,
        windowEndAt: row.windowEndAt?.toISOString() ?? null,
      }));
    });
  }

  async listAttempts(tenantId: string, examId?: string): Promise<AttemptSummaryView[]> {
    return this.prisma.withTenant(tenantId, async (tx) => {
      const rows = await tx.examinationAttempt.findMany({
        where: examId ? { examinationId: examId } : undefined,
        include: { candidate: true, examination: true },
        orderBy: { createdAt: 'desc' },
        take: 200,
      });
      return rows.map((row) => ({
        id: row.id,
        candidateId: row.candidateId,
        candidateName: `${row.candidate.firstName} ${row.candidate.lastName}`,
        examinationId: row.examinationId,
        examinationTitle: row.examination.title,
        attemptNumber: row.attemptNumber,
        status: row.status,
        startedAt: row.startedAt?.toISOString() ?? null,
        serverEndAt: row.serverEndAt?.toISOString() ?? null,
        submittedAt: row.submittedAt?.toISOString() ?? null,
        score: row.score,
        riskScore: row.riskScore,
      }));
    });
  }

  async createCandidateCredentials(
    tenantId: string,
    candidateId: string,
    dto: CreateCandidateCredentialsDto,
    principal: Principal | null,
    request: RequestWithContext,
  ): Promise<CandidateCredentialsResult> {
    const email = dto.email.toLowerCase().trim();
    const username = dto.username?.trim().toLowerCase() || null;

    const org = await this.prisma.withTenant(tenantId, (tx) =>
      tx.organisation.findUnique({ where: { id: tenantId }, select: { name: true, slug: true, studentLoginConfig: true } }),
    );
    const loginCfg = normalizeStudentLoginConfig(org?.studentLoginConfig);
    const plainPassword = dto.password?.trim() ?? '';
    if (!plainPassword || !isStrongPassword(plainPassword)) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Enter a unique, strong password for this candidate. Temporary password generation is disabled.',
      });
    }
    const mustChangePassword = dto.mustChangePassword ?? loginCfg.requirePasswordChangeOnFirstLogin;
    const passwordHash = await this.crypto.hashSecret(plainPassword);
    let notificationRow: { id: string; tenantId: string | null; channel: string; templateKey: string | null; recipient: string; subject: string | null; body: string; status: string } | null = null;

    await this.prisma.withTenant(tenantId, async (tx) => {
      const candidate = await tx.candidate.findUnique({ where: { id: candidateId } });
      if (!candidate) throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Candidate not found' });
      if (candidate.userId) {
        throw new ConflictException({ code: ERROR_CODES.CONFLICT, message: 'Candidate already has portal access' });
      }
      const existing = await this.prisma.withElevated((elevatedTx) =>
        elevatedTx.user.findFirst({
          where: {
            OR: [{ email }, ...(username ? [{ username }] : [])],
          },
        }),
      );
      if (existing) throw new ConflictException({ code: ERROR_CODES.CONFLICT, message: 'Email or username is already in use' });
      const candidateRole = await tx.role.findFirst({ where: { tenantId, name: 'CANDIDATE' } });
      if (!candidateRole) throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Candidate role is missing' });
      const user = await tx.user.create({
        data: {
          tenantId,
          email,
          username: username ?? candidate.username ?? null,
          passwordHash,
          status: 'ACTIVE',
          emailVerifiedAt: new Date(),
          mustChangePassword,
        },
      });
      await tx.userProfile.create({
        data: { tenantId, userId: user.id, firstName: candidate.firstName, lastName: candidate.lastName },
      });
      await tx.organisationMembership.create({
        data: { tenantId, userId: user.id, isPrimary: true, status: 'ACTIVE', joinedAt: new Date() },
      });
      await tx.userRole.create({ data: { tenantId, userId: user.id, roleId: candidateRole.id } });
      await tx.candidate.update({
        where: { id: candidateId },
        data: { userId: user.id, ...(username ? { username } : {}) },
      });

      if (dto.sendEmail !== false) {
        notificationRow = await tx.notification.create({
          data: {
            tenantId,
            userId: user.id,
            candidateId,
            channel: 'EMAIL',
            templateKey: 'candidate.credentials.email',
            recipient: email,
            subject: `${org?.name ?? 'ExamNexus'} — Candidate Portal Credentials`,
            body: `Hello ${candidate.firstName} ${candidate.lastName},\n\nYour candidate portal access for ${org?.name ?? 'ExamNexus'}${org?.slug ? ` (${org.slug})` : ''} has been enabled.\nEmail: ${email}\nAllowed identifiers: ${loginCfg.allowedIdentifiers.join(', ')}\nPlease use the password provided to you by your organisation administrator.`,
          },
        });
      }
    });

    let emailNotificationStatus = dto.sendEmail === false ? 'SKIPPED' : 'QUEUED';
    if (notificationRow && this.notifications) {
      const sent = await this.notifications.dispatch(notificationRow, request);
      emailNotificationStatus = sent ? 'SENT' : 'FAILED';
    }

    await this.audit.record({
      actorUserId: principal?.userId,
      tenantId,
      action: 'candidate.portal_access_created',
      resourceType: 'candidate',
      resourceId: candidateId,
      newValues: { email, mustChangePassword, emailNotificationStatus },
      request,
    });
    return {
      candidateId,
      email,
      username: username ?? null,
      enabled: true,
      mustChangePassword,
      emailNotificationStatus,
    };
  }

  async resetCandidateCredentials(
    tenantId: string,
    candidateId: string,
    dto: CreateCandidateCredentialsDto,
    principal: Principal | null,
    request: RequestWithContext,
  ): Promise<CandidateCredentialsResult> {
    const org = await this.prisma.withTenant(tenantId, (tx) =>
      tx.organisation.findUnique({ where: { id: tenantId }, select: { name: true, slug: true, studentLoginConfig: true } }),
    );
    const loginCfg = normalizeStudentLoginConfig(org?.studentLoginConfig);
    const plainPassword = dto.password?.trim() ?? '';
    if (!plainPassword || !isStrongPassword(plainPassword)) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Enter a unique, strong password for this candidate. Temporary password generation is disabled.',
      });
    }
    const mustChangePassword = dto.mustChangePassword ?? true;
    const passwordHash = await this.crypto.hashSecret(plainPassword);
    let targetEmail = dto.email.toLowerCase().trim();
    let notificationRow: { id: string; tenantId: string | null; channel: string; templateKey: string | null; recipient: string; subject: string | null; body: string; status: string } | null = null;

    await this.prisma.withTenant(tenantId, async (tx) => {
      const candidate = await tx.candidate.findUnique({ where: { id: candidateId } });
      if (!candidate) throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Candidate not found' });
      if (!candidate.userId) {
        throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Candidate does not have portal access yet' });
      }
      targetEmail = dto.email?.trim() ? dto.email.toLowerCase().trim() : candidate.email;
      await this.prisma.withElevated((elevatedTx) =>
        elevatedTx.user.update({
          where: { id: candidate.userId! },
          data: { passwordHash, passwordChangedAt: new Date(), mustChangePassword, failedLoginCount: 0, lockedUntil: null },
        }),
      );
      await tx.examinationCandidateCredential.updateMany({
        where: { tenantId, candidateId },
        data: { requirePasswordChange: mustChangePassword, passwordOverride: false },
      });
      if (dto.sendEmail !== false) {
        notificationRow = await tx.notification.create({
          data: {
            tenantId,
            userId: candidate.userId,
            candidateId,
            channel: 'EMAIL',
            templateKey: 'candidate.credentials.reset.email',
            recipient: targetEmail,
            subject: `${org?.name ?? 'ExamNexus'} — Temporary Password Reset`,
            body: `Hello ${candidate.firstName} ${candidate.lastName},\n\nYour ${org?.name ?? 'ExamNexus'} candidate portal password has been updated.\nEmail: ${targetEmail}\nPlease use the new password provided by your organisation administrator.`,
          },
        });
      }
    });

    let emailNotificationStatus = dto.sendEmail === false ? 'SKIPPED' : 'QUEUED';
    if (notificationRow && this.notifications) {
      const sent = await this.notifications.dispatch(notificationRow, request);
      emailNotificationStatus = sent ? 'SENT' : 'FAILED';
    }

    await this.audit.record({
      actorUserId: principal?.userId,
      tenantId,
      action: 'candidate.portal_credentials_reset',
      resourceType: 'candidate',
      resourceId: candidateId,
      newValues: { email: targetEmail, mustChangePassword, emailNotificationStatus },
      request,
    });

    return {
      candidateId,
      email: targetEmail,
      enabled: true,
      mustChangePassword,
      emailNotificationStatus,
    };
  }

  private async synchronizeExamCredentialsTx(
    tx: Prisma.TransactionClient,
    tenantId: string,
    examId: string,
    config: ExaminationStudentLoginConfig,
    candidateIds?: string[],
  ): Promise<void> {
    const assignments = await tx.candidateExamination.findMany({
      where: {
        tenantId,
        examinationId: examId,
        eligible: true,
        ...(candidateIds ? { candidateId: { in: candidateIds } } : {}),
      },
      include: { candidate: true },
    });
    const configHash = examinationLoginConfigHash(config);
    for (const assignment of assignments) {
      const candidate = assignment.candidate;
      let user = candidate.userId ? await tx.user.findUnique({ where: { id: candidate.userId } }) : null;
      const derivedMode = config.passwordMode === 'PREFIX_IDENTIFIER' || config.passwordMode === 'CUSTOM_PATTERN';

      if (!user && derivedMode) {
        const conflictingUser = await tx.user.findUnique({ where: { email: candidate.email } });
        if (conflictingUser) {
          throw new ConflictException({
            code: ERROR_CODES.CONFLICT,
            message: `Candidate ${candidate.candidateCode} has an email already attached to another portal account.`,
          });
        }
        const candidateRole = await tx.role.findFirst({ where: { tenantId, name: 'CANDIDATE' } });
        if (!candidateRole) throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Candidate role is missing' });
        user = await tx.user.create({
          data: {
            tenantId,
            email: candidate.email,
            passwordHash: null,
            status: 'ACTIVE',
            emailVerifiedAt: new Date(),
          },
        });
        await tx.userProfile.create({
          data: { tenantId, userId: user.id, firstName: candidate.firstName, lastName: candidate.lastName },
        });
        await tx.organisationMembership.create({
          data: { tenantId, userId: user.id, isPrimary: true, status: 'ACTIVE', joinedAt: new Date() },
        });
        await tx.userRole.create({ data: { tenantId, userId: user.id, roleId: candidateRole.id } });
        await tx.candidate.update({ where: { id: candidate.id }, data: { userId: user.id } });
      }

      if (!user || user.status !== 'ACTIVE') {
        throw new BadRequestException({
          code: ERROR_CODES.VALIDATION_ERROR,
          message: `Candidate ${candidate.candidateCode} needs an active portal account before this examination can be published.`,
        });
      }
      if (!derivedMode && !user.passwordHash) {
        throw new BadRequestException({
          code: ERROR_CODES.VALIDATION_ERROR,
          message: `Candidate ${candidate.candidateCode} needs an individually configured portal password before this examination can be published.`,
        });
      }
      const passwordHash = derivedMode
        ? await this.crypto.hashSecret(deriveExaminationPassword(candidate, config))
        : null;
      await tx.examinationCandidateCredential.upsert({
        where: { candidateId_examinationId: { candidateId: candidate.id, examinationId: examId } },
        create: {
          tenantId,
          candidateId: candidate.id,
          examinationId: examId,
          passwordHash,
          configHash,
          requirePasswordChange: config.requirePasswordChangeOnFirstLogin,
          passwordOverride: false,
        },
        update: {
          passwordHash,
          configHash,
          requirePasswordChange: config.requirePasswordChangeOnFirstLogin,
          passwordOverride: false,
        },
      });
    }
  }

  // -------------------------------------------------------------------------
  // Shared helpers used by the candidate attempt service
  // -------------------------------------------------------------------------

  /** Load a specific published version, or the latest one when starting a new attempt. */
  async loadVersion(
    tx: Prisma.TransactionClient,
    tenantId: string,
    examinationId: string,
    versionId?: string | null,
  ): Promise<ExaminationVersion> {
    const version = versionId
      ? await tx.examinationVersion.findUnique({ where: { id: versionId } })
      : await tx.examinationVersion.findFirst({
          where: { tenantId, examinationId },
          orderBy: { version: 'desc' },
        });
    if (!version || version.examinationId !== examinationId || version.tenantId !== tenantId) {
      throw new ConflictException({
        code: ERROR_CODES.CONFLICT,
        message: versionId
          ? 'Attempt is bound to an invalid examination version'
          : 'Examination is not published',
      });
    }
    return version;
  }

  /**
   * Read the immutable version snapshot only. `versionId` is the attempt's bound
   * version; when absent only a new attempt may resolve the latest version.
   */
  async loadSnapshot(
    tx: Prisma.TransactionClient,
    tenantId: string,
    examinationId: string,
    versionId?: string | null,
  ): Promise<ExaminationSnapshot> {
    const version = await this.loadVersion(tx, tenantId, examinationId, versionId);
    if (!version.publishedAt) {
      throw new ConflictException({ code: ERROR_CODES.CONFLICT, message: 'Examination is not published' });
    }
    const snapshot = version.snapshot as unknown as ExaminationSnapshot;
    if (
      !snapshot ||
      !Array.isArray(snapshot.sections) ||
      !Array.isArray(snapshot.questions) ||
      !snapshot.questions.length
    ) {
      throw new ConflictException({
        code: ERROR_CODES.CONFLICT,
        message: 'Published version has no frozen question snapshot; republish the examination',
      });
    }
    if (snapshot.version !== version.version) {
      throw new ConflictException({ code: ERROR_CODES.CONFLICT, message: 'Published snapshot version mismatch' });
    }
    // Backfilled legacy versions carry a non-sha256 `legacy:` marker and are not
    // verifiable with the current hashing algorithm.
    if (version.contentHash && /^[a-f0-9]{64}$/.test(version.contentHash)) {
      if (version.contentHash !== snapshotHash(snapshot.questions)) {
        throw new ConflictException({ code: ERROR_CODES.CONFLICT, message: 'Published snapshot content hash mismatch' });
      }
    }
    const frozenIds = new Set(snapshot.questions.map((question) => question.id));
    if (snapshot.sections.some((section) => section.questionIds.some((id) => !frozenIds.has(id)))) {
      throw new ConflictException({
        code: ERROR_CODES.CONFLICT,
        message: 'Published snapshot is missing frozen questions; republish the examination',
      });
    }
    return snapshot;
  }

  /** Published question content is immutable even when the underlying bank row still exists. */
  private async isPublishedQuestion(
    tx: Prisma.TransactionClient,
    tenantId: string,
    questionId: string,
  ): Promise<boolean> {
    const versions = await tx.examinationVersion.findMany({
      where: { tenantId, publishedAt: { not: null } },
      select: { snapshot: true },
    });
    return versions.some(({ snapshot }) => {
      const data = snapshot as {
        questions?: Array<{ id: string }>;
        sections?: Array<{ questionIds: string[] }>;
      };
      return (
        data?.questions?.some((question) => question.id === questionId) === true ||
        data?.sections?.some((section) => section.questionIds?.includes(questionId)) === true
      );
    });
  }

  private async replaceSections(
    tx: Prisma.TransactionClient,
    tenantId: string,
    examId: string,
    sections: Array<{ name: string; description?: string; marks: number; questionIds: string[] }>,
    type: Extract<CreateExaminationDto['type'], string>,
  ): Promise<void> {
    await tx.examinationSection.deleteMany({ where: { examinationId: examId } });
    const sets = await tx.questionSet.findMany({ where: { tenantId, name: { startsWith: `exam:${examId}:section:` } } });
    if (sets.length) await tx.questionSet.deleteMany({ where: { id: { in: sets.map((set) => set.id) } } });

    for (const [index, section] of sections.entries()) {
      const saved = await tx.examinationSection.create({
        data: {
          tenantId,
          examinationId: examId,
          name: section.name,
          description: section.description,
          position: index,
          marks: section.marks,
          questionCount: section.questionIds.length,
        },
      });
      const uniqueIds = [...new Set(section.questionIds)];
      if (uniqueIds.length) {
        const found = await tx.question.count({ where: { id: { in: uniqueIds }, isActive: true } });
        if (found !== uniqueIds.length) {
          throw new BadRequestException({
            code: ERROR_CODES.VALIDATION_ERROR,
            message: 'One or more selected questions are missing or inactive',
          });
        }
        const set = await tx.questionSet.create({
          data: { tenantId, name: `exam:${examId}:section:${saved.id}`, description: section.name },
        });
        await tx.questionSetItem.createMany({
          data: uniqueIds.map((questionId, position) => ({ tenantId, setId: set.id, questionId, position })),
        });
      }
    }
    if (!sections.length && type !== 'PRACTICE') {
      // An empty exam is allowed as a draft, but publish() will reject it.
      return;
    }
  }

  private async readSections(
    tx: Prisma.TransactionClient,
    tenantId: string,
    examId: string,
  ): Promise<ExamSectionView[]> {
    const sections = await tx.examinationSection.findMany({ where: { examinationId: examId }, orderBy: { position: 'asc' } });
    const sets = await tx.questionSet.findMany({ where: { tenantId, name: { startsWith: `exam:${examId}:section:` } } });

    const result: ExamSectionView[] = [];
    for (const section of sections) {
      const set = sets.find((item) => item.name === `exam:${examId}:section:${section.id}`);
      const items = set
        ? await tx.questionSetItem.findMany({ where: { setId: set.id }, orderBy: { position: 'asc' } })
        : [];
      result.push({
        id: section.id,
        name: section.name,
        description: section.description,
        position: section.position,
        marks: section.marks,
        questionIds: items.map((item) => item.questionId),
      });
    }
    return result;
  }

  private async toSecurityPolicyView(
    tx: Prisma.TransactionClient,
    examinationId: string,
  ): Promise<ExamView['securityPolicy']> {
    const delegate = (tx as unknown as {
      examinationSecurityPolicy?: { findUnique?: (args: unknown) => Promise<Record<string, unknown> | null> };
    }).examinationSecurityPolicy;
    if (!delegate?.findUnique) return null;
    const policy = await delegate.findUnique({ where: { examinationId } });
    if (!policy) return null;
    return {
      profile: String(policy.profile ?? 'STANDARD_BROWSER'),
      requireFullscreen: Boolean(policy.requireFullscreen),
      tabSwitchEvents: Boolean(policy.tabSwitchEvents),
      screenCapturePolicy: String(policy.screenCapturePolicy ?? 'ALLOW'),
      cameraPolicy: String(policy.cameraPolicy ?? 'OPTIONAL'),
      permittedUrls: Array.isArray(policy.permittedUrls) ? policy.permittedUrls.map(String) : [],
      reconnectionLimit: Number(policy.reconnectionLimit ?? 3),
    };
  }

  private async toExamView(tx: Prisma.TransactionClient, exam: Examination): Promise<ExamView> {
    const sections = await this.readSections(tx, exam.tenantId, exam.id);
    const linkDelegate = (tx as unknown as {
      resultLink?: {
        findFirst?: (args: unknown) => Promise<Parameters<ResultLinksService['toView']>[0] | null>;
      };
    }).resultLink;
    let activeResultLink: ExamView['activeResultLink'] = null;
    if (linkDelegate?.findFirst && this.resultLinks) {
      const link = await linkDelegate.findFirst({
        where: {
          tenantId: exam.tenantId,
          examinationId: exam.id,
          status: 'ACTIVE',
          closedAt: null,
          expiresAt: { gt: new Date() },
        },
        include: { examination: { select: { title: true } } },
        orderBy: { createdAt: 'desc' },
      });
      if (link) {
        activeResultLink = this.resultLinks.toView(link);
      }
    }

    const accessLinkDelegate = (tx as unknown as {
      examinationAccessLink?: {
        findFirst?: (
          args: unknown,
        ) => Promise<Parameters<ExaminationAccessLinksService['toView']>[0] | null>;
      };
    }).examinationAccessLink;
    let activeExaminationLink: ExamView['activeExaminationLink'] = null;
    if (accessLinkDelegate?.findFirst && this.accessLinks) {
      const accessLink = await accessLinkDelegate.findFirst({
        where: {
          tenantId: exam.tenantId,
          examinationId: exam.id,
          status: 'ACTIVE',
          closedAt: null,
          expiresAt: { gt: new Date() },
        },
        include: { examination: { select: { title: true } } },
        orderBy: { createdAt: 'desc' },
      });
      if (accessLink) {
        activeExaminationLink = this.accessLinks.toView(accessLink);
      }
    }
    return {
      id: exam.id,
      title: exam.title,
      description: exam.description,
      category: exam.category,
      type: exam.type,
      status: exam.status,
      instructions: exam.instructions,
      durationMinutes: exam.durationMinutes,
      startsAt: exam.startsAt?.toISOString() ?? null,
      endsAt: exam.endsAt?.toISOString() ?? null,
      timezone: exam.timezone,
      maxAttempts: exam.maxAttempts,
      passingMarks: exam.passingMarks,
      totalMarks: exam.totalMarks,
      negativeMarking: exam.negativeMarking,
      randomiseQuestions: exam.randomiseQuestions,
      randomiseOptions: exam.randomiseOptions,
      version: exam.version,
      publishedAt: exam.publishedAt?.toISOString() ?? null,
      studentLoginConfig: exam.studentLoginConfig
        ? normalizeExaminationStudentLoginConfig(exam.studentLoginConfig)
        : null,
      questionCount: sections.reduce((sum, section) => sum + section.questionIds.length, 0),
      sections,
      securityPolicy: await this.toSecurityPolicyView(tx, exam.id),
      activeResultLink,
      activeExaminationLink,
      createdAt: exam.createdAt.toISOString(),
    };
  }

  private toQuestionView(question: {
    id: string;
    type: QuestionView['type'];
    prompt: string;
    marks: number;
    negativeMarks: number;
    difficulty: string;
    sectionId: string | null;
    options: Array<{ id: string; label: string; content: string; position: number }>;
  }): QuestionView {
    return {
      id: question.id,
      type: question.type,
      prompt: question.prompt,
      marks: question.marks,
      negativeMarks: question.negativeMarks,
      difficulty: question.difficulty,
      sectionId: question.sectionId,
      options: question.options.map((option) => ({
        id: option.id,
        label: option.label,
        content: option.content,
        position: option.position,
      })),
    };
  }

  private toQuestionBankItemView(question: {
    id: string;
    bankId?: string | null;
    type: QuestionView['type'];
    prompt: string;
    explanation?: string | null;
    tags?: Prisma.JsonValue | null;
    marks: number;
    negativeMarks: number;
    difficulty: string;
    sectionId: string | null;
    options: Array<{ id: string; label: string; content: string; isCorrect: boolean; position: number }>;
  }): QuestionBankItemView {
    const tags = Array.isArray(question.tags) ? question.tags.filter((t): t is string => typeof t === 'string') : [];
    return {
      id: question.id,
      bankId: question.bankId ?? null,
      type: question.type,
      prompt: question.prompt,
      explanation: question.explanation ?? null,
      tags,
      marks: question.marks,
      negativeMarks: question.negativeMarks,
      difficulty: question.difficulty,
      sectionId: question.sectionId,
      options: question.options.map((option) => ({
        id: option.id,
        label: option.label,
        content: option.content,
        isCorrect: option.isCorrect,
        position: option.position,
      })),
    };
  }

  private assertOptions(type: string, options: Array<{ label: string; isCorrect?: boolean }>): void {
    if (['SINGLE_CHOICE', 'MULTIPLE_CHOICE', 'TRUE_FALSE', 'FILL_BLANK'].includes(type)) {
      if (!options.some((option) => option.isCorrect)) {
        throw new BadRequestException({
          code: ERROR_CODES.VALIDATION_ERROR,
          message: 'Objective questions require at least one correct option',
        });
      }
    }
  }
}
