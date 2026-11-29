import { Logger } from '@nestjs/common';
import { PERMISSION_CATALOGUE } from '@examnexus/shared';
import {
  PERMISSION_SEED_BATCH_SIZE,
  PermissionSeedService,
} from './permission-seed.service';

describe('PermissionSeedService', () => {
  it('upserts the catalogue in bounded statements without a long transaction', async () => {
    const executeRaw = jest.fn().mockResolvedValue(0);
    const withElevated = jest.fn();
    const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);

    try {
      await new PermissionSeedService({ $executeRaw: executeRaw, withElevated } as never).seed();

      expect(withElevated).not.toHaveBeenCalled();
      expect(executeRaw).toHaveBeenCalledTimes(
        Math.ceil(PERMISSION_CATALOGUE.length / PERMISSION_SEED_BATCH_SIZE),
      );
      const strings = executeRaw.mock.calls[0][0] as readonly string[];
      const statement = strings.join('?').replace(/\s+/g, ' ').trim();
      expect(statement).toContain(
        'INSERT INTO permissions (`id`, `key`, description, category) VALUES ?',
      );
      expect(statement).not.toContain('((');
      const firstValues = executeRaw.mock.calls[0][1] as { sql: string; values: unknown[] };
      expect(firstValues.sql).toContain('(?, ?, ?, ?),');
      expect(firstValues.values).toContain(PERMISSION_CATALOGUE[0].key);
      const lastValues = executeRaw.mock.calls[executeRaw.mock.calls.length - 1][1] as {
        values: unknown[];
      };
      expect(lastValues.values).toContain(
        PERMISSION_CATALOGUE[PERMISSION_CATALOGUE.length - 1].key,
      );
      expect(log).toHaveBeenCalledWith(
        `Permission catalogue ready (${PERMISSION_CATALOGUE.length} permissions)`,
      );
    } finally {
      log.mockRestore();
    }
  });
});
