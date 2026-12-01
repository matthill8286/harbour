/**
 * Status times measured from real history in PostgreSQL. Skipped unless
 * TEST_DATABASE_URL names a scratch database that already has the schema.
 */
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';
import { PredictionService } from './prediction.service';
import { WorkflowRoutesService } from './workflow-routes.service';

const url = process.env.TEST_DATABASE_URL;
const describeWithDatabase = url ? describe : describe.skip;
const DAY = 86_400_000;

describeWithDatabase('predictions against PostgreSQL', () => {
  let prisma: PrismaClient;
  let workflows: WorkflowRoutesService;
  const now = new Date('2026-12-01T09:00:00Z');

  beforeAll(() => {
    prisma = new PrismaClient({ datasources: { db: { url } } });
    workflows = new WorkflowRoutesService(
      prisma as PrismaService,
      new AuditService(prisma as PrismaService),
    );
  });
  afterAll(() => prisma?.$disconnect());

  /** A workspace on the seeded route. */
  async function workspace() {
    const id = randomUUID();
    await prisma.organisation.create({ data: { id, name: id, slug: id } });
    const route = await workflows.ensureDefault(id);
    const customer = await prisma.customer.create({
      data: { organisationId: id, firstName: 'A', lastName: 'B' },
    });
    let count = 0;
    /** A job that reached each status after the given number of days at the one before. */
    async function job(
      status: string,
      daysAtEach: number[],
      statuses = ['NEW', 'CONFIRMED', 'READY_FOR_COLLECTION'],
    ) {
      const vehicle = await prisma.vehicle.create({
        data: { organisationId: id },
      });
      let at = now.getTime() - 60 * DAY;
      const created = await prisma.importJob.create({
        data: {
          organisationId: id,
          reference: `P-${count++}`,
          customerId: customer.id,
          vehicleId: vehicle.id,
          routeId: route.id,
          status,
          createdAt: new Date(at),
        },
      });
      for (const [index, toStatus] of statuses.entries()) {
        await prisma.jobStatusHistory.create({
          data: {
            organisationId: id,
            importJobId: created.id,
            fromStatus: statuses[index - 1] ?? null,
            toStatus,
            createdAt: new Date(at),
          },
        });
        at += (daysAtEach[index] ?? 0) * DAY;
      }
      return created;
    }
    return { id, route, job };
  }

  it('measures the quick, typical and slow time at each status a job has left', async () => {
    const a = await workspace();
    // Days at NEW: 1, 2, 3, 4 and 10. Days at CONFIRMED: 2 each.
    for (const days of [1, 2, 3, 4, 10]) {
      await a.job('READY_FOR_COLLECTION', [days, 2]);
    }
    // A cancelled job is left out, however long it sat.
    await a.job('CANCELLED', [50, 50]);
    const measured = await new PredictionService(
      prisma as PrismaService,
    ).measured(a.id, a.route.id);
    expect(measured.NEW).toEqual({ samples: 5, quick: 2, typical: 3, slow: 4 });
    expect(measured.CONFIRMED).toMatchObject({ samples: 5, typical: 2 });
    // No job has left READY_FOR_COLLECTION, so there is nothing to measure.
    expect(measured.READY_FOR_COLLECTION).toBeUndefined();
  });

  it("predicts from a workspace's own history, and never from another's", async () => {
    const [a, b] = [await workspace(), await workspace()];
    for (const days of [1, 2, 3, 4, 10]) {
      await a.job('READY_FOR_COLLECTION', [days, 2]);
    }
    const open = await a.job('NEW', [], ['NEW']);
    const other = await b.job('NEW', [], ['NEW']);
    const service = new PredictionService(prisma as PrismaService);
    const routes = new Map([
      [a.route.id, a.route],
      [b.route.id, b.route],
    ]);

    const mine = await service.forJobs(
      a.id,
      [open, other],
      routes,
      new Set(),
      now,
    );
    // B's job is not A's to predict: its history is not read through A.
    const theirs = await service.forJobs(b.id, [other], routes, new Set(), now);
    const [withHistory, without] = [mine.get(open.id)!, theirs.get(other.id)!];

    // Both are estimates, because later statuses have no history in either.
    expect(withHistory.estimate).toBe(true);
    expect(without.estimate).toBe(true);
    // The job has sat at NEW for 60 days. A's history says CONFIRMED takes 2
    // days where the platform says 2, so the dates agree here, and B's
    // workspace has measured nothing at all.
    expect(await service.measured(b.id, b.route.id)).toEqual({});
    expect(withHistory.date.getTime()).toBeGreaterThan(now.getTime());
    expect(mine.get(other.id)!.date).toEqual(without.date);
  });

  it('keeps what it measured for ten minutes', async () => {
    const a = await workspace();
    const service = new PredictionService(prisma as PrismaService);
    const first = await service.measured(a.id, a.route.id, 0);
    for (const days of [1, 2, 3, 4, 5]) {
      await a.job('READY_FOR_COLLECTION', [days, 2]);
    }
    expect(await service.measured(a.id, a.route.id, 9 * 60_000)).toBe(first);
    expect(
      (await service.measured(a.id, a.route.id, 11 * 60_000)).NEW,
    ).toMatchObject({ samples: 5, typical: 3 });
  });
});
