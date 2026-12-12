ALTER TABLE `organisation_memberships`
  ADD COLUMN `departmentId` VARCHAR(36) NULL,
  ADD INDEX `organisation_memberships_tenantId_departmentId_idx` (`tenantId`, `departmentId`),
  ADD CONSTRAINT `organisation_memberships_departmentId_fkey`
    FOREIGN KEY (`departmentId`) REFERENCES `departments`(`id`)
    ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE `user_profiles`
  ADD COLUMN `designation` VARCHAR(160) NULL;

ALTER TABLE `users`
  ADD COLUMN `organisationSuspensionPreviousStatus` VARCHAR(40) NULL;

ALTER TABLE `examination_attempts`
  ADD COLUMN `suspendedUntil` DATETIME(3) NULL;

CREATE TABLE `examination_monitor_assignments` (
  `id` VARCHAR(36) NOT NULL,
  `tenantId` VARCHAR(36) NOT NULL,
  `examinationId` VARCHAR(36) NOT NULL,
  `userId` VARCHAR(36) NOT NULL,
  `assignedBy` VARCHAR(36) NOT NULL,
  `assignedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `revokedAt` DATETIME(3) NULL,
  PRIMARY KEY (`id`),
  INDEX `examination_monitor_assignments_tenantId_examinationId_revokedAt_idx`
    (`tenantId`, `examinationId`, `revokedAt`),
  INDEX `examination_monitor_assignments_tenantId_userId_revokedAt_idx`
    (`tenantId`, `userId`, `revokedAt`),
  CONSTRAINT `examination_monitor_assignments_tenantId_fkey`
    FOREIGN KEY (`tenantId`) REFERENCES `organisations`(`id`)
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `examination_monitor_assignments_examinationId_fkey`
    FOREIGN KEY (`examinationId`) REFERENCES `examinations`(`id`)
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `examination_monitor_assignments_userId_fkey`
    FOREIGN KEY (`userId`) REFERENCES `users`(`id`)
    ON DELETE CASCADE ON UPDATE CASCADE
);
