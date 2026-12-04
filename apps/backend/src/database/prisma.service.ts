import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma, PrismaClient } from '@prisma/client';
import { createTenantScopeExtension, runInTenantScope } from './tenant-scope';

/**
 * The extended client is installed on the base client (Prisma forbids
 * extending a transaction client) and query extensions propagate to every
 * transaction client obtained from it.
 *
 * Interface merging gives consumers the full Prisma delegate/`$queryRaw`/
 * `$transaction` surface while the constructor proxy forwards those members
 * to the extended client.
 */
export interface PrismaService extends PrismaClient {}

/**
 * TiDB Cloud occasionally stalls new TLS handshakes, and Prisma's default pool
 * (2 × CPU cores + 1, i.e. 25 on a 12-core machine) opens many of them at once.
 * A smaller pool plus generous pool/connect timeouts makes a burst of requests
 * reuse a warm connection instead of racing to establish fragile new ones.
 * Values already supplied in DATABASE_URL always win.
 */
const DEFAULT_POOL_PARAMS: ReadonlyArray<readonly [string, string]> = [
  ['connection_limit', '5'],
  ['pool_timeout', '20'],
  ['connect_timeout', '10'],
];

function withPoolParams(rawUrl: string): string {
  if (!rawUrl) return rawUrl;
  const missing = DEFAULT_POOL_PARAMS.filter(
    ([key]) => !new RegExp(`[?&]${key}=`, 'i').test(rawUrl),
  );
  if (missing.length === 0) return rawUrl;
  const separator = rawUrl.includes('?') ? '&' : '?';
  return `${rawUrl}${separator}${missing.map(([key, value]) => `${key}=${value}`).join('&')}`;
}

@Injectable()
export class PrismaService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PrismaService.name);
  private readonly base: PrismaClient;
  private readonly scoped: PrismaClient;
  private keepAliveTimer: NodeJS.Timeout | null = null;

  constructor(config: ConfigService) {
    this.base = new PrismaClient({
      datasources: { db: { url: withPoolParams(config.getOrThrow<string>('database.url')) } },
      log: config.get('app.environment') === 'production' ? ['warn', 'error'] : ['error', 'warn'],
    });
    this.scoped = this.base.$extends(createTenantScopeExtension()) as PrismaClient;

    return new Proxy(this, {
      get(target, property, receiver) {
        if (property in target) return Reflect.get(target, property, receiver);
        const value = Reflect.get(target.scoped, property);
        return typeof value === 'function' ? value.bind(target.scoped) : value;
      },
    });
  }

  async onModuleInit(): Promise<void> {
    const attempts = 8;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      let timer: NodeJS.Timeout | undefined;
      try {
        await Promise.race([
          this.base.$connect(),
          new Promise<never>((_resolve, reject) => {
            timer = setTimeout(() => reject(new Error('Database connection timed out')), 15_000);
          }),
        ]);
        this.logger.log('TiDB Cloud (MySQL) connected');
        this.startKeepAlive();
        return;
      } catch (error) {
        if (attempt === attempts) throw error;
        this.logger.warn(
          `Database connection attempt ${attempt}/${attempts} failed; retrying in ${attempt * 2}s`,
          error instanceof Error ? error.message : String(error),
        );
        await new Promise((resolve) => setTimeout(resolve, attempt * 2_000));
      } finally {
        if (timer) clearTimeout(timer);
      }
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (this.keepAliveTimer) {
      clearInterval(this.keepAliveTimer);
      this.keepAliveTimer = null;
    }
    await this.base.$disconnect();
  }

  /**
   * TiDB Cloud sometimes closes pooled sockets, and re-opening one is the
   * fragile step (roughly half of new MySQL/TLS handshakes stall from this
   * network). A periodic `SELECT 1` keeps a connection warm so a login does
   * not have to pay that cost. Crucially it must never tear the pool down:
   * disconnecting the shared client would fail requests that are in flight, so
   * a failed probe is simply left for Prisma to evict on the next query.
   */
  private startKeepAlive(): void {
    if (this.keepAliveTimer) return;
    let consecutiveFailures = 0;
    const tick = (): void => {
      void this.scoped
        .$queryRawUnsafe('SELECT 1')
        .then(() => {
          consecutiveFailures = 0;
        })
        .catch((error: unknown) => {
          consecutiveFailures += 1;
          if (consecutiveFailures === 1) {
            this.logger.warn(
              'Database keep-alive probe failed; Prisma will reconnect on the next query',
              error instanceof Error ? error.message : String(error),
            );
          }
        });
    };
    this.keepAliveTimer = setInterval(tick, 15_000);
    // Never keep the Node process alive just for the keep-alive.
    this.keepAliveTimer.unref?.();
    tick();
  }

  /**
   * Runs work in a transaction whose model queries are implicitly scoped to
   * `tenantId`. Pass `elevated` to explicitly bypass scoping (rare; prefer
   * `withElevated` so the intent is visible at the call site).
   */
  async withTenant<T>(
    tenantId: string,
    work: (tx: Prisma.TransactionClient) => Promise<T>,
    elevated = false,
  ): Promise<T> {
    return this.scoped.$transaction(
      async (tx) =>
        runInTenantScope({ tenantId, elevated, tx }, () => work(tx as Prisma.TransactionClient)),
      // TiDB Cloud adds network latency; the 5s Prisma default is too short for
      // startup seeding and the larger tenant dashboard transactions.
      { maxWait: 10_000, timeout: 60_000 },
    );
  }

  /** Trusted internal escape hatch: bypasses tenant scoping, so callers must enforce
   * platform permissions themselves and is responsible for audit logging. */
  async withElevated<T>(
    work: (tx: Prisma.TransactionClient) => Promise<T>,
    options?: { maxWait?: number; timeout?: number; transaction?: boolean },
  ): Promise<T> {
    // Elevated operations never consult tenant ownership (the query extension
    // short-circuits on `elevated`), so single-statement reads/writes gain
    // nothing from BEGIN/COMMIT. On a high-latency link each transaction costs
    // two extra round trips; callers with no multi-write atomicity requirement
    // can opt out and run the statements directly.
    if (options?.transaction === false) {
      return runInTenantScope(
        { tenantId: null, elevated: true, tx: this.scoped },
        () => work(this.scoped as unknown as Prisma.TransactionClient),
      );
    }
    return this.scoped.$transaction(
      async (tx) =>
        runInTenantScope({ tenantId: null, elevated: true, tx }, () => work(tx as Prisma.TransactionClient)),
      { maxWait: options?.maxWait ?? 10_000, timeout: options?.timeout ?? 60_000 },
    );
  }
}
