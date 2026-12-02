/**
 * The demo tracker timer against a real PostgreSQL database. Skipped unless TEST_DATABASE_URL
 * names a scratch database that already has the schema:
 *
 *   DATABASE_URL=<scratch url> pnpm run db:deploy
 *   TEST_DATABASE_URL=<scratch url> pnpm exec jest demo-trackers.db
 *
 * Each test makes its own workspace and only moves the trackers in it.
 */
import { randomUUID } from 'node:crypto';
import { GpsProviderService } from '../integrations/gps-provider.service';
import { PrismaService } from '../prisma/prisma.service';
import { TrackingService } from './tracking.service';

const url = process.env.TEST_DATABASE_URL;
const describeWithDatabase = url ? describe : describe.skip;

const STATUS = 'IN_TRANSIT_TO_GREECE';
const NOW = new Date('2030-03-01T12:00:00.000Z');

describeWithDatabase('Demo trackers against PostgreSQL', () => {
  let prisma: PrismaService;
  const gps = new GpsProviderService();

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    prisma = new PrismaService();
    await prisma.$connect();
  });

  afterAll(async () => {
    await prisma?.$disconnect();
  });

  const tracking = () => new TrackingService(prisma, gps, {} as never);

  /** A workspace with one job on the road to Greece, tracked by a unit of `provider`. */
  async function trackedJob(
    provider: string,
    at: { latitude: number; longitude: number },
    status = STATUS,
  ) {
    const id = randomUUID();
    await prisma.organisation.create({ data: { id, name: id, slug: id } });
    const customer = await prisma.customer.create({
      data: { organisationId: id, firstName: 'Test', lastName: 'Customer' },
    });
    const vehicle = await prisma.vehicle.create({
      data: { organisationId: id },
    });
    const job = await prisma.importJob.create({
      data: {
        organisationId: id,
        customerId: customer.id,
        vehicleId: vehicle.id,
        reference: 'R-1',
        status,
      },
    });
    const tracker = await prisma.tracker.create({
      data: {
        organisationId: id,
        serialNumber: id,
        provider,
        status: 'ASSIGNED',
        batteryLevel: 82,
        lastSeenAt: new Date(NOW.getTime() - 3 * 60 * 60 * 1000),
      },
    });
    await prisma.trackerAssignment.create({
      data: {
        organisationId: id,
        trackerId: tracker.id,
        vehicleId: vehicle.id,
        importJobId: job.id,
      },
    });
    await prisma.locationEvent.create({
      data: {
        organisationId: id,
        trackerId: tracker.id,
        vehicleId: vehicle.id,
        importJobId: job.id,
        latitude: at.latitude,
        longitude: at.longitude,
        heading: 120,
        recordedAt: new Date(NOW.getTime() - 3 * 60 * 60 * 1000),
      },
    });
    const events = () =>
      prisma.locationEvent.findMany({
        where: { importJobId: job.id },
        orderBy: { recordedAt: 'asc' },
      });
    return { id, tracker, events };
  }

  it('moves a demo car one step along the corridor and marks the tracker as seen now', async () => {
    const { id, tracker, events } = await trackedJob('demo', gps.route[10]);
    expect(await tracking().reportDemoTrackers(NOW, id)).toBe(1);
    const trail = await events();
    expect(trail).toHaveLength(2);
    expect(trail[1].recordedAt.toISOString()).toBe(NOW.toISOString());
    expect(Number(trail[1].latitude)).toBeCloseTo(gps.route[11].latitude, 5);
    const after = await prisma.tracker.findUniqueOrThrow({
      where: { id: tracker.id },
    });
    expect(after.lastSeenAt?.toISOString()).toBe(NOW.toISOString());
    expect(after.batteryLevel).toBe(82);
  });

  it('reports from where a demo car is parked once it has reached its stage', async () => {
    const parked = gps.anchorForStatus(STATUS);
    const { id, events } = await trackedJob('demo', parked);
    expect(await tracking().reportDemoTrackers(NOW, id)).toBe(1);
    const trail = await events();
    expect(trail).toHaveLength(2);
    expect(Number(trail[1].latitude)).toBeCloseTo(parked.latitude, 5);
    expect(Number(trail[1].longitude)).toBeCloseTo(parked.longitude, 5);
    expect(Number(trail[1].speed)).toBe(0);
  });

  it('never moves a generic simulated tracker or a real unit', async () => {
    for (const provider of ['generic', 'flespi']) {
      const { id, events } = await trackedJob(provider, gps.route[10]);
      expect(await tracking().reportDemoTrackers(NOW, id)).toBe(0);
      expect(await events()).toHaveLength(1);
    }
  });

  it('leaves a demo car alone once its job is closed', async () => {
    const { id, events } = await trackedJob('demo', gps.route[10], 'COMPLETED');
    expect(await tracking().reportDemoTrackers(NOW, id)).toBe(0);
    expect(await events()).toHaveLength(1);
  });
});
