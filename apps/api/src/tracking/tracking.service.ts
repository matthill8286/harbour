import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { LocationEvent, Prisma, Tracker } from '@prisma/client';
import {
  bearingDegrees,
  journeyStatusesForJob,
  parseRouteWaypoints,
  TERMINAL_STATUSES,
  type JobStatus,
  type LocationPoint,
  trackerSignal,
  UK_CYPRUS_ROUTE_KEY,
} from '@vip/shared';
import { PrismaService } from '../prisma/prisma.service';
import { lockedTransaction, trackerLock } from '../prisma/locked-transaction';
import { GpsProviderService } from '../integrations/gps-provider.service';
import {
  DEMO_GPS_PROVIDER,
  isSimulatedGpsProvider,
} from '../integrations/gps-providers';
import { DEMO_WORKSPACE_SLUGS } from '../integrations/sample-data';
import { MapsService } from '../integrations/maps.service';
import { plannedRouteForJob } from '../routes/planned-route';
import { latestPositions } from './latest-positions';
import type { AuthUser } from '../auth/auth.types';

const trackingJobInclude = {
  customer: { select: { firstName: true, lastName: true } },
  vehicle: { select: { make: true, model: true, ukRegistration: true } },
  routeTemplate: true,
  trackerAssignments: {
    where: { removedAt: null },
    include: { tracker: true },
    take: 1,
  },
} as const;

const latestTrail = (take: number) =>
  ({
    where: { isDuplicate: false },
    orderBy: { recordedAt: 'desc' },
    take,
  }) as const;

const LIVE_TRAIL_POINTS = 80;
const PING_GAP_MS = 5 * 60 * 1000;

type Tx = Prisma.TransactionClient;

