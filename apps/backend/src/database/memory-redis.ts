/**
 * Minimal Redis command surface used by the API. The in-memory implementation
 * below keeps authentication and rate-limit flows usable when Redis is not
 * reachable (for example on a single-replica deployment without REDIS_URL).
 */
export interface RedisCommandClient {
  incr(key: string): Promise<number>;
  expire(key: string, seconds: number): Promise<number>;
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ...args: Array<string | number>): Promise<string | null>;
  getdel(key: string): Promise<string | null>;
  del(key: string): Promise<number>;
  scan(cursor: string, ...args: Array<string | number>): Promise<[string, string[]]>;
  eval(script: string, numKeys: number, ...args: Array<string | number>): Promise<unknown>;
}

interface MemoryEntry {
  value: string;
  expiresAt: number | null;
}

/**
 * Bounded, process-local fallback for the Redis commands this API uses. It is
 * deliberately not a replacement for Redis: counters and one-time tokens are
 * shared across replicas only when Redis is available.
 */
export class MemoryRedis implements RedisCommandClient {
  private readonly entries = new Map<string, MemoryEntry>();
  private readonly maxEntries = 10_000;

  async incr(key: string): Promise<number> {
    const entry = this.live(key);
    const next = (Number.parseInt(entry?.value ?? '0', 10) || 0) + 1;
    this.write(key, String(next), entry?.expiresAt ?? null);
    return next;
  }

  async expire(key: string, seconds: number): Promise<number> {
    const entry = this.live(key);
    if (!entry) return 0;
    entry.expiresAt = Date.now() + Math.max(0, seconds) * 1000;
    return 1;
  }

  async get(key: string): Promise<string | null> {
    return this.live(key)?.value ?? null;
  }

  async set(key: string, value: string, ...args: Array<string | number>): Promise<string | null> {
    let ttlMs: number | null = null;
    let onlyIfAbsent = false;
    let onlyIfExists = false;

    for (let index = 0; index < args.length; index += 1) {
      const option = String(args[index]).toUpperCase();
      if (option === 'EX' || option === 'PX') {
        const amount = Number(args[index + 1]);
        ttlMs = option === 'EX' ? amount * 1000 : amount;
        index += 1;
      } else if (option === 'NX') {
        onlyIfAbsent = true;
      } else if (option === 'XX') {
        onlyIfExists = true;
      }
    }

    const current = this.live(key);
    if (onlyIfAbsent && current) return null;
    if (onlyIfExists && !current) return null;
    this.write(key, value, ttlMs === null ? null : Date.now() + Math.max(0, ttlMs));
    return 'OK';
  }

  async getdel(key: string): Promise<string | null> {
    const value = await this.get(key);
    if (value !== null) this.entries.delete(key);
    return value;
  }

  async del(key: string): Promise<number> {
    const existed = this.live(key) !== undefined;
    this.entries.delete(key);
    return existed ? 1 : 0;
  }

  async scan(_cursor: string, ...args: Array<string | number>): Promise<[string, string[]]> {
    const matchIndex = args.findIndex((argument) => String(argument).toUpperCase() === 'MATCH');
    const pattern = matchIndex >= 0 ? String(args[matchIndex + 1] ?? '*') : '*';
    const matcher = this.globToRegExp(pattern);
    // Returning the whole matching set with a terminal cursor is safe because
    // this fallback is bounded; callers must still handle the terminal cursor.
    return ['0', [...this.entries.keys()].filter((key) => matcher.test(key))];
  }

  async eval(script: string, _numKeys: number, ...args: Array<string | number>): Promise<unknown> {
    const command = script.toUpperCase();
    const key = String(args[0] ?? '');

    // SET key value NX EX ttl -> 1 when newly stored, otherwise 0.
    if (command.includes('"SET"') && command.includes('"NX"') && command.includes('"EX"')) {
      const result = await this.set(key, String(args[1] ?? ''), 'EX', Number(args[2] ?? 0), 'NX');
      return result === 'OK' ? 1 : 0;
    }

    // GET key == value -> DEL key -> 1, otherwise 0.
    if (command.includes('"GET"') && command.includes('"DEL"')) {
      if ((await this.get(key)) !== String(args[1] ?? '')) return 0;
      return this.del(key);
    }

    throw new Error('Unsupported Lua script in memory Redis fallback');
  }

  private live(key: string): MemoryEntry | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt !== null && entry.expiresAt <= Date.now()) {
      this.entries.delete(key);
      return undefined;
    }
    return entry;
  }

  private write(key: string, value: string, expiresAt: number | null): void {
    if (!this.entries.has(key) && this.entries.size >= this.maxEntries) {
      const oldest = this.entries.keys().next();
      if (!oldest.done) this.entries.delete(oldest.value);
    }
    this.entries.set(key, { value, expiresAt });
  }

  private globToRegExp(pattern: string): RegExp {
    const escaped = pattern.split('*').map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    return new RegExp(`^${escaped.join('.*')}$`);
  }
}
