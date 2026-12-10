ALTER TABLE `examinations`
  ADD COLUMN `studentLoginConfig` JSON NULL;

CREATE TABLE `examination_candidate_credentials` (
  `id` VARCHAR(36) NOT NULL,
  `tenantId` VARCHAR(36) NOT NULL,
  `examinationId` VARCHAR(36) NOT NULL,
  `candidateId` VARCHAR(36) NOT NULL,
  `passwordHash` TEXT NULL,
  `requirePasswordChange` BOOLEAN NOT NULL DEFAULT false,
  `configHash` VARCHAR(128) NOT NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  UNIQUE INDEX `examination_candidate_credentials_candidateId_examinationId_key` (`candidateId`, `examinationId`),
  INDEX `examination_candidate_credentials_tenantId_examinationId_idx` (`tenantId`, `examinationId`),
  PRIMARY KEY (`id`),
  CONSTRAINT `examination_candidate_credentials_examinationId_fkey`
    FOREIGN KEY (`examinationId`) REFERENCES `examinations`(`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `examination_candidate_credentials_candidateId_fkey`
    FOREIGN KEY (`candidateId`) REFERENCES `candidates`(`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
