import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  predictDelivery,
  type DeliveryPrediction,
  type RouteWorkflow,
  type StatusDuration,
} from '@vip/shared';
import { readNotificationSettings } from '../organisations/notification-settings';
import { PrismaService } from '../prisma/prisma.service';

/** Measured times are worked out again after this long. */
export const MEASURED_TTL_MS = 10 * 60 * 1000;

export type PredictableJob = {
  id: string;
  status: string;
  routeId: string | null;
  expectedDeliveryDate: Date | null;
  createdAt: Date;
};

type Measured = Record<string, StatusDuration>;

/**
 * Predicts delivery dates from how long this workspace's past jobs spent at
 * each status of a route. It counts and averages. No model is involved.
 */
@Injectable()
export class PredictionService {
  private readonly cache = new Map<string, { at: number; value: Measured }>();

  constructor(private readonly prisma: PrismaService) {}

  /**
   * The quick, typical and slow time at each status of a route, measured from
   * every status this workspace's jobs on the route have left. Kept for ten
   * minutes, so a Board load does not measure the history again.
   */
  async measured(
    organisationId: string,
    routeId: string,
    now = Date.now(),
  ): Promise<Measured> {
    const key = `${organisationId}:${routeId}`;
    const kept = this.cache.get(key);
    if (kept && now - kept.at < MEASURED_TTL_MS) return kept.value;
    const rows = await this.prisma.$queryRaw<
      Array<{
        status: string;
        samples: number;
        quick: number;
        typical: number;
        slow: number;
      }>
    >(Prisma.sql`
      WITH spans AS (
        SELECT history."toStatus" AS status,
               EXTRACT(EPOCH FROM (
                 lead(history."createdAt") OVER (
                   PARTITION BY history."importJobId"
                   ORDER BY history."createdAt", history."id"
                 ) - history."createdAt"
               )) / 86400.0 AS days
        FROM "JobStatusHistory" history
        JOIN "ImportJob" job ON job."id" = history."importJobId"
        WHERE history."organisationId" = ${organisationId}
          AND job."organisationId" = ${organisationId}
          AND job."routeId" = ${routeId}
          -- A cancelled job says nothing about how long a stage takes.
          AND job."status" <> 'CANCELLED'
      )
      SELECT status,
             count(*)::int AS samples,
             percentile_cont(0.25) WITHIN GROUP (ORDER BY days)::float8 AS quick,
             percentile_cont(0.5) WITHIN GROUP (ORDER BY days)::float8 AS typical,
             percentile_cont(0.75) WITHIN GROUP (ORDER BY days)::float8 AS slow
      FROM spans
      WHERE days IS NOT NULL
      GROUP BY status`);
    const value: Measured = Object.fromEntries(
      rows.map(({ status, ...duration }) => [status, duration]),
    );
    this.cache.set(key, { at: now, value });
    return value;
  }

  /**
   * A prediction for each open job that has one. `near` holds the jobs whose
   * GPS position is at the route's destination. A job without GPS is simply
   * not in it.
   */
  async forJobs(
    organisationId: string,
    jobs: PredictableJob[],
    routes: ReadonlyMap<string, Pick<RouteWorkflow, 'stages'>>,
    near: ReadonlySet<string> = new Set(),
    now = new Date(),
  ): Promise<Map<string, DeliveryPrediction>> {
    const predictions = new Map<string, DeliveryPrediction>();
    const open = jobs.filter((job) => job.routeId && routes.has(job.routeId));
    if (open.length === 0) return predictions;

    const reached = await this.prisma.jobStatusHistory.groupBy({
      by: ['importJobId'],
      where: { organisationId, importJobId: { in: open.map((job) => job.id) } },
      _max: { createdAt: true },
    });
    const since = new Map(
      reached.map((row) => [row.importJobId, row._max.createdAt]),
    );
    const settings = await this.prisma.organisationSettings.findUnique({
      where: { organisationId },
      select: { notificationSettings: true },
    });
    const { lateWarningDays } = readNotificationSettings(
      settings?.notificationSettings,
    );
    const measured = new Map<string, Measured>();
    for (const routeId of new Set(open.map((job) => job.routeId!))) {
      measured.set(
        routeId,
        await this.measured(organisationId, routeId, now.getTime()),
      );
    }
    for (const job of open) {
      const prediction = predictDelivery(routes.get(job.routeId!)!, {
        status: job.status,
        // A job from before status history existed counts from its creation.
        statusSince: since.get(job.id) ?? job.createdAt,
        expectedDeliveryDate: job.expectedDeliveryDate,
        measured: measured.get(job.routeId!) ?? {},
        nearDestination: near.has(job.id),
        lateWarningDays,
        now,
      });
      if (prediction) predictions.set(job.id, prediction);
    }
    return predictions;
  }
}
