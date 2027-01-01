import { Module } from '@nestjs/common';
import { CommonModule } from '../../common/common.module';
import { AuthModule } from '../auth/auth.module';
import { ExaminationsModule } from '../examinations/examinations.module';
import { AssistantController } from './assistant.controller';
import { AssistantService } from './assistant.service';
import { CertificatesController } from './certificates.controller';
import { CertificatesService } from './certificates.service';
import { EvaluationController } from './evaluation.controller';
import { EvaluationService } from './evaluation.service';
import { ProctoringController } from './proctoring.controller';
import { ProctoringService } from './proctoring.service';
import { ReportsController } from './reports.controller';
import { ReportsService } from './reports.service';
import { ResultsController } from './results.controller';
import { ResultsService } from './results.service';
import { NotificationsController } from './notifications.controller';
import { NotificationsService } from './notifications.service';
import {
  PublicStudentResultSessionsController,
  StudentResultSessionsController,
} from './student-result-sessions.controller';
import { StudentResultSessionsService } from './student-result-sessions.service';

/** Phase 7: AI-assisted evaluation, proctoring, advanced reporting and certificates. */
@Module({
  imports: [CommonModule, AuthModule, ExaminationsModule],
  controllers: [
    EvaluationController,
    ResultsController,
    ProctoringController,
    ReportsController,
    CertificatesController,
    NotificationsController,
    StudentResultSessionsController,
    PublicStudentResultSessionsController,
    AssistantController,
  ],
  providers: [
    EvaluationService,
    ResultsService,
    ProctoringService,
    ReportsService,
    CertificatesService,
    NotificationsService,
    StudentResultSessionsService,
    AssistantService,
  ],
  exports: [
    EvaluationService,
    ResultsService,
    ProctoringService,
    ReportsService,
    CertificatesService,
    NotificationsService,
    StudentResultSessionsService,
    AssistantService,
  ],
})
export class AdvancedModule {}
