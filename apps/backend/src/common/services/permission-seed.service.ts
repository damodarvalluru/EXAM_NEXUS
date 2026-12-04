import { randomUUID } from 'node:crypto';
import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PERMISSION_CATALOGUE } from '@examnexus/shared';
import { PrismaService } from '../../database/prisma.service';

/** Keep individual upsert statements small enough for high-latency TiDB links. */
export const PERMISSION_SEED_BATCH_SIZE = 20;

/** Idempotently seeds the global permission catalogue. */
@Injectable()
export class PermissionSeedService implements OnModuleInit {
  private readonly logger = new Logger(PermissionSeedService.name);

  constructor(private readonly prisma: PrismaService) {}

  async onModuleInit(): Promise<void> {
    // Boot must not fail on a transient TiDB handshake: the catalogue is
    // idempotent reference data, so retry with backoff and then continue
    // serving rather than leaving the API process dead (which surfaces to the
    // browser as "Failed to fetch").
    const attempts = 6;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      try {
        await this.seed();
        return;
      } catch (error) {
        if (attempt === attempts) {
          this.logger.error(
            `Permission catalogue seeding failed after ${attempts} attempts; continuing startup`,
            error instanceof Error ? error.stack : String(error),
          );
          return;
        }
        this.logger.warn(
          `Permission catalogue seeding attempt ${attempt}/${attempts} failed; retrying in ${attempt * 2}s`,
          error instanceof Error ? error.message : String(error),
        );
        await new Promise((resolve) => setTimeout(resolve, attempt * 2_000));
      }
    }
  }

  async seed(): Promise<void> {
    // Raw batched upserts run outside a transaction: a single 60s transaction
    // over the whole catalogue expires on high-latency TiDB connections, while
    // each idempotent INSERT ... ON DUPLICATE KEY UPDATE is self-contained.
    for (let i = 0; i < PERMISSION_CATALOGUE.length; i += PERMISSION_SEED_BATCH_SIZE) {
      const batch = PERMISSION_CATALOGUE.slice(i, i + PERMISSION_SEED_BATCH_SIZE);
      const values = Prisma.join(
        batch.map(
          (permission) =>
            Prisma.sql`(${randomUUID()}, ${permission.key}, ${permission.description}, ${permission.category})`,
        ),
      );
      await this.prisma.$executeRaw`
        INSERT INTO permissions (\`id\`, \`key\`, description, category)
        VALUES ${values}
        ON DUPLICATE KEY UPDATE
          description = VALUES(description),
          category = VALUES(category)
      `;
    }
    this.logger.log(`Permission catalogue ready (${PERMISSION_CATALOGUE.length} permissions)`);
  }
}
