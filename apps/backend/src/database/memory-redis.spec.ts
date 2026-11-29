import { MemoryRedis } from './memory-redis';

describe('MemoryRedis', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('increments counters and expires them after the window', async () => {
    const redis = new MemoryRedis();

    expect(await redis.incr('ratelimit:admin-login:1')).toBe(1);
    await redis.expire('ratelimit:admin-login:1', 300);
    expect(await redis.incr('ratelimit:admin-login:1')).toBe(2);

    jest.advanceTimersByTime(300_001);

    expect(await redis.get('ratelimit:admin-login:1')).toBeNull();
    expect(await redis.incr('ratelimit:admin-login:1')).toBe(1);
  });

  it('honours SET NX and atomically reads and deletes values', async () => {
    const redis = new MemoryRedis();

    expect(await redis.set('refreshused:hash', 'family', 'EX', 60, 'NX')).toBe('OK');
    expect(await redis.set('refreshused:hash', 'other', 'EX', 60, 'NX')).toBeNull();
    expect(await redis.getdel('refreshused:hash')).toBe('family');
    expect(await redis.getdel('refreshused:hash')).toBeNull();
  });

  it('scans keys with the failures prefix', async () => {
    const redis = new MemoryRedis();
    await redis.set('failures:login:user-1', '1');
    await redis.set('failures:mfa:user-1', '2');
    await redis.set('ratelimit:login:user-1', '3');

    const [cursor, keys] = await redis.scan('0', 'MATCH', 'failures:*', 'COUNT', 250);

    expect(cursor).toBe('0');
    expect(keys.sort()).toEqual(['failures:login:user-1', 'failures:mfa:user-1']);
  });

  it('supports the nonce and lock release Lua scripts', async () => {
    const redis = new MemoryRedis();
    const nonceScript =
      'if redis.call("SET", KEYS[1], ARGV[1], "NX", "EX", ARGV[2]) then return 1 else return 0 end';
    const releaseScript =
      'if redis.call("GET", KEYS[1]) == ARGV[1] then return redis.call("DEL", KEYS[1]) else return 0 end';

    expect(await redis.eval(nonceScript, 1, 'webhook:nonce:1', 'timestamp', '120')).toBe(1);
    expect(await redis.eval(nonceScript, 1, 'webhook:nonce:1', 'timestamp', '120')).toBe(0);
    expect(await redis.eval(releaseScript, 1, 'webhook:nonce:1', 'timestamp')).toBe(1);
    expect(await redis.get('webhook:nonce:1')).toBeNull();
  });
});
