import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { isValidPin } from '@examnexus/shared';
import { PrismaService } from '../../database/prisma.service';
import { CryptoService } from '../../common/crypto/crypto.service';

@Injectable()
export class SuperAdminBootstrapService implements OnModuleInit {
  private readonly logger = new Logger(SuperAdminBootstrapService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
  ) {}

  async onModuleInit(): Promise<void> {
    const email = (process.env.SUPER_ADMIN_EMAIL ?? 'admin@examnexus.local').trim().toLowerCase();
    const password = process.env.SUPER_ADMIN_PASSWORD;
    const pin = process.env.SUPER_ADMIN_PIN;
    const passwordHash = process.env.ADMIN_DEFAULT_PASSWORD_HASH?.trim();
    const pinHash = process.env.ADMIN_DEFAULT_PIN_HASH?.trim();

    const hasPlain = Boolean(password || pin);
    const hasHashes = Boolean(passwordHash || pinHash);
    if (!hasPlain && !hasHashes) return;

    if (password && password.length < 8) {
      this.logger.warn('SUPER_ADMIN_PASSWORD ignored: must be at least 8 characters.');
      return;
    }
    if (pin && !isValidPin(pin)) {
      this.logger.warn('SUPER_ADMIN_PIN ignored: must be 6-12 digits.');
      return;
    }
    if (passwordHash && !/^\$argon2id\$/.test(passwordHash)) {
      this.logger.warn('ADMIN_DEFAULT_PASSWORD_HASH ignored: must be an Argon2id hash.');
      return;
    }
    if (pinHash && !/^\$argon2id\$/.test(pinHash)) {
      this.logger.warn('ADMIN_DEFAULT_PIN_HASH ignored: must be an Argon2id hash.');
      return;
    }

    const resolvedPasswordHash = password ? await this.crypto.hashSecret(password) : passwordHash ?? null;
    const resolvedPinHash = pin ? await this.crypto.hashSecret(pin) : pinHash ?? null;
    if (!resolvedPasswordHash && !resolvedPinHash) return;

    const now = new Date();
    await this.prisma.withElevated(async (tx) => {
      const existing = await tx.user.findFirst({
        where: { globalRole: 'SUPER_ADMIN', deletedAt: null },
        orderBy: { createdAt: 'asc' },
        select: { id: true, email: true },
      });

      if (!existing) {
        if (!resolvedPasswordHash || !resolvedPinHash) {
          this.logger.warn('Super Admin bootstrap skipped: both password and PIN are required to create the account.');
          return;
        }
        const conflicting = await tx.user.findUnique({ where: { email }, select: { id: true } });
        if (conflicting) {
          this.logger.warn(`Super Admin bootstrap skipped: ${email} is already used by a non-super-admin account.`);
          return;
        }
        const user = await tx.user.create({
          data: {
            email,
            passwordHash: resolvedPasswordHash,
            globalRole: 'SUPER_ADMIN',
            status: 'ACTIVE',
            emailVerifiedAt: now,
            passwordChangedAt: now,
            failedLoginCount: 0,
            lockedUntil: null,
          },
          select: { id: true },
        });
        await tx.superAdminCredential.create({
          data: {
            userId: user.id,
            pinHash: resolvedPinHash,
            pinUpdatedAt: now,
            rotationRequired: false,
            failedAttempts: 0,
            lockedUntil: null,
          },
        });
        this.logger.log(`Super Admin account provisioned (${email}).`);
        return;
      }

      const updates: Record<string, unknown> = {
        status: 'ACTIVE',
        deletedAt: null,
        failedLoginCount: 0,
        lockedUntil: null,
      };
      if (resolvedPasswordHash) {
        updates.passwordHash = resolvedPasswordHash;
        updates.passwordChangedAt = now;
      }
      // Keep configured email aligned when it is explicitly set.
      if (process.env.SUPER_ADMIN_EMAIL) updates.email = email;

      await tx.user.update({ where: { id: existing.id }, data: updates });
      if (resolvedPinHash) {
        await tx.superAdminCredential.upsert({
          where: { userId: existing.id },
          create: {
            userId: existing.id,
            pinHash: resolvedPinHash,
            pinUpdatedAt: now,
            rotationRequired: false,
            failedAttempts: 0,
            lockedUntil: null,
          },
          update: {
            pinHash: resolvedPinHash,
            pinUpdatedAt: now,
            rotationRequired: false,
            failedAttempts: 0,
            lockedUntil: null,
          },
        });
      }
      this.logger.log('Super Admin credentials synchronized from environment configuration.');
    });
  }
}
