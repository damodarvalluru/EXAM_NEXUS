import ExcelJS from 'exceljs';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { ExamAttendanceStatus as PrismaAttendanceStatus } from '@prisma/client';
import {
  ERROR_CODES,
  EXAM_ATTENDANCE_STATUSES,
  type CandidateAttendanceView,
  type EnrollFromAttendanceResult,
  type ExamAttendanceSheetView,
  type ExamAttendanceStatus,
  type ExamAttendanceUploadResult,
  type Principal,
} from '@examnexus/shared';
import { PrismaService } from '../../database/prisma.service';
import { AuditService } from '../../common/services/audit.service';
import type { RequestWithContext } from '../../common/middleware/request-context.middleware';
import { parseCandidateSpreadsheet } from '../organisations/candidate-import';

const PUBLISHED_EXAM_STATUSES = new Set(['SCHEDULED', 'LIVE', 'PAUSED', 'COMPLETED']);

function normaliseKey(value: string): string {
  return value.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
}

function parseAttendanceStatus(raw: string): ExamAttendanceStatus | null {
  const norm = normaliseKey(raw);
  if (!norm || norm === 'pending') return 'PENDING';
  if (norm === 'examfinished' || norm === 'finished' || norm === 'completed') return 'EXAM_FINISHED';
  if (norm === 'notdone' || norm === 'notcompleted' || norm === 'incomplete') return 'NOT_DONE';
  if (norm === 'absent') return 'ABSENT';
  return null;
}

function pickColumn(headers: string[], aliases: string[]): string | null {
  const normalised = headers.map((h) => ({ raw: h, norm: normaliseKey(h) }));
  return normalised.find((item) => aliases.includes(item.norm))?.raw ?? null;
}

