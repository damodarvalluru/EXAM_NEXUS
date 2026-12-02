-- Additive only: registration now records the registered legal name and the
-- organisation's total student population alongside the official name. Existing
-- organisation rows remain valid with both columns NULL.

ALTER TABLE `organisations` ADD COLUMN `legalName` VARCHAR(255) NULL;
ALTER TABLE `organisations` ADD COLUMN `totalStudents` INTEGER NULL;