@Injectable()
export class TrackingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly gps: GpsProviderService,
    private readonly maps: MapsService,
  ) {}

  /**
   * Every open job with where it is now. It carries no trails: `liveTrail`
   * sends the one the screen has selected. Corridors are sent once each, and a
   * vehicle says how far along its own it is.
   */
  async live(user: AuthUser) {
    const jobs = await this.prisma.importJob.findMany({
      where: {
        organisationId: user.organisationId,
        status: { notIn: ['COMPLETED', 'CANCELLED'] },
      },
      select: {
        id: true,
        reference: true,
        status: true,
        routeId: true,
        routeTemplateId: true,
        customer: trackingJobInclude.customer,
        vehicle: trackingJobInclude.vehicle,
        trackerAssignments: trackingJobInclude.trackerAssignments,
      },
      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
    });
    const templateIds = [
      ...new Set(
        jobs.flatMap((job) =>
          job.routeTemplateId ? [job.routeTemplateId] : [],
        ),
      ),
    ];
    const [templates, positions] = await Promise.all([
      templateIds.length
        ? this.prisma.routeTemplate.findMany({
            where: { id: { in: templateIds } },
            select: { id: true, waypoints: true },
          })
        : [],
      latestPositions(
        this.prisma,
        user.organisationId,
        jobs.map((job) => job.id),
      ),
    ]);
    const corridors = Object.fromEntries(
      templates.map((template) => [
        template.id,
        parseRouteWaypoints(template.waypoints),
      ]),
    );
    return {
      map: this.maps.getConfig(),
      corridors,
      vehicles: jobs.map((job) => {
        const ping = positions.get(job.id);
        const current = ping ? this.serializePoint(ping) : null;
        const corridor = job.routeTemplateId
          ? (corridors[job.routeTemplateId] ?? [])
          : [];
        // What is left of a corridor is always its tail.
        const ahead = plannedRouteForJob({
          status: job.status,
          current,
          waypoints: corridor,
        }).length;
        return {
          importJobId: job.id,
          reference: job.reference,
          status: job.status,
          routeId: job.routeId,
          customer: job.customer,
          vehicle: job.vehicle,
          current,
          corridor: ahead
            ? { id: job.routeTemplateId!, from: corridor.length - ahead }
            : null,
          tracker: this.assignedTracker(job.trackerAssignments[0]),
        };
      }),
    };
  }

  /** The recent trail of the vehicle selected on the live screen. */
  async liveTrail(user: AuthUser, jobId: string) {
    const job = await this.prisma.importJob.findFirst({
      where: { id: jobId, organisationId: user.organisationId },
      select: { id: true },
    });
    if (!job) {
      throw new NotFoundException('Import job not found');
    }
    const newest = await this.prisma.locationEvent.findMany({
      ...latestTrail(LIVE_TRAIL_POINTS),
      where: {
        importJobId: job.id,
        organisationId: user.organisationId,
        isDuplicate: false,
      },
    });
    return {
      trail: newest.reverse().map((event) => this.serializePoint(event)),
    };
  }

  /**
   * What a public tracking page may show of a job: a coarse position and trail,
   * the corridor ahead and whether the unit is reporting. Positions are rounded
   * to two decimal places, about a kilometre, so the page never shows where the
   * vehicle stands to the street. Nothing names the customer or the tracker.
   */
  async forPublic(organisationId: string, jobId: string) {
    const job = await this.prisma.importJob.findFirst({
      where: { id: jobId, organisationId },
      include: { ...trackingJobInclude, locationEvents: latestTrail(300) },
    });
    if (!job) throw new NotFoundException('Import job not found');
    const tracking = this.toVehicleTracking(job, false);
    const round = (value: number) => Math.round(value * 100) / 100;
    const coarse = (point: { latitude: number; longitude: number }) => ({
      latitude: round(point.latitude),
      longitude: round(point.longitude),
    });
    const at = (point: {
      latitude: number;
      longitude: number;
      recordedAt: string;
    }) => ({
      ...coarse(point),
      recordedAt: point.recordedAt,
    });
    return {
      map: this.maps.getConfig(),
      current: tracking.current ? at(tracking.current) : null,
      trail: tracking.trail.map(at),
      // The corridor ahead can start at the vehicle's own position, so it is rounded too.
      plannedRoute: tracking.plannedRoute.map(coarse),
      live: tracking.signal?.state === 'LIVE',
    };
  }

  async forJob(user: AuthUser, jobId: string, customerView = false) {
    if (customerView && user.customerId == null) {
      throw new ForbiddenException(
        'No customer profile linked to this account',
      );
    }
    const job = await this.prisma.importJob.findFirst({
      where: {
        id: jobId,
        organisationId: user.organisationId,
        ...(customerView ? { customerId: user.customerId ?? undefined } : {}),
      },
      include: {
        ...trackingJobInclude,
        locationEvents: latestTrail(300),
      },
    });
    if (!job) {
      throw new NotFoundException('Import job not found');
    }
    const tracking = this.toVehicleTracking(job, !customerView);
    if (customerView) {
      return { map: this.maps.getConfig(), ...tracking };
    }
    const [availableTrackers, pendingRemovals] = await Promise.all([
      this.prisma.tracker.findMany({
        where: {
          organisationId: user.organisationId,
          status: { in: ['AVAILABLE', 'OFFLINE'] },
        },
        orderBy: { serialNumber: 'asc' },
      }),
      // Units that came off this job and are not yet confirmed as taken out.
      this.prisma.trackerAssignment.findMany({
        where: {
          organisationId: user.organisationId,
          importJobId: job.id,
          removedAt: { not: null },
          removalRequired: true,
          removalConfirmedAt: null,
        },
        select: {
          id: true,
          removedAt: true,
          tracker: { select: { serialNumber: true, powerSource: true } },
        },
        orderBy: { removedAt: 'asc' },
      }),
    ]);
    return {
      map: this.maps.getConfig(),
      ...tracking,
      pendingRemovals: pendingRemovals.map((item) => ({
        assignmentId: item.id,
        removedAt: item.removedAt,
        serialNumber: item.tracker.serialNumber,
        powerSource: item.tracker.powerSource,
      })),
      availableTrackers: availableTrackers.map((tracker) => ({
        id: tracker.id,
        serialNumber: tracker.serialNumber,
        provider: tracker.provider,
        status: tracker.status,
        batteryLevel: tracker.batteryLevel,
        powerSource: tracker.powerSource,
        fittedBy: tracker.fittedBy,
        ownerPermissionHeld: tracker.ownerPermissionHeld,
      })),
    };
  }

  /** The explicit "Advance GPS" action on a simulated tracker. */
  async advance(user: AuthUser, jobId: string) {
    // The lock stops two requests, or a reassignment, running alongside.
    return lockedTransaction(
      this.prisma,
      trackerLock(user.organisationId),
      async (tx) => {
        const job = await tx.importJob.findFirst({
          where: { id: jobId, organisationId: user.organisationId },
          include: {
            trackerAssignments: {
              where: { removedAt: null },
              include: { tracker: true },
              take: 1,
            },
          },
        });
        if (!job) {
          throw new NotFoundException('Import job not found');
        }
        const assignment = job.trackerAssignments[0];
        if (!assignment) {
          throw new NotFoundException('No tracker assigned to this job');
        }
        if (!isSimulatedGpsProvider(assignment.tracker.provider)) {
          throw new BadRequestException(
            'Live GPS units cannot use demo Advance GPS',
          );
        }
        const last = await this.latestPing(tx, { importJobId: job.id });
        const lastPoint = last ? this.coordinates(last) : null;
        if (
          this.gps.pointsTowardAnchor(job.status as JobStatus, lastPoint)
            .length === 0
        ) {
          if (!last) {
            throw new BadRequestException('No GPS position to advance');
          }
          return this.serializePoint(last);
        }
        const next = this.gps.nextPoint(lastPoint);
        // Append after the latest trail ping. Wall-clock "now" can fall in the
        // middle of a seeded historical journey and close the polyline on itself.
        const after = await this.latestTime(tx, assignment.trackerId, last);
        const recordedAt = after
          ? new Date(after.getTime() + PING_GAP_MS)
          : new Date();
        const event = await tx.locationEvent.create({
          data: {
            organisationId: user.organisationId,
            trackerId: assignment.trackerId,
            vehicleId: job.vehicleId,
            importJobId: job.id,
            latitude: next.latitude,
            longitude: next.longitude,
            accuracy: next.accuracy,
            speed: next.speed,
            heading: next.heading,
            recordedAt,
          },
        });
        await tx.tracker.update({
          where: { id: assignment.trackerId },
          data: {
            lastSeenAt: event.recordedAt,
            status: 'ASSIGNED',
            batteryLevel: Math.max(
              12,
              (assignment.tracker.batteryLevel ?? 80) - 1,
            ),
          },
        });
        return this.serializePoint(event);
      },
    );
  }

  /**
   * Has each demo tracker report once, so a demo's public tracking link stays live. The car takes
   * one step along the corridor towards the place its job's stage names, and once it is there it
   * reports from where it is parked. Only trackers whose provider is 'demo' are touched, and only
   * while their job is open. `organisationId` limits it to one workspace. Returns how many
   * trackers reported.
   */
  async reportDemoTrackers(now = new Date(), organisationId?: string) {
    const assignments = await this.prisma.trackerAssignment.findMany({
      where: {
        removedAt: null,
        ...(organisationId ? { organisationId } : {}),
        tracker: { provider: DEMO_GPS_PROVIDER },
        importJob: { status: { notIn: [...TERMINAL_STATUSES] } },
      },
      select: {
        organisationId: true,
        trackerId: true,
        vehicleId: true,
        importJobId: true,
        importJob: { select: { status: true } },
      },
    });
    let reported = 0;
    for (const assignment of assignments) {
      const { importJobId, importJob } = assignment;
      if (!importJobId || !importJob) continue;
      const done = await lockedTransaction(
        this.prisma,
        trackerLock(assignment.organisationId),
        async (tx) => {
          const last = await this.latestPing(tx, { importJobId });
          const lastPoint = last ? this.coordinates(last) : null;
          const moving =
            this.gps.pointsTowardAnchor(
              importJob.status as JobStatus,
              lastPoint,
            ).length > 0;
          if (!moving && !last) return false;
          const step = moving ? this.gps.nextPoint(lastPoint) : null;
          const after = await this.latestTime(tx, assignment.trackerId, last);
          // Now, unless an earlier report is already at or after now.
          const recordedAt =
            after && after.getTime() >= now.getTime()
              ? new Date(after.getTime() + 1000)
              : now;
          await tx.locationEvent.create({
            data: {
              organisationId: assignment.organisationId,
              trackerId: assignment.trackerId,
              vehicleId: assignment.vehicleId,
              importJobId,
              ...(step
                ? {
                    latitude: step.latitude,
                    longitude: step.longitude,
                    accuracy: step.accuracy,
                    speed: step.speed,
                    heading: step.heading,
                  }
                : {
                    latitude: last!.latitude,
                    longitude: last!.longitude,
                    accuracy: last!.accuracy,
                    speed: 0,
                    heading: last!.heading,
                  }),
              recordedAt,
            },
          });
          // The battery stays as it is, so the demo never raises a low battery alert.
          await tx.tracker.update({
            where: { id: assignment.trackerId },
            data: { lastSeenAt: recordedAt, status: 'ASSIGNED' },
          });
          return true;
        },
      );
      if (done) reported += 1;
    }
    return reported;
  }

  mapConfig() {
    return this.maps.getConfig();
  }

  /**
   * Call after a job's status changes, never when a job is read. It brings the
   * journeys into line. In the demo workspaces only, it also moves the
   * simulated GPS trail to match, which adds and removes made-up positions.
   */
  async alignToStatus(
    jobId: string,
    organisationId: string,
    status: JobStatus,
  ) {
    if (status === 'CANCELLED') return;
    const job = await this.prisma.importJob.findFirst({
      where: { id: jobId, organisationId },
      select: {
        route: { select: { systemKey: true } },
        organisation: { select: { slug: true } },
      },
    });
    // Only the seeded UK → Cyprus route's statuses map onto its GPS corridor.
    // A job not yet given a route is on that one.
    if (!job) return;
    if (job.route && job.route.systemKey !== UK_CYPRUS_ROUTE_KEY) return;
    await this.syncJourneys(jobId, status);
    if (!DEMO_WORKSPACE_SLUGS.has(job.organisation.slug)) return;
    await lockedTransaction(this.prisma, trackerLock(organisationId), (tx) =>
      this.simulateToStatus(tx, jobId, organisationId, status),
    );
  }

  private async syncJourneys(jobId: string, status: JobStatus) {
    const journeys = await this.prisma.journey.findMany({
      where: { importJobId: jobId },
      orderBy: { createdAt: 'asc' },
    });
    if (journeys.length === 0) return;
    const desired = journeyStatusesForJob(status);
    await Promise.all(
      journeys.slice(0, desired.length).map((journey, index) => {
        const nextStatus = desired[index];
        if (journey.status === nextStatus) return Promise.resolve();
        return this.prisma.journey.update({
          where: { id: journey.id },
          data: {
            status: nextStatus,
            startedAt:
              nextStatus === 'PLANNED'
                ? journey.startedAt
                : (journey.startedAt ?? new Date()),
            completedAt:
              nextStatus === 'COMPLETED'
                ? (journey.completedAt ?? new Date())
                : null,
          },
        });
      }),
    );
  }

  private async simulateToStatus(
    tx: Tx,
    jobId: string,
    organisationId: string,
    status: JobStatus,
  ) {
    const job = await tx.importJob.findFirst({
      where: { id: jobId, organisationId },
      select: {
        vehicleId: true,
        trackerAssignments: {
          where: { removedAt: null },
          select: { trackerId: true, tracker: { select: { provider: true } } },
          take: 1,
        },
      },
    });
    const assignment = job?.trackerAssignments[0];
    // Checked before any ping is loaded: a real unit's trail can be very long.
    if (!job || !assignment) return;
    if (!isSimulatedGpsProvider(assignment.tracker.provider)) return;
    const { trackerId } = assignment;
    await this.trimGpsToStatus(tx, jobId, trackerId, status);
    await this.catchUpGps(
      tx,
      { organisationId, jobId, vehicleId: job.vehicleId, trackerId },
      status,
    );
  }

  /** Only the simulated tracker's own points can be removed. */
  private async trimGpsToStatus(
    tx: Tx,
    jobId: string,
    trackerId: string,
    status: JobStatus,
  ) {
    const trail = await tx.locationEvent.findMany({
      where: { importJobId: jobId, trackerId },
      orderBy: { recordedAt: 'asc' },
    });
    const extra = new Set(
      trail
        .filter((event) =>
          this.gps.isPastAnchor(status, this.coordinates(event)),
        )
        .map((event) => event.id),
    );
    if (extra.size === 0) return;
    await tx.locationEvent.deleteMany({
      where: { id: { in: [...extra] } },
    });
    const lastKept = trail.filter((event) => !extra.has(event.id)).pop();
    await tx.tracker.update({
      where: { id: trackerId },
      data: { lastSeenAt: lastKept?.recordedAt ?? null },
    });
  }

  private async catchUpGps(
    tx: Tx,
    ids: {
      organisationId: string;
      jobId: string;
      vehicleId: string;
      trackerId: string;
    },
    status: JobStatus,
  ) {
    const last = await this.latestPing(tx, { importJobId: ids.jobId });
    const points = this.gps.pointsTowardAnchor(
      status,
      last ? this.coordinates(last) : null,
    );
    if (points.length === 0) return;
    const after = await this.latestTime(tx, ids.trackerId, last);
    const start = after?.getTime() ?? Date.now();
    const atSea =
      status === 'SHIPPING_TO_CYPRUS' || status === 'ARRIVED_CYPRUS';
    const data = points.map((point, index) => ({
      organisationId: ids.organisationId,
      trackerId: ids.trackerId,
      vehicleId: ids.vehicleId,
      importJobId: ids.jobId,
      latitude: point.latitude,
      longitude: point.longitude,
      accuracy: 10,
      speed: atSea ? 18 : 72,
      heading: Math.round(
        bearingDegrees(point, points[index + 1] ?? point) % 360,
      ),
      recordedAt: new Date(start + (index + 1) * PING_GAP_MS),
    }));
    await tx.locationEvent.createMany({ data, skipDuplicates: true });
    await tx.tracker.update({
      where: { id: ids.trackerId },
      data: {
        lastSeenAt: data[data.length - 1].recordedAt,
        status: 'ASSIGNED',
      },
    });
  }

  private latestPing(tx: Tx, where: Prisma.LocationEventWhereInput) {
    return tx.locationEvent.findFirst({
      where: { ...where, isDuplicate: false },
      orderBy: { recordedAt: 'desc' },
    });
  }

  /**
   * The later of the job's last ping and the tracker's, so that a new simulated
   * ping never repeats a time the tracker has used.
   */
  private async latestTime(
    tx: Tx,
    trackerId: string,
    jobPing: LocationEvent | null,
  ) {
    const own = await this.latestPing(tx, { trackerId });
    const times = [jobPing, own].flatMap((event) =>
      event ? [event.recordedAt.getTime()] : [],
    );
    return times.length ? new Date(Math.max(...times)) : null;
  }

  private coordinates(event: LocationEvent) {
    return {
      latitude: Number(event.latitude),
      longitude: Number(event.longitude),
    };
  }

  private toVehicleTracking(
    job: {
      id: string;
      reference: string;
      status: string;
      routeId?: string | null;
      customer: { firstName: string; lastName: string };
      vehicle: {
        make: string | null;
        model: string | null;
        ukRegistration: string | null;
      };
      routeTemplate?: {
        id: string;
        code: string;
        name: string;
        description: string | null;
        waypoints: unknown;
      } | null;
      trackerAssignments: Array<{
        id: string;
        assignedAt: Date;
        tracker: Tracker;
      }>;
      locationEvents: LocationEvent[];
    },
    includeTracker: boolean,
  ) {
    const trail = [...job.locationEvents]
      .sort((a, b) => a.recordedAt.getTime() - b.recordedAt.getTime())
      .map((event) => this.serializePoint(event));
    const current = trail[trail.length - 1] ?? null;
    const assignment = job.trackerAssignments[0] ?? null;
    const plannedRoute = plannedRouteForJob({
      status: job.status,
      current,
      waypoints: job.routeTemplate?.waypoints,
    });
    return {
      importJobId: job.id,
      reference: job.reference,
      status: job.status,
      routeId: job.routeId ?? null,
      customer: job.customer,
      vehicle: job.vehicle,
      current,
      trail,
      plannedRoute,
      routeTemplate: job.routeTemplate
        ? {
            id: job.routeTemplate.id,
            code: job.routeTemplate.code,
            name: job.routeTemplate.name,
            description: job.routeTemplate.description,
          }
        : null,
      tracker: includeTracker ? this.assignedTracker(assignment) : null,
      // Whether the unit is reporting, so a last known position is never shown
      // as the current one. It carries no device number.
      signal: assignment ? trackerSignal(assignment.tracker) : null,
    };
  }

  private assignedTracker(
    assignment:
      { id: string; assignedAt: Date; tracker: Tracker } | null | undefined,
  ) {
    if (!assignment) return null;
    return {
      assignmentId: assignment.id,
      assignedAt: assignment.assignedAt,
      id: assignment.tracker.id,
      serialNumber: assignment.tracker.serialNumber,
      provider: assignment.tracker.provider,
      batteryLevel: assignment.tracker.batteryLevel,
      lastSeenAt: assignment.tracker.lastSeenAt,
      status: assignment.tracker.status,
      powerSource: assignment.tracker.powerSource,
      reportIntervalMinutes: assignment.tracker.reportIntervalMinutes,
      supplyVoltage: assignment.tracker.supplyVoltage,
      fittedBy: assignment.tracker.fittedBy,
      ownerPermissionHeld: assignment.tracker.ownerPermissionHeld,
      signal: trackerSignal(assignment.tracker),
    };
  }

  private serializePoint(event: LocationEvent): LocationPoint {
    return {
      id: event.id,
      latitude: Number(event.latitude),
      longitude: Number(event.longitude),
      accuracy: event.accuracy == null ? null : Number(event.accuracy),
      speed: event.speed == null ? null : Number(event.speed),
      heading: event.heading == null ? null : Number(event.heading),
      recordedAt: event.recordedAt.toISOString(),
      ...(event.source === 'MANUAL' ? { source: 'MANUAL' as const } : {}),
    };
  }
}
