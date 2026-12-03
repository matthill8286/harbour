/**
 * The counts reported for billing, against a real PostgreSQL database. Skipped
 * unless TEST_DATABASE_URL names a scratch database that already has the schema.
 */
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import type { UsageDue } from './licence';
import { UsageReportService } from './usage-report.service';

const url = process.env.TEST_DATABASE_URL;
const describeWithDatabase = url ? describe : describe.skip;

describeWithDatabase('the usage reported for billing', () => {
  let prisma: PrismaClient;
  let organisationId: string;
  let vehicleId: string;
  let due: UsageDue[] = [];
  const recordUsage = jest.fn<Promise<void>, [UsageDue, number]>(() =>
    Promise.resolve(),
  );
  const report = () =>
    new UsageReportService(
      prisma as never,
      {
        enabled: true,
        usageDue: () => Promise.resolve(due),
        recordUsage,
      } as never,
    ).report();
  const month = (extra: string, from = '2026-12-01T00:00:00.000Z') => ({
    tenant: organisationId,
    extra,
    month: '2026-12',
    from,
    to: '2027-01-01T00:00:00.000Z',
  });

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url } } });
    const slug = `usage-${randomUUID()}`;
    organisationId = (
      await prisma.organisation.create({ data: { name: slug, slug } })
    ).id;
    const customer = await prisma.customer.create({
      data: { organisationId, firstName: 'A', lastName: 'B' },
    });
    vehicleId = (
      await prisma.vehicle.create({
        data: { organisationId, make: 'Ford', model: 'Focus' },
      })
    ).id;
    for (const [i, day] of ['2026-11-30', '2026-12-02', '2026-12-20'].entries())
      await prisma.importJob.create({
        data: {
          organisationId,
          customerId: customer.id,
          vehicleId,
          reference: `U-${i}`,
          createdAt: new Date(`${day}T12:00:00Z`),
        },
      });
    // What the Workspace page shows, with a job that was deleted since.
    await prisma.usageRecord.create({
      data: {
        organisationId,
        metric: 'IMPORT_JOBS',
        periodStart: new Date('2026-12-01T00:00:00Z'),
        quantity: 3,
      },
    });
  });
  beforeEach(() => recordUsage.mockClear());
  afterAll(async () => {
    await prisma?.importJob.deleteMany({ where: { organisationId } });
    await prisma?.organisation.delete({ where: { id: organisationId } });
    await prisma?.$disconnect();
  });

  it("reports the Workspace page's jobs for a whole month, and only the jobs since billing began for a part of one", async () => {
    due = [month('extra-job'), month('extra-job', '2026-12-10T09:00:00.000Z')];
    await expect(report()).resolves.toEqual({ reported: 2, failed: 0 });
    expect(recordUsage.mock.calls.map((c) => c[1])).toEqual([3, 1]);
  });

  it('counts each confirmed real tracker that was fitted in the month once', async () => {
    const fit = async (
      provider: string,
      confirmed: boolean,
      stays: [string, string | null][],
    ) => {
      const tracker = await prisma.tracker.create({
        data: {
          organisationId,
          serialNumber: randomUUID(),
          provider,
          ownershipConfirmedAt: confirmed ? new Date('2026-11-01') : null,
        },
      });
      for (const [assignedAt, removedAt] of stays)
        await prisma.trackerAssignment.create({
          data: {
            organisationId,
            trackerId: tracker.id,
            vehicleId,
            assignedAt: new Date(assignedAt),
            removedAt: removedAt ? new Date(removedAt) : null,
          },
        });
    };
    // Counted: on two cars in December, and fitted since November.
    await fit('flespi', true, [
      ['2026-12-03', '2026-12-05'],
      ['2026-12-06', '2026-12-08'],
    ]);
    await fit('flespi', true, [['2026-11-03', null]]);
    // Not counted: off before December, on after it, never fitted, simulated, unconfirmed.
    await fit('flespi', true, [['2026-11-03', '2026-11-20']]);
    await fit('flespi', true, [['2027-01-02', null]]);
    await fit('flespi', true, []);
    await fit('demo', true, [['2026-12-03', null]]);
    await fit('flespi', false, [['2026-12-03', null]]);
    due = [month('tracker'), month('tracker', '2026-12-07T12:00:00.000Z')];
    await report();
    expect(recordUsage.mock.calls.map((c) => c[1])).toEqual([2, 2]);
    due = [month('tracker', '2026-12-09T00:00:00.000Z')];
    await report();
    expect(recordUsage).toHaveBeenLastCalledWith(due[0], 1);
  });

  it('leaves alone what it does not know, and carries on after a failure', async () => {
    recordUsage.mockRejectedValueOnce(new Error('connection refused'));
    due = [
      month('something-new'),
      { ...month('tracker'), tenant: 'not-a-workspace' },
      month('extra-job'),
      month('tracker'),
    ];
    await expect(report()).resolves.toEqual({ reported: 1, failed: 1 });
    expect(recordUsage).toHaveBeenCalledTimes(2);
  });
});
