-- TiDB does not allow an index defined in the same ALTER statement to
-- reference a column added by that statement (error 1072), so each schema
-- change is applied as its own statement.

ALTER TABLE `organisation_memberships`
  ADD COLUMN `departmentId` VARCHAR(36) NULL;

ALTER TABLE `organisation_memberships`
  ADD INDEX `organisation_memberships_tenantId_departmentId_idx` (`tenantId`, `departmentId`);

ALTER TABLE `organisation_memberships`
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
  -- TiDB/MySQL identifier limit is 64 characters; keep these mapped names short.
  INDEX `exm_monitor_tenant_exam_revoked_idx`
    (`tenantId`, `examinationId`, `revokedAt`),
  INDEX `exm_monitor_tenant_user_revoked_idx`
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
