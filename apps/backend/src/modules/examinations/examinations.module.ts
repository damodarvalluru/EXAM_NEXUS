import { Module } from '@nestjs/common';
import { CommonModule } from '../../common/common.module';
import { AuthModule } from '../auth/auth.module';
import { OrganisationsModule } from '../organisations/organisations.module';
import { RealtimeModule } from '../realtime/realtime.module';
import { AttemptsService } from './attempts.service';
import { AttendanceController, CandidateAttendanceController } from './attendance.controller';
import { AttendanceService } from './attendance.service';
import { CandidateController } from './candidate.controller';
import { ExaminationAccessLinksService } from './examination-access-links.service';
import { ExaminationsController } from './examinations.controller';
import { ExaminationsService } from './examinations.service';
import { PublicExamAccessController } from './public-exam-access.controller';
import { PublicResultsController } from './public-results.controller';
import { ResultLinksService } from './result-links.service';
import { StudentPortalRequestsController } from './student-portal-requests.controller';
import { AiQuestionGeneratorService } from './ai-question-generator.service';

/** Phase 4: question banks, exam engine, attempts, submissions, candidate portal and live delivery. */
@Module({
  imports: [CommonModule, RealtimeModule, AuthModule, OrganisationsModule],
  controllers: [
    ExaminationsController,
    CandidateController,
    AttendanceController,
    CandidateAttendanceController,
    PublicResultsController,
    PublicExamAccessController,
    StudentPortalRequestsController,
  ],
  providers: [
    ExaminationsService,
    AttemptsService,
    AttendanceService,
    ResultLinksService,
    ExaminationAccessLinksService,
    AiQuestionGeneratorService,
  ],
  exports: [ExaminationsService, AttemptsService, AttendanceService, ResultLinksService, ExaminationAccessLinksService],
})
export class ExaminationsModule {}
