import { __clearTrustCache, replyTimeLabel, vendorTrust } from './vendor-trust';

describe('vendor trust', () => {
  beforeEach(() => __clearTrustCache());

  it('labels reply times', () => {
    expect(replyTimeLabel(null)).toBeNull();
    expect(replyTimeLabel(12)).toBe('within an hour');
    expect(replyTimeLabel(180)).toBe('within a few hours');
    expect(replyTimeLabel(900)).toBe('within a day');
    expect(replyTimeLabel(5000)).toBe('within a few days');
  });

  it('shows reply time only from 3 answered chats', async () => {
    const prisma: any = { $queryRaw: jest.fn().mockResolvedValue([{ asked: 4, answered: 2, median: 30 }]) };
    expect(await vendorTrust(prisma, 'v1', null)).toEqual({ id_verified: false, reply_minutes: null, reply_rate: null, reply_time_label: null });
    __clearTrustCache();
    prisma.$queryRaw.mockResolvedValue([{ asked: 4, answered: 3, median: 42.4 }]);
    expect(await vendorTrust(prisma, 'v1', new Date())).toEqual({ id_verified: true, reply_minutes: 42, reply_rate: 0.75, reply_time_label: 'within an hour' });
  });

  it('caches per vendor and survives a failed query', async () => {
    const prisma: any = { $queryRaw: jest.fn().mockResolvedValue([{ asked: 3, answered: 3, median: 10 }]) };
    await vendorTrust(prisma, 'v1', null);
    await vendorTrust(prisma, 'v1', null);
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
    prisma.$queryRaw.mockRejectedValue(new Error('db down'));
    expect((await vendorTrust(prisma, 'v2', null)).reply_time_label).toBeNull();
  });
});
