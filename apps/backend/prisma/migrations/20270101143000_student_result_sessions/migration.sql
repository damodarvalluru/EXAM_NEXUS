-- Non-destructive additive migration for Student Result Access Sessions
CREATE TABLE IF NOT EXISTS `student_result_sessions` (
  `id` VARCHAR(36) NOT NULL,
  `tenantId` VARCHAR(36) NOT NULL,
  `createdByUserId` VARCHAR(36) NOT NULL,
  `title` VARCHAR(180) NOT NULL,
  `passwordHash` TEXT NOT NULL,
  `durationMinutes` INTEGER NOT NULL,
  `startsAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `expiresAt` DATETIME(3) NOT NULL,
  `status` ENUM('ACTIVE', 'REVOKED') NOT NULL DEFAULT 'ACTIVE',
  `revokedAt` DATETIME(3) NULL,
  `revokedBy` VARCHAR(36) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),

  INDEX `srs_tenant_created_idx`(`tenantId`, `createdAt`),
  INDEX `srs_tenant_creator_created_idx`(`tenantId`, `createdByUserId`, `createdAt`),
  INDEX `srs_status_expires_idx`(`status`, `expiresAt`),
  PRIMARY KEY (`id`),
  CONSTRAINT `student_result_sessions_tenantId_fkey`
    FOREIGN KEY (`tenantId`) REFERENCES `organisations`(`id`)
    ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
