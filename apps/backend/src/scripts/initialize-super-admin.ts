import { readFileSync } from 'node:fs';
import { Algorithm, hash } from '@node-rs/argon2';
import { PrismaClient } from '@prisma/client';

const ARGON2_OPTIONS = {
  algorithm: Algorithm.Argon2id,
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
  outputLen: 32,
} as const;

/**
 * One-time bootstrap for the Super Admin. Prefers pre-hashed secrets from the
 * environment and falls back to SUPER_ADMIN_PASSWORD / SUPER_ADMIN_PIN (hashed
 * here) so local setup works with the configured credentials.
 * Existing Super Admin accounts and credentials are left untouched.
 */
function loadBackendEnv(): void {
  if (
    (process.env.ADMIN_DEFAULT_PASSWORD_HASH && process.env.ADMIN_DEFAULT_PIN_HASH) ||
    (process.env.SUPER_ADMIN_PASSWORD && process.env.SUPER_ADMIN_PIN)
  ) {
    return;
  }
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
  let passwordHash = process.env.ADMIN_DEFAULT_PASSWORD_HASH?.trim();
  let pinHash = process.env.ADMIN_DEFAULT_PIN_HASH?.trim();
  const password = process.env.SUPER_ADMIN_PASSWORD;
  const pin = process.env.SUPER_ADMIN_PIN;
  if ((!passwordHash || !pinHash) && password && pin) {
    [passwordHash, pinHash] = await Promise.all([hash(password, ARGON2_OPTIONS), hash(pin, ARGON2_OPTIONS)]);
  }
  if (!passwordHash || !pinHash) {
    throw new Error(
      'Set ADMIN_DEFAULT_PASSWORD_HASH/ADMIN_DEFAULT_PIN_HASH or SUPER_ADMIN_PASSWORD/SUPER_ADMIN_PIN',
    );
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
