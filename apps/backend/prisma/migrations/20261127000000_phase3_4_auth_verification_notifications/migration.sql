-- Additive Phase 3/4 records: verified external identities, explicit verification
-- decisions and richer notification delivery telemetry. No existing rows or
-- columns are removed, renamed or rewritten.

-- Expand AuthMethod for server-verified Google/Firebase sign-in.
ALTER TABLE `user_sessions` MODIFY `authMethod` ENUM('PASSWORD', 'PIN', 'TOTP', 'WEBAUTHN', 'SSO_OIDC', 'SSO_SAML', 'API_KEY', 'GOOGLE') NOT NULL;
ALTER TABLE `authentication_events` MODIFY `method` ENUM('PASSWORD', 'PIN', 'TOTP', 'WEBAUTHN', 'SSO_OIDC', 'SSO_SAML', 'API_KEY', 'GOOGLE') NOT NULL;

-- Verified external identities are linked only after token validation.
CREATE TABLE `user_identities` (
    `id` VARCHAR(36) NOT NULL,
    `tenantId` VARCHAR(36) NULL,
    `userId` VARCHAR(36) NOT NULL,
    `provider` VARCHAR(40) NOT NULL,
    `providerUserId` VARCHAR(320) NOT NULL,
    `email` VARCHAR(320) NULL,
    `lastUsedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `user_identities_provider_providerUserId_key`(`provider`, `providerUserId`),
    UNIQUE INDEX `user_identities_userId_provider_key`(`userId`, `provider`),
    INDEX `user_identities_tenantId_provider_idx`(`tenantId`, `provider`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `user_identities` ADD CONSTRAINT `user_identities_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `users`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- Explicit verification decision record. Existing status/notes columns remain
-- as the historical presentation fields and are populated alongside these.
ALTER TABLE `organisation_verifications`
    ADD COLUMN `decision` VARCHAR(40) NULL,
    ADD COLUMN `decisionSource` VARCHAR(40) NULL,
    ADD COLUMN `reason` TEXT NULL,
    ADD COLUMN `riskLevel` VARCHAR(20) NULL,
    ADD COLUMN `manualReviewRequired` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN `criteria` JSON NULL;

ALTER TABLE `organisation_verifications` ADD INDEX `organisation_verifications_tenantId_decision_idx`(`tenantId`, `decision`);

-- WhatsApp delivery channel and provider telemetry.
ALTER TABLE `notification_templates` MODIFY `channel` ENUM('EMAIL', 'SMS', 'IN_APP', 'WEBHOOK', 'PUSH', 'WHATSAPP') NOT NULL;
ALTER TABLE `notifications` MODIFY `channel` ENUM('EMAIL', 'SMS', 'IN_APP', 'WEBHOOK', 'PUSH', 'WHATSAPP') NOT NULL;

ALTER TABLE `notifications`
    ADD COLUMN `provider` VARCHAR(80) NULL,
    ADD COLUMN `providerResponse` JSON NULL,
    ADD COLUMN `attempts` INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN `lastAttemptAt` DATETIME(3) NULL,
    ADD COLUMN `lastError` TEXT NULL;