@Injectable()
export class AttendanceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  private assertPublishedExam(status: string): void {
    if (!PUBLISHED_EXAM_STATUSES.has(status)) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Attendance sheets can only be managed for a published examination.',
      });
    }
  }

  async buildAttendanceTemplate(tenantId: string, examId: string): Promise<{ buffer: Buffer; fileName: string }> {
    const exam = await this.prisma.withTenant(tenantId, async (tx) => {
      const found = await tx.examination.findFirst({ where: { id: examId, tenantId } });
      if (!found) {
        throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Examination not found.' });
      }
      return found;
    });

    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Attendance Sheet');
    sheet.columns = [
      { header: 'Student Name', key: 'studentName', width: 28 },
      { header: 'Roll Number', key: 'rollNumber', width: 20 },
      { header: 'Email (Optional)', key: 'email', width: 30 },
      { header: 'Exam Status', key: 'status', width: 18 },
    ];
    sheet.getRow(1).font = { bold: true };
    sheet.addRow({
      studentName: 'Sample Student',
      rollNumber: 'ROLL-001',
      email: 'student@example.com',
      status: 'Pending',
    });

    // Add dropdown validation for the four exact statuses
    for (let row = 2; row <= 500; row += 1) {
      sheet.getCell(`D${row}`).dataValidation = {
        type: 'list',
        allowBlank: true,
        formulae: ['"Exam Finished,Not Done,Pending,Absent"'],
      };
    }

    const guide = workbook.addWorksheet('Instructions');
    guide.columns = [{ header: 'Rule', key: 'rule', width: 90 }];
    guide.getRow(1).font = { bold: true };
    [
      `Examination: ${exam.title}`,
      'Required columns: Student Name, Roll Number.',
      'Optional columns: Email (Optional), Exam Status.',
      'Allowed Exam Status values: Exam Finished, Not Done, Pending, Absent. Blank defaults to Pending.',
      'Duplicate Roll Numbers within the same sheet are rejected.',
      'Students only see and mark their own record after half of the exam duration has elapsed.',
    ].forEach((rule) => guide.addRow({ rule }));

    const arrayBuffer = await workbook.xlsx.writeBuffer();
    const safeTitle = exam.title.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').slice(0, 40) || 'exam';
    return {
      buffer: Buffer.from(arrayBuffer),
      fileName: `attendance-template-${safeTitle}.xlsx`,
    };
  }

  async getSheet(tenantId: string, examId: string): Promise<ExamAttendanceSheetView> {
    return this.prisma.withTenant(tenantId, async (tx) => {
      const exam = await tx.examination.findFirst({ where: { id: examId, tenantId } });
      if (!exam) {
        throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Examination not found.' });
      }
      const sheet = await tx.examAttendanceSheet.findUnique({
        where: { examinationId: examId },
        include: {
          records: {
            orderBy: [{ rollNumber: 'asc' }, { studentName: 'asc' }],
          },
        },
      });
      if (!sheet) {
        return {
          examinationId: exam.id,
          examinationTitle: exam.title,
          examinationStatus: exam.status,
          hasSheet: false,
          fileName: null,
          totalRows: 0,
          uploadedAt: null,
          counts: {
            examFinished: 0,
            notDone: 0,
            pending: 0,
            absent: 0,
            matchedCandidates: 0,
            markedByStudents: 0,
          },
          records: [],
        };
      }

      const enrolledIds = new Set(
        (
          await tx.candidateExamination.findMany({
            where: { tenantId, examinationId: examId, eligible: true },
            select: { candidateId: true },
          })
        ).map((item) => item.candidateId),
      );

      let examFinished = 0;
      let notDone = 0;
      let pending = 0;
      let absent = 0;
      let matchedCandidates = 0;
      let markedByStudents = 0;

      const records = sheet.records.map((rec) => {
        if (rec.status === 'EXAM_FINISHED') examFinished += 1;
        else if (rec.status === 'NOT_DONE') notDone += 1;
        else if (rec.status === 'PENDING') pending += 1;
        else if (rec.status === 'ABSENT') absent += 1;
        if (rec.candidateId) matchedCandidates += 1;
        if (rec.markedByCandidateAt) markedByStudents += 1;
        return {
          id: rec.id,
          studentName: rec.studentName,
          rollNumber: rec.rollNumber,
          email: rec.email,
          status: rec.status as ExamAttendanceStatus,
          candidateId: rec.candidateId,
          enrolled: Boolean(rec.candidateId && enrolledIds.has(rec.candidateId)),
          markedByCandidateAt: rec.markedByCandidateAt?.toISOString() ?? null,
          updatedAt: rec.updatedAt.toISOString(),
        };
      });

      return {
        examinationId: exam.id,
        examinationTitle: exam.title,
        examinationStatus: exam.status,
        hasSheet: true,
        fileName: sheet.fileName,
        totalRows: records.length,
        uploadedAt: sheet.updatedAt.toISOString(),
        counts: { examFinished, notDone, pending, absent, matchedCandidates, markedByStudents },
        records,
      };
    });
  }

  async uploadSheet(
    tenantId: string,
    examId: string,
    body: { fileName: string; contentBase64: string },
    principal: Principal,
    request: RequestWithContext,
  ): Promise<ExamAttendanceUploadResult> {
    const buffer = Buffer.from(body.contentBase64, 'base64');
    if (!buffer.byteLength || buffer.byteLength > 10 * 1024 * 1024) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Attendance sheet file must be between 1 byte and 10 MB.',
      });
    }

    let table;
    try {
      table = await parseCandidateSpreadsheet(body.fileName, buffer);
    } catch (error) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: error instanceof Error ? error.message : 'Unable to parse attendance spreadsheet.',
      });
    }
    if (!table.headers.length || !table.rows.length) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'The uploaded attendance sheet has no data rows.',
      });
    }

    const nameCol = pickColumn(table.headers, ['studentname', 'name', 'candidatename', 'fullname']);
    const rollCol = pickColumn(table.headers, ['rollnumber', 'rollno', 'roll', 'studentid', 'regno', 'registrationnumber', 'candidatecode']);
    const statusCol = pickColumn(table.headers, ['examstatus', 'status', 'attendance', 'attendancestatus']);
    const emailCol = pickColumn(table.headers, ['email', 'emailaddress', 'mail']);

    if (!nameCol || !rollCol) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Attendance sheet must contain "Student Name" and "Roll Number" columns.',
      });
    }

    const rejectedRows: Array<{ row: number; identifier: string; reason: string }> = [];
    const seenRolls = new Map<string, number>();
    const parsedRows: Array<{
      studentName: string;
      rollNumber: string;
      rollNumberNormalized: string;
      email: string | null;
      status: ExamAttendanceStatus;
    }> = [];

    table.rows.forEach((rawRow, index) => {
      const rowNum = index + 2;
      const studentName = (rawRow[nameCol] ?? '').trim();
      const rollNumber = (rawRow[rollCol] ?? '').trim();
      const email = emailCol ? (rawRow[emailCol] ?? '').trim().toLowerCase() || null : null;
      const rawStatus = statusCol ? (rawRow[statusCol] ?? '').trim() : '';

      if (!studentName || !rollNumber) {
        rejectedRows.push({
          row: rowNum,
          identifier: rollNumber || studentName || `row-${rowNum}`,
          reason: 'Missing Student Name or Roll Number.',
        });
        return;
      }

      const rollNorm = rollNumber.toLowerCase();
      const dupPrev = seenRolls.get(rollNorm);
      if (dupPrev !== undefined) {
        rejectedRows.push({
          row: rowNum,
          identifier: rollNumber,
          reason: `Duplicate Roll Number "${rollNumber}" in file (first seen at row ${dupPrev}).`,
        });
        return;
      }
      seenRolls.set(rollNorm, rowNum);

      const parsedStatus = parseAttendanceStatus(rawStatus);
      if (!parsedStatus) {
        rejectedRows.push({
          row: rowNum,
          identifier: rollNumber,
          reason: `Invalid Exam Status "${rawStatus}". Use: Exam Finished, Not Done, Pending, or Absent.`,
        });
        return;
      }

      parsedRows.push({
        studentName: studentName.slice(0, 200),
        rollNumber: rollNumber.slice(0, 80),
        rollNumberNormalized: rollNorm.slice(0, 80),
        email: email ? email.slice(0, 320) : null,
        status: parsedStatus,
      });
    });

    if (!parsedRows.length) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'No valid attendance rows found in the uploaded sheet.',
        details: rejectedRows,
      });
    }

    let importedCount = 0;
    let updatedCount = 0;
    let matchedCount = 0;

    await this.prisma.withTenant(tenantId, async (tx) => {
      const exam = await tx.examination.findFirst({ where: { id: examId, tenantId } });
      if (!exam) {
        throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Examination not found.' });
      }
      this.assertPublishedExam(exam.status);

      const candidates = await tx.candidate.findMany({
        where: { tenantId },
        select: {
          id: true,
          rollNumber: true,
          studentId: true,
          candidateCode: true,
          registrationNumber: true,
          email: true,
        },
      });
      const lookup = new Map<string, string>();
      for (const c of candidates) {
        [c.rollNumber, c.studentId, c.candidateCode, c.registrationNumber, c.email].forEach((val) => {
          if (val) lookup.set(val.trim().toLowerCase(), c.id);
        });
      }

      const sheet = await tx.examAttendanceSheet.upsert({
        where: { examinationId: examId },
        create: {
          tenantId,
          examinationId: examId,
          fileName: body.fileName.slice(0, 255),
          uploadedByUserId: principal.userId,
          totalRows: parsedRows.length,
        },
        update: {
          fileName: body.fileName.slice(0, 255),
          uploadedByUserId: principal.userId,
          totalRows: parsedRows.length,
        },
      });

      for (const row of parsedRows) {
        const candidateId =
          lookup.get(row.rollNumberNormalized) ??
          (row.email ? lookup.get(row.email) : undefined) ??
          null;
        if (candidateId) matchedCount += 1;

        const existing = await tx.examAttendanceRecord.findUnique({
          where: {
            examinationId_rollNumberNormalized: {
              examinationId: examId,
              rollNumberNormalized: row.rollNumberNormalized,
            },
          },
        });
        if (existing) {
          // Preserve student-marked status if the student already submitted attendance
          await tx.examAttendanceRecord.update({
            where: { id: existing.id },
            data: {
              studentName: row.studentName,
              rollNumber: row.rollNumber,
              email: row.email ?? existing.email,
              candidateId: candidateId ?? existing.candidateId,
              ...(existing.markedByCandidateAt
                ? {}
                : { status: row.status as PrismaAttendanceStatus }),
            },
          });
          updatedCount += 1;
        } else {
          await tx.examAttendanceRecord.create({
            data: {
              tenantId,
              sheetId: sheet.id,
              examinationId: examId,
              candidateId,
              studentName: row.studentName,
              rollNumber: row.rollNumber,
              rollNumberNormalized: row.rollNumberNormalized,
              email: row.email,
              status: row.status as PrismaAttendanceStatus,
            },
          });
          importedCount += 1;
        }
      }

      const finalCount = await tx.examAttendanceRecord.count({ where: { sheetId: sheet.id } });
      await tx.examAttendanceSheet.update({
        where: { id: sheet.id },
        data: { totalRows: finalCount },
      });

      await this.audit.record({
        actorUserId: principal.userId,
        tenantId,
        action: 'attendance.sheet_uploaded',
        resourceType: 'exam_attendance_sheet',
        resourceId: sheet.id,
        newValues: {
          examinationId: examId,
          fileName: body.fileName,
          importedCount,
          updatedCount,
          matchedCount,
          rejectedCount: rejectedRows.length,
        },
        request,
      });
    });

    const sheet = await this.getSheet(tenantId, examId);
    return {
      sheet,
      importedCount,
      updatedCount,
      matchedCount,
      rejectedCount: rejectedRows.length,
      rejectedRows,
    };
  }

  /**
   * Enrolls matched existing candidates directly from the uploaded attendance sheet
   * for the specified published examination without duplicating students or affecting other exams.
   */
  async enrollMatchedStudents(
    tenantId: string,
    examId: string,
    principal: Principal,
    request: RequestWithContext,
  ): Promise<EnrollFromAttendanceResult> {
    let enrolledCount = 0;
    let alreadyEnrolledCount = 0;
    let skippedCount = 0;
    const rejectedRows: Array<{ rollNumber: string; studentName: string; reason: string }> = [];

    await this.prisma.withTenant(tenantId, async (tx) => {
      const exam = await tx.examination.findFirst({ where: { id: examId, tenantId } });
      if (!exam) {
        throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Examination not found.' });
      }
      this.assertPublishedExam(exam.status);

      const records = await tx.examAttendanceRecord.findMany({
        where: { tenantId, examinationId: examId },
      });
      if (!records.length) {
        throw new BadRequestException({
          code: ERROR_CODES.VALIDATION_ERROR,
          message: 'Upload an attendance sheet for this examination before enrolling students.',
        });
      }

      const candidates = await tx.candidate.findMany({
        where: { tenantId },
        select: {
          id: true,
          rollNumber: true,
          studentId: true,
          candidateCode: true,
          registrationNumber: true,
          email: true,
        },
      });
      const lookup = new Map<string, string>();
      for (const c of candidates) {
        [c.rollNumber, c.studentId, c.candidateCode, c.registrationNumber, c.email].forEach((val) => {
          if (val) lookup.set(val.trim().toLowerCase(), c.id);
        });
      }

      for (const rec of records) {
        const candidateId =
          rec.candidateId ??
          lookup.get(rec.rollNumberNormalized) ??
          (rec.email ? lookup.get(rec.email.toLowerCase()) : undefined) ??
          null;
        if (!candidateId) {
          skippedCount += 1;
          rejectedRows.push({
            rollNumber: rec.rollNumber,
            studentName: rec.studentName,
            reason: 'No matching student account found in organisation. Import the student via Bulk Import first.',
          });
          continue;
        }

        if (!rec.candidateId) {
          await tx.examAttendanceRecord.update({
            where: { id: rec.id },
            data: { candidateId },
          });
        }

        const existingEnroll = await tx.candidateExamination.findUnique({
          where: { candidateId_examinationId: { candidateId, examinationId: examId } },
        });
        if (existingEnroll?.eligible) {
          alreadyEnrolledCount += 1;
          continue;
        }

        await tx.candidateExamination.upsert({
          where: { candidateId_examinationId: { candidateId, examinationId: examId } },
          create: {
            tenantId,
            candidateId,
            examinationId: examId,
            eligible: true,
            eligibleAt: new Date(),
          },
          update: {
            eligible: true,
            eligibleAt: new Date(),
          },
        });
        enrolledCount += 1;
      }

      await this.audit.record({
        actorUserId: principal.userId,
        tenantId,
        action: 'attendance.students_enrolled',
        resourceType: 'examination',
        resourceId: examId,
        newValues: { enrolledCount, alreadyEnrolledCount, skippedCount },
        request,
      });
    });

    return { examinationId: examId, enrolledCount, alreadyEnrolledCount, skippedCount, rejectedRows };
  }

  /**
   * Candidate-facing view: strictly scoped to the logged-in student's own attendance record
   * and server-computed half-duration eligibility. Never returns other students' data.
   */
  async getCandidateAttendance(
    tenantId: string,
    attemptId: string,
    principal: Principal,
  ): Promise<CandidateAttendanceView> {
    const nowMs = Date.now();
    return this.prisma.withTenant(tenantId, async (tx) => {
      const candidate = await tx.candidate.findFirst({ where: { tenantId, userId: principal.userId } });
      if (!candidate) {
        throw new ForbiddenException({
          code: ERROR_CODES.FORBIDDEN,
          message: 'No candidate profile is linked to this account.',
        });
      }
      const attempt = await tx.examinationAttempt.findFirst({
        where: { id: attemptId, tenantId, candidateId: candidate.id },
        include: { examination: true },
      });
      if (!attempt) {
        throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Attempt not found.' });
      }
      const sheet = await tx.examAttendanceSheet.findUnique({
        where: { examinationId: attempt.examinationId },
      });

      const rollNumber = candidate.rollNumber || candidate.studentId || candidate.candidateCode;
      const rollNorm = rollNumber.trim().toLowerCase();
      const record = sheet
        ? await tx.examAttendanceRecord.findFirst({
            where: {
              tenantId,
              examinationId: attempt.examinationId,
              OR: [{ candidateId: candidate.id }, { rollNumberNormalized: rollNorm }],
            },
          })
        : null;

      const durationMinutes = attempt.examination.durationMinutes;
      const halfDurationMinutes = durationMinutes / 2;
      const startedMs = attempt.startedAt?.getTime() ?? null;
      const unlockMs = startedMs !== null ? startedMs + halfDurationMinutes * 60_000 : null;
      const eligibleToMark = unlockMs !== null && nowMs >= unlockMs;
      const secondsUntilUnlock =
        unlockMs !== null && nowMs < unlockMs ? Math.ceil((unlockMs - nowMs) / 1000) : 0;

      return {
        attendanceRequired: Boolean(sheet),
        hasSheet: Boolean(sheet),
        examinationId: attempt.examinationId,
        examinationTitle: attempt.examination.title,
        studentName: `${candidate.firstName} ${candidate.lastName}`.trim() || candidate.candidateCode,
        rollNumber,
        eligibleToMark,
        halfDurationMinutes,
        durationMinutes,
        serverTime: new Date(nowMs).toISOString(),
        unlockAt: unlockMs !== null ? new Date(unlockMs).toISOString() : null,
        secondsUntilUnlock,
        alreadyMarked: Boolean(record?.markedByCandidateAt),
        markedStatus: (record?.markedByCandidateAt ? record.status : null) as ExamAttendanceStatus | null,
        markedAt: record?.markedByCandidateAt?.toISOString() ?? null,
      };
    });
  }

  async markCandidateAttendance(
    tenantId: string,
    attemptId: string,
    status: string,
    principal: Principal,
    request: RequestWithContext,
  ): Promise<CandidateAttendanceView> {
    if (!EXAM_ATTENDANCE_STATUSES.includes(status as ExamAttendanceStatus)) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Select exactly one valid attendance status: Exam Finished, Not Done, Pending, or Absent.',
      });
    }
    const now = new Date();
    const nowMs = now.getTime();

    await this.prisma.withTenant(tenantId, async (tx) => {
      const candidate = await tx.candidate.findFirst({ where: { tenantId, userId: principal.userId } });
      if (!candidate) {
        throw new ForbiddenException({
          code: ERROR_CODES.FORBIDDEN,
          message: 'No candidate profile is linked to this account.',
        });
      }
      const attempt = await tx.examinationAttempt.findFirst({
        where: { id: attemptId, tenantId, candidateId: candidate.id },
        include: { examination: true },
      });
      if (!attempt) {
        throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Attempt not found.' });
      }
      if (attempt.status !== 'IN_PROGRESS') {
        throw new ConflictException({
          code: ERROR_CODES.CONFLICT,
          message: 'Attendance can only be marked while your examination attempt is in progress.',
        });
      }

      const enrollment = await tx.candidateExamination.findFirst({
        where: { tenantId, candidateId: candidate.id, examinationId: attempt.examinationId, eligible: true },
      });
      if (!enrollment) {
        throw new ForbiddenException({
          code: ERROR_CODES.FORBIDDEN,
          message: 'You are not enrolled in this examination.',
        });
      }

      const sheet = await tx.examAttendanceSheet.findUnique({
        where: { examinationId: attempt.examinationId },
      });
      if (!sheet) {
        throw new BadRequestException({
          code: ERROR_CODES.VALIDATION_ERROR,
          message: 'No attendance sheet has been uploaded for this examination.',
        });
      }

      // Enforce half-exam-duration strictly using server-side timing
      const startedMs = attempt.startedAt?.getTime() ?? null;
      const unlockMs = startedMs !== null ? startedMs + (attempt.examination.durationMinutes * 60_000) / 2 : null;
      if (unlockMs === null || nowMs < unlockMs) {
        throw new ForbiddenException({
          code: ERROR_CODES.FORBIDDEN,
          message: 'Attendance marking is only enabled after half of the examination duration has elapsed (server-verified).',
        });
      }

      const rollNumber = (candidate.rollNumber || candidate.studentId || candidate.candidateCode).trim();
      const rollNorm = rollNumber.toLowerCase();
      const existing = await tx.examAttendanceRecord.findFirst({
        where: {
          tenantId,
          examinationId: attempt.examinationId,
          OR: [{ candidateId: candidate.id }, { rollNumberNormalized: rollNorm }],
        },
      });
      if (existing?.markedByCandidateAt) {
        throw new ConflictException({
          code: ERROR_CODES.CONFLICT,
          message: 'Your attendance has already been recorded for this examination and cannot be changed.',
        });
      }

      if (existing) {
        await tx.examAttendanceRecord.update({
          where: { id: existing.id },
          data: {
            candidateId: candidate.id,
            status: status as PrismaAttendanceStatus,
            markedByCandidateAt: now,
            markedByUserId: principal.userId,
          },
        });
      } else {
        await tx.examAttendanceRecord.create({
          data: {
            tenantId,
            sheetId: sheet.id,
            examinationId: attempt.examinationId,
            candidateId: candidate.id,
            studentName: `${candidate.firstName} ${candidate.lastName}`.trim() || candidate.candidateCode,
            rollNumber,
            rollNumberNormalized: rollNorm,
            email: candidate.email ?? null,
            status: status as PrismaAttendanceStatus,
            markedByCandidateAt: now,
            markedByUserId: principal.userId,
          },
        });
      }

      await this.audit.record({
        actorUserId: principal.userId,
        tenantId,
        action: 'attendance.student_marked',
        resourceType: 'exam_attendance_record',
        resourceId: `${attempt.examinationId}:${candidate.id}`,
        newValues: { status, attemptId, examinationId: attempt.examinationId },
        request,
      });
    });

    return this.getCandidateAttendance(tenantId, attemptId, principal);
  }
}
