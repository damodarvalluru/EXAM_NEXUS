import { hasExplicitResultDisplaySetting } from './result-config';
import { BadRequestException } from '@nestjs/common';
import { ExaminationsService } from './examinations.service';

describe('mandatory organisation result display setting', () => {
  it('requires an explicitly persisted immediate-score choice', () => {
    expect(hasExplicitResultDisplaySetting(null)).toBe(false);
    expect(hasExplicitResultDisplaySetting({})).toBe(false);
    expect(hasExplicitResultDisplaySetting({ showResultImmediately: 'false' })).toBe(false);
    expect(hasExplicitResultDisplaySetting({ showResultImmediately: false })).toBe(true);
    expect(hasExplicitResultDisplaySetting({ showResultImmediately: true })).toBe(true);
  });

  it('prevents exam publication until the organisation has saved the immediate-score choice', async () => {
    const tx = {
      examination: {
        findUnique: jest.fn().mockResolvedValue({ id: 'exam-1', status: 'DRAFT' }),
      },
      organisation: {
        findUnique: jest.fn().mockResolvedValue({ resultDisplayConfig: null }),
      },
    };
    const prisma = {
      withTenant: jest.fn(async (_tenantId: string, work: (client: unknown) => Promise<unknown>) => work(tx)),
    };
    const examinations = new ExaminationsService(prisma as never, {} as never, {} as never);

    await expect(examinations.publish('tenant-1', 'exam-1', null, {} as never))
      .rejects.toBeInstanceOf(BadRequestException);
    expect(tx.organisation.findUnique).toHaveBeenCalledWith({
      where: { id: 'tenant-1' },
      select: { resultDisplayConfig: true },
    });
  });
});
