import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { backgroundJobsEnabled } from '../common/background-jobs';
import type { AuthUser } from '../auth/auth.types';
import { UpdateDraftsService } from '../import-jobs/update-drafts.service';
import { NotificationsService } from '../integrations/notifications.service';
import {
  localDateAndHour,
  readNotificationSettings,
} from '../organisations/notification-settings';
import { PrismaService } from '../prisma/prisma.service';
import { buildBriefing, briefingIsEmpty } from './briefing';
import { DashboardService } from './dashboard.service';

const FIRST_RUN_MS = 2 * 60 * 1000;
const EVERY_MS = 10 * 60 * 1000;

/**
 * Once a day for each workspace, from the hour the workspace set, in its own
 * timezone: drafts the customer update for each job predicted late, then
 * emails the team their briefing. An empty morning sends no email.
 *
 * The day is claimed in the database before anything is sent, so two copies of
 * the api, or a restart, never send a second briefing for the same day.
 */
@Injectable()
export class BriefingService
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(BriefingService.name);
  private timer?: NodeJS.Timeout;
  private stopped = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly dashboard: DashboardService,
    private readonly drafts: UpdateDraftsService,
    private readonly notifications: NotificationsService,
  ) {}

  onApplicationBootstrap() {
    if (backgroundJobsEnabled()) this.schedule(FIRST_RUN_MS);
  }

  onModuleDestroy() {
    this.stopped = true;
    clearTimeout(this.timer);
  }

  /** The next run is set only when this one ends, so runs never overlap. */
  private schedule(delay: number) {
    if (this.stopped) return;
    this.timer = setTimeout(() => {
      void this.runDue()
        .catch((error: unknown) =>
          this.logger.error('Could not run the briefings', error as Error),
        )
        .finally(() => this.schedule(EVERY_MS));
    }, delay);
    this.timer.unref();
  }

  /** Runs every workspace whose hour has come today, and says what was sent. */
  async runDue(now = new Date()) {
    const workspaces = await this.prisma.organisation.findMany({
      where: { status: 'ACTIVE', settings: { isNot: null } },
      select: {
        id: true,
        timezone: true,
        settings: {
          select: { notificationSettings: true, lastBriefingOn: true },
        },
      },
    });
    let sent = 0;
    let quiet = 0;
    for (const workspace of workspaces) {
      if (this.stopped) break;
      const settings = readNotificationSettings(
        workspace.settings?.notificationSettings,
      );
      if (!settings.briefingEnabled) continue;
      const local = localDateAndHour(now, workspace.timezone);
      if (local.hour < settings.briefingHour) continue;
      if (workspace.settings?.lastBriefingOn === local.date) continue;
      if (!(await this.claim(workspace.id, local.date))) continue;
      try {
        if (await this.run(workspace.id)) sent += 1;
        else quiet += 1;
      } catch (error) {
        // The day stays claimed: a briefing that half went is not sent again.
        this.logger.warn(
          `Failed BRIEFING organisation=${workspace.id}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
    return { sent, quiet };
  }

  /** Takes today for this workspace, unless another run already has. */
  private async claim(organisationId: string, date: string) {
    const { count } = await this.prisma.organisationSettings.updateMany({
      where: {
        organisationId,
        OR: [{ lastBriefingOn: null }, { lastBriefingOn: { not: date } }],
      },
      data: { lastBriefingOn: date },
    });
    return count === 1;
  }

  /** Drafts the late updates and sends the briefing. False when there was nothing to send. */
  async run(organisationId: string): Promise<boolean> {
    // The Board is read as the workspace itself: only its id is used.
    const board = await this.dashboard.get({ organisationId } as AuthUser);
    for (const job of board.lateJobs) {
      await this.drafts
        .forPredictedLate(organisationId, job.id, job)
        .catch((error: unknown) =>
          this.logger.warn(
            `Could not draft a late update for job ${job.id}: ${
              error instanceof Error ? error.message : String(error)
            }`,
          ),
        );
    }
    const waiting = await this.drafts.waiting(organisationId, 1);
    const briefing = buildBriefing(board, waiting.total);
    if (briefingIsEmpty(briefing)) return false;

    const plural = (n: number, one: string, many: string) =>
      `${n} ${n === 1 ? one : many}`;
    const reached = await this.notifications.sendBriefing(organisationId, {
      sections: [
        {
          heading: 'Predicted late',
          total: briefing.lateCount,
          items: briefing.late,
        },
        {
          heading: 'Not ready to move',
          total: briefing.notReadyCount,
          items: briefing.notReady,
        },
        {
          heading: 'Trackers to check',
          total: briefing.stuckCount,
          items: briefing.stuck,
        },
      ],
      notes: [
        ...(briefing.overdueTaskCount
          ? [
              `${plural(briefing.overdueTaskCount, 'task is', 'tasks are')} overdue.`,
            ]
          : []),
        ...(briefing.updatesWaiting
          ? [
              `${plural(briefing.updatesWaiting, 'customer update is', 'customer updates are')} drafted and waiting for you to send.`,
            ]
          : []),
      ],
    });
    return reached > 0;
  }
}
