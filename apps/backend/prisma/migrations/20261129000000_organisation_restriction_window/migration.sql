-- Additive only: records the reviewer-supplied end time for a temporary
-- organisation restriction. Existing suspension rows remain valid with no end
-- time; no status or user records are changed by this migration.

ALTER TABLE `organisations` ADD COLUMN `suspendedUntil` DATETIME(3) NULL;
