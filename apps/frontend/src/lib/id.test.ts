import { describe, expect, it } from 'vitest';
import { randomId } from './id';

describe('randomId', () => {
  it('generates unique identifiers', () => {
    const ids = new Set(Array.from({ length: 100 }, () => randomId()));
    expect(ids.size).toBe(100);
  });
});
