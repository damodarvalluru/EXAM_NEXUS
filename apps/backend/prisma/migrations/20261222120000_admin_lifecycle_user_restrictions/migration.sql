-- Phase 1 & 2 Enhancement: Organisation lifecycle statuses (DISABLED, BLACKLISTED,
-- RE_REGISTRATION_REQUIRED), individual user restrictions (RESTRICTED, DISABLED, BLACKLISTED),
-- and separate audit history tables for organisations and individual users.
-- Structured as separate statements for TiDB Cloud Serverless compatibility.

-- 1. Extend organisations.status ENUM
ALTER TABLE `organisations`
  MODIFY COLUMN `status` ENUM(
    'DRAFT',
    'SUBMITTED',
    'UNDER_REVIEW',
    'VERIFICATION_REQUIRED',
    'APPROVED',
    'REJECTED',
    'SUSPENDED',
    'DISABLED',
    'BLACKLISTED',
    'RE_REGISTRATION_REQUIRED'
  ) NOT NULL DEFAULT 'DRAFT';

-- 2. Add lifecycle columns to organisations
ALTER TABLE `organisations` ADD COLUMN `disabledAt` DATETIME(3) NULL;
ALTER TABLE `organisations` ADD COLUMN `blacklistedAt` DATETIME(3) NULL;
ALTER TABLE `organisations` ADD COLUMN `statusReason` TEXT NULL;

-- 3. Extend users.status ENUM
ALTER TABLE `users`
  MODIFY COLUMN `status` ENUM(
    'PENDING_VERIFICATION',
    'ACTIVE',
    'INACTIVE',
    'SUSPENDED',
    'LOCKED',
    'RESTRICTED',
    'DISABLED',
    'BLACKLISTED'
  ) NOT NULL DEFAULT 'PENDING_VERIFICATION';

-- 4. Add individual user restriction / disable / blacklist columns to users
ALTER TABLE `users` ADD COLUMN `restrictedAt` DATETIME(3) NULL;
ALTER TABLE `users` ADD COLUMN `restrictedUntil` DATETIME(3) NULL;
ALTER TABLE `users` ADD COLUMN `restrictionReason` TEXT NULL;
ALTER TABLE `users` ADD COLUMN `restrictedBy` VARCHAR(36) NULL;
ALTER TABLE `users` ADD COLUMN `disabledAt` DATETIME(3) NULL;
ALTER TABLE `users` ADD COLUMN `disabledUntil` DATETIME(3) NULL;
ALTER TABLE `users` ADD COLUMN `disableReason` TEXT NULL;
ALTER TABLE `users` ADD COLUMN `disabledBy` VARCHAR(36) NULL;
ALTER TABLE `users` ADD COLUMN `blacklistedAt` DATETIME(3) NULL;
ALTER TABLE `users` ADD COLUMN `blacklistReason` TEXT NULL;
ALTER TABLE `users` ADD COLUMN `blacklistedBy` VARCHAR(36) NULL;

-- 5. Create organisation_status_history table
CREATE TABLE `organisation_status_history` (
  `id` VARCHAR(36) NOT NULL,
  `tenantId` VARCHAR(36) NOT NULL,
  `decision` VARCHAR(40) NOT NULL,
  `previousStatus` VARCHAR(40) NULL,
  `newStatus` VARCHAR(40) NOT NULL,
  `reason` TEXT NULL,
  `suspendedUntil` DATETIME(3) NULL,
  `actorUserId` VARCHAR(36) NULL,
  `actorEmail` VARCHAR(320) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

  INDEX `organisation_status_history_tenantId_createdAt_idx`(`tenantId`, `createdAt`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `organisation_status_history`
  ADD CONSTRAINT `organisation_status_history_tenantId_fkey`
  FOREIGN KEY (`tenantId`) REFERENCES `organisations`(`id`)
  ON DELETE CASCADE ON UPDATE CASCADE;

-- 6. Create user_status_history table
CREATE TABLE `user_status_history` (
  `id` VARCHAR(36) NOT NULL,
  `userId` VARCHAR(36) NOT NULL,
  `tenantId` VARCHAR(36) NULL,
  `action` VARCHAR(60) NOT NULL,
  `previousStatus` VARCHAR(40) NULL,
  `newStatus` VARCHAR(40) NOT NULL,
  `reason` TEXT NULL,
  `effectiveFrom` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `effectiveUntil` DATETIME(3) NULL,
  `notifyEmail` BOOLEAN NOT NULL DEFAULT false,
  `notifySms` BOOLEAN NOT NULL DEFAULT false,
  `actorUserId` VARCHAR(36) NULL,
  `actorEmail` VARCHAR(320) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

  INDEX `user_status_history_userId_createdAt_idx`(`userId`, `createdAt`),
  INDEX `user_status_history_tenantId_createdAt_idx`(`tenantId`, `createdAt`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `user_status_history`
  ADD CONSTRAINT `user_status_history_userId_fkey`
  FOREIGN KEY (`userId`) REFERENCES `users`(`id`)
  ON DELETE CASCADE ON UPDATE CASCADE;
