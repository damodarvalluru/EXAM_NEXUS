-- Additive migration for automatic 27-day result-access links and optional custom student identifier

ALTER TABLE `candidates` ADD COLUMN `customIdentifier` VARCHAR(120) NULL;
CREATE INDEX `candidates_tenantId_customIdentifier_idx` ON `candidates`(`tenantId`, `customIdentifier`);

CREATE TABLE `result_links` (
  `id` VARCHAR(36) NOT NULL,
  `tenantId` VARCHAR(36) NOT NULL,
  `examinationId` VARCHAR(36) NOT NULL,
  `token` VARCHAR(64) NOT NULL,
  `identifierType` VARCHAR(40) NOT NULL DEFAULT 'ROLL_NUMBER',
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

  UNIQUE INDEX `result_links_token_key`(`token`),
  INDEX `result_links_tenantId_examinationId_idx`(`tenantId`, `examinationId`),
  INDEX `result_links_tenantId_status_expiresAt_idx`(`tenantId`, `status`, `expiresAt`),
  PRIMARY KEY (`id`),
  CONSTRAINT `result_links_tenantId_fkey` FOREIGN KEY (`tenantId`) REFERENCES `organisations`(`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `result_links_examinationId_fkey` FOREIGN KEY (`examinationId`) REFERENCES `examinations`(`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
