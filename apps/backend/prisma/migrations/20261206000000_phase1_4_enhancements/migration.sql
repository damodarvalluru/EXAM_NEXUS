-- Additive schema enhancements for student login configuration,
-- temporary password lifecycle, bulk candidate identifiers, and configurable result display.

ALTER TABLE `organisations` ADD COLUMN `studentLoginConfig` JSON NULL;
ALTER TABLE `organisations` ADD COLUMN `resultDisplayConfig` JSON NULL;

ALTER TABLE `users` ADD COLUMN `mustChangePassword` BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE `examinations` ADD COLUMN `resultDisplayConfig` JSON NULL;

ALTER TABLE `candidates` ADD COLUMN `studentId` VARCHAR(80) NULL;
ALTER TABLE `candidates` ADD COLUMN `rollNumber` VARCHAR(80) NULL;
ALTER TABLE `candidates` ADD COLUMN `registrationNumber` VARCHAR(80) NULL;
ALTER TABLE `candidates` ADD COLUMN `username` VARCHAR(120) NULL;

CREATE INDEX `candidates_tenantId_studentId_idx` ON `candidates`(`tenantId`, `studentId`);
CREATE INDEX `candidates_tenantId_rollNumber_idx` ON `candidates`(`tenantId`, `rollNumber`);
CREATE INDEX `candidates_tenantId_registrationNumber_idx` ON `candidates`(`tenantId`, `registrationNumber`);
CREATE INDEX `candidates_tenantId_username_idx` ON `candidates`(`tenantId`, `username`);

ALTER TABLE `results` ADD COLUMN `grade` VARCHAR(40) NULL;
ALTER TABLE `results` ADD COLUMN `subjectBreakdown` JSON NULL;
