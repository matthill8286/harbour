import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { backgroundJobsEnabled } from '../common/background-jobs';
import { isSimulatedGpsProvider } from '../integrations/gps-providers';
import { PrismaService } from '../prisma/prisma.service';
import { monthStartUtc } from '../tenancy/tenant-keys';
import type { UsageDue } from './licence';
import { LicensingService } from './licensing.service';

const FIRST_RUN_MS = 2 * 60 * 1000;
const EVERY_MS = 60 * 60 * 1000;

/**
 * Counts each workspace's finished months for the account service, which bills
 * extra jobs and trackers. Harbour keeps no record of what it has reported: the
 * account service asks for a month until it is answered, and bills it once.
 */
@Injectable()
export class UsageReportService
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(UsageReportService.name);
  private timer?: NodeJS.Timeout;
  private stopped = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly licensing: LicensingService,
  ) {}

  onApplicationBootstrap() {
    if (backgroundJobsEnabled() && this.licensing.enabled) {
      this.schedule(FIRST_RUN_MS);
    }
  }

  onModuleDestroy() {
    this.stopped = true;
    clearTimeout(this.timer);
  }

  /** The next run is set only when this one ends, so runs never overlap. */
  private schedule(delay: number) {
    if (this.stopped) return;
    this.timer = setTimeout(() => {
      void this.report()
        .catch((error: unknown) =>
          this.logger.error('Could not report billed usage', error as Error),
        )
        .finally(() => this.schedule(EVERY_MS));
    }, delay);
    this.timer.unref();
  }

  /** Answers every month that is due. One that fails is asked for again next time. */
  async report() {
    let reported = 0;
    let failed = 0;
    for (const due of await this.licensing.usageDue()) {
      if (this.stopped) break;
      try {
        const quantity = await this.count(due);
        if (quantity === null) continue;
        await this.licensing.recordUsage(due, quantity);
        reported += 1;
      } catch (error) {
        failed += 1;
        this.logger.warn(
          `Could not report ${due.extra} for ${due.month} organisation=${due.tenant}: ${
            error instanceof Error ? error.message : String(error)
          }. It will be tried again.`,
        );
      }
    }
    if (reported) this.logger.log(`Reported billed usage: ${reported}`);
    return { reported, failed };
  }

  /** The month's count, or null for a workspace or an extra that Harbour does not have. */
  private async count(due: UsageDue): Promise<number | null> {
    const organisationId = due.tenant;
    const known = await this.prisma.organisation.count({
      where: { id: organisationId },
    });
    if (!known) return null;
    const from = new Date(due.from);
    const to = new Date(due.to);
    if (due.extra === 'extra-job') return this.jobs(organisationId, from, to);
    if (due.extra === 'tracker') {
      return this.trackers(organisationId, from, to);
    }
    return null;
  }

  /** A whole month is the Workspace page's figure. The month billing began in counts only the jobs since. */
  private async jobs(organisationId: string, from: Date, to: Date) {
    const periodStart = monthStartUtc(from);
    if (from > periodStart) {
      return this.prisma.importJob.count({
        where: { organisationId, createdAt: { gte: from, lt: to } },
      });
    }
    const record = await this.prisma.usageRecord.findUnique({
      where: {
        organisationId_metric_periodStart: {
          organisationId,
          metric: 'IMPORT_JOBS',
          periodStart,
        },
      },
    });
    return record?.quantity ?? 0;
  }

  /** Real units fitted to a vehicle at any time in the period. An unconfirmed unit receives no positions, so it is not charged. */
  private async trackers(organisationId: string, from: Date, to: Date) {
    const trackers = await this.prisma.tracker.findMany({
      where: {
        organisationId,
        ownershipConfirmedAt: { lt: to },
        assignments: {
          some: {
            assignedAt: { lt: to },
            OR: [{ removedAt: null }, { removedAt: { gt: from } }],
          },
        },
      },
      select: { provider: true },
    });
    return trackers.filter((t) => !isSimulatedGpsProvider(t.provider)).length;
  }
}
