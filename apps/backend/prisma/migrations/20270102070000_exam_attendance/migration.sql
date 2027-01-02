-- Non-destructive additive migration for Digital Exam Attendance
CREATE TABLE IF NOT EXISTS `exam_attendance_sheets` (
  `id` VARCHAR(36) NOT NULL,
  `tenantId` VARCHAR(36) NOT NULL,
  `examinationId` VARCHAR(36) NOT NULL,
  `fileName` VARCHAR(255) NOT NULL,
  `uploadedByUserId` VARCHAR(36) NOT NULL,
  `totalRows` INTEGER NOT NULL DEFAULT 0,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),

  UNIQUE INDEX `exam_attendance_sheets_examinationId_key`(`examinationId`),
  INDEX `eas_tenant_created_idx`(`tenantId`, `createdAt`),
  PRIMARY KEY (`id`),
  CONSTRAINT `exam_attendance_sheets_tenantId_fkey`
    FOREIGN KEY (`tenantId`) REFERENCES `organisations`(`id`)
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `exam_attendance_sheets_examinationId_fkey`
    FOREIGN KEY (`examinationId`) REFERENCES `examinations`(`id`)
    ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `exam_attendance_records` (
  `id` VARCHAR(36) NOT NULL,
  `tenantId` VARCHAR(36) NOT NULL,
  `sheetId` VARCHAR(36) NOT NULL,
  `examinationId` VARCHAR(36) NOT NULL,
  `candidateId` VARCHAR(36) NULL,
  `studentName` VARCHAR(200) NOT NULL,
  `rollNumber` VARCHAR(80) NOT NULL,
  `rollNumberNormalized` VARCHAR(80) NOT NULL,
  `email` VARCHAR(320) NULL,
  `status` ENUM('EXAM_FINISHED', 'NOT_DONE', 'PENDING', 'ABSENT') NOT NULL DEFAULT 'PENDING',
  `markedByCandidateAt` DATETIME(3) NULL,
  `markedByUserId` VARCHAR(36) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),

  UNIQUE INDEX `ear_exam_roll_uq`(`examinationId`, `rollNumberNormalized`),
  INDEX `ear_tenant_exam_cand_idx`(`tenantId`, `examinationId`, `candidateId`),
  PRIMARY KEY (`id`),
  CONSTRAINT `exam_attendance_records_sheetId_fkey`
    FOREIGN KEY (`sheetId`) REFERENCES `exam_attendance_sheets`(`id`)
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `exam_attendance_records_examinationId_fkey`
    FOREIGN KEY (`examinationId`) REFERENCES `examinations`(`id`)
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `exam_attendance_records_candidateId_fkey`
    FOREIGN KEY (`candidateId`) REFERENCES `candidates`(`id`)
    ON DELETE SET NULL ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
