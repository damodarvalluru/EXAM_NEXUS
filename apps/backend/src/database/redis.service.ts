import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';
import { MemoryRedis, type RedisCommandClient } from './memory-redis';

/** Runs Redis commands against Redis, falling back to a bounded local store. */
export function createResilientRedisClient(
  remote: RedisCommandClient,
  fallback: RedisCommandClient,
  onFallback: () => void,
): RedisCommandClient {
  const run = async <T>(remoteCall: () => Promise<T>, fallbackCall: () => Promise<T> | T): Promise<T> => {
    try {
      return await remoteCall();
    } catch (error) {
      onFallback();
      return await fallbackCall();
    }
  };

  return {
    incr: (key) => run(() => remote.incr(key), () => fallback.incr(key)),
    expire: (key, seconds) => run(() => remote.expire(key, seconds), () => fallback.expire(key, seconds)),
    get: (key) => run(() => remote.get(key), () => fallback.get(key)),
    set: (key, value, ...args) => run(() => remote.set(key, value, ...args), () => fallback.set(key, value, ...args)),
    getdel: (key) => run(() => remote.getdel(key), () => fallback.getdel(key)),
    del: (key) => run(() => remote.del(key), () => fallback.del(key)),
    scan: (cursor, ...args) => run(() => remote.scan(cursor, ...args), () => fallback.scan(cursor, ...args)),
    eval: (script, numKeys, ...args) =>
      run(() => remote.eval(script, numKeys, ...args), () => fallback.eval(script, numKeys, ...args)),
  };
}

@Injectable()
export class RedisService implements OnModuleDestroy {
  readonly client: RedisCommandClient;
  private readonly remote: Redis;
  private readonly fallback = new MemoryRedis();
  private readonly logger = new Logger(RedisService.name);
  private fallbackActive = false;

  constructor(config: ConfigService) {
    this.remote = new Redis(config.getOrThrow<string>('redis.url'), {
      lazyConnect: false,
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
      connectTimeout: 2000,
    });
    this.remote.on('error', (error: Error) => this.logger.warn(`Redis error: ${error.message}`));
    this.remote.on('ready', () => {
      if (this.fallbackActive) {
        this.logger.log('Redis reconnected; resuming shared Redis state');
        this.fallbackActive = false;
      }
    });
    this.client = createResilientRedisClient(
      this.remote as unknown as RedisCommandClient,
      this.fallback,
      () => this.activateFallback(),
    );
  }

  /** True when commands are currently served by the process-local fallback. */
  isMemoryFallback(): boolean {
    return this.fallbackActive;
  }

  async ping(): Promise<string> {
    try {
      const pong = await this.remote.ping();
      this.fallbackActive = false;
      return pong;
    } catch {
      this.activateFallback();
      return 'PONG_MEMORY';
    }
  }

  async onModuleDestroy(): Promise<void> {
    try {
      await this.remote.quit();
    } catch {
      this.remote.disconnect();
    }
  }

  private activateFallback(): void {
    if (this.fallbackActive) return;
    this.fallbackActive = true;
    this.logger.warn('Redis unavailable; using an in-process fallback for short-lived auth state');
  }
}
