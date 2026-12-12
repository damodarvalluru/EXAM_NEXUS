CREATE TABLE `organisation_deletion_jobs` (
    `id` VARCHAR(36) NOT NULL,
    `tenantId` VARCHAR(36) NOT NULL,
    `organisationSlug` VARCHAR(120) NOT NULL,
    `requestedBy` VARCHAR(36) NOT NULL,
    `backupReference` VARCHAR(512) NOT NULL,
    `status` VARCHAR(30) NOT NULL DEFAULT 'PENDING',
    `storageTargets` JSON NOT NULL,
    `attemptCount` INTEGER NOT NULL DEFAULT 0,
    `lastError` TEXT NULL,
    `requestedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,
    `completedAt` DATETIME(3) NULL,

    INDEX `organisation_deletion_jobs_tenantId_status_idx` (`tenantId`, `status`),
    INDEX `organisation_deletion_jobs_status_updatedAt_idx` (`status`, `updatedAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
