-- Additive migration for the public examination-access link generated on publish.
-- Kept separate from `result_links` so exam access and result retrieval can use
-- different organisation-configured student identifiers.

CREATE TABLE `examination_access_links` (
  `id` VARCHAR(36) NOT NULL,
  `tenantId` VARCHAR(36) NOT NULL,
  `examinationId` VARCHAR(36) NOT NULL,
  `token` VARCHAR(64) NOT NULL,
  `identifierType` VARCHAR(40) NOT NULL DEFAULT 'EMAIL',
  `identifierLabel` VARCHAR(120) NULL,
  `status` ENUM('ACTIVE', 'CLOSED', 'EXPIRED') NOT NULL DEFAULT 'ACTIVE',
  `activatedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `expiresAt` DATETIME(3) NOT NULL,
  `closedAt` DATETIME(3) NULL,
  `closedBy` VARCHAR(36) NULL,
  `createdBy` VARCHAR(36) NULL,
  `accessCount` INTEGER NOT NULL DEFAULT 0,
  `lastAccessedAt` DATETIME(3) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,

  UNIQUE INDEX `examination_access_links_token_key`(`token`),
  INDEX `examination_access_links_tenantId_examinationId_idx`(`tenantId`, `examinationId`),
  INDEX `examination_access_links_tenantId_status_expiresAt_idx`(`tenantId`, `status`, `expiresAt`),
  PRIMARY KEY (`id`),
  CONSTRAINT `examination_access_links_tenantId_fkey` FOREIGN KEY (`tenantId`) REFERENCES `organisations`(`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `examination_access_links_examinationId_fkey` FOREIGN KEY (`examinationId`) REFERENCES `examinations`(`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
