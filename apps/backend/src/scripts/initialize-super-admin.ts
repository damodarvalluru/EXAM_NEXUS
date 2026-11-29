import { readFileSync } from 'node:fs';
import { PrismaClient } from '@prisma/client';

/**
 * One-time bootstrap for the supplied Super Admin credentials. It consumes
 * pre-hashed secrets from the backend environment and never writes plaintext.
 * Existing Super Admin accounts and credentials are left untouched.
 */
function loadBackendEnv(): void {
  if (process.env.ADMIN_DEFAULT_PASSWORD_HASH && process.env.ADMIN_DEFAULT_PIN_HASH) return;
  try {
    for (const line of readFileSync(`${process.cwd()}/.env`, 'utf8').split(/\r?\n/)) {
      const match = /^([A-Z0-9_]+)=(.*)$/.exec(line);
      if (match && !process.env[match[1]]) {
        process.env[match[1]] = match[2].replace(/^['"]|['"]$/g, '');
      }
    }
  } catch {
    // Environment variables may be supplied directly by the deployment.
  }
}

async function main(): Promise<void> {
  loadBackendEnv();
  const email = (process.env.SUPER_ADMIN_EMAIL ?? 'admin@examnexus.local').trim().toLowerCase();
  const passwordHash = process.env.ADMIN_DEFAULT_PASSWORD_HASH?.trim();
  const pinHash = process.env.ADMIN_DEFAULT_PIN_HASH?.trim();
  if (!passwordHash || !pinHash) {
    throw new Error('ADMIN_DEFAULT_PASSWORD_HASH and ADMIN_DEFAULT_PIN_HASH must be configured');
  }
  if (!/^\$argon2id\$/.test(passwordHash) || !/^\$argon2id\$/.test(pinHash)) {
    throw new Error('Super Admin credentials must be Argon2id hashes');
  }

  const prisma = new PrismaClient();
  try {
    const existingAdmin = await prisma.user.findFirst({
      where: { globalRole: 'SUPER_ADMIN', deletedAt: null },
      select: { id: true, email: true },
    });
    if (existingAdmin) {
      console.log(JSON.stringify({
        status: 'SKIPPED',
        reason: 'A Super Admin already exists; credentials were not replaced',
        email: existingAdmin.email,
      }));
      return;
    }

    const conflictingUser = await prisma.user.findUnique({ where: { email }, select: { id: true } });
    if (conflictingUser) {
      throw new Error(`Cannot initialise Super Admin: ${email} is already used by another account`);
    }

    const now = new Date();
    await prisma.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: {
          email,
          passwordHash,
          globalRole: 'SUPER_ADMIN',
          status: 'ACTIVE',
          emailVerifiedAt: now,
          passwordChangedAt: now,
        },
        select: { id: true },
      });
      await tx.superAdminCredential.create({
        data: {
          userId: user.id,
          pinHash,
          pinUpdatedAt: now,
          rotationRequired: false,
          failedAttempts: 0,
          lockedUntil: null,
        },
      });
      await tx.auditLog.create({
        data: {
          tenantId: null,
          action: 'auth.super_admin.initialised',
          resourceType: 'user',
          resourceId: user.id,
          outcome: 'SUCCESS',
          newValues: { email, credentialSource: 'argon2id_environment_hashes' },
        },
      });
    });

    console.log(JSON.stringify({ status: 'INITIALISED', email, credentialSource: 'argon2id_environment_hashes' }));
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
