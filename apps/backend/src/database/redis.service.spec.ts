import { MemoryRedis, type RedisCommandClient } from './memory-redis';
import { createResilientRedisClient } from './redis.service';

describe('createResilientRedisClient', () => {
  it('keeps commands working when Redis is unreachable', async () => {
    const offline = new Error('connection refused');
    const remote = {
      incr: jest.fn().mockRejectedValue(offline),
      expire: jest.fn().mockRejectedValue(offline),
      get: jest.fn().mockRejectedValue(offline),
      del: jest.fn().mockRejectedValue(offline),
    } as unknown as RedisCommandClient;
    const onFallback = jest.fn();
    const client = createResilientRedisClient(remote, new MemoryRedis(), onFallback);

    expect(await client.incr('failures:admin-login:ip')).toBe(1);
    expect(await client.expire('failures:admin-login:ip', 900)).toBe(1);
    expect(await client.get('failures:admin-login:ip')).toBe('1');
    expect(await client.del('failures:admin-login:ip')).toBe(1);
    expect(onFallback).toHaveBeenCalled();
  });

  it('uses Redis directly while it is available', async () => {
    const remote = {
      incr: jest.fn().mockResolvedValue(7),
    } as unknown as RedisCommandClient;
    const onFallback = jest.fn();
    const client = createResilientRedisClient(remote, new MemoryRedis(), onFallback);

    expect(await client.incr('ratelimit:login:user')).toBe(7);
    expect(remote.incr).toHaveBeenCalledWith('ratelimit:login:user');
    expect(onFallback).not.toHaveBeenCalled();
  });
});
