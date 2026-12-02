import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { backgroundJobsEnabled } from '../common/background-jobs';
import { TrackingService } from './tracking.service';

const FIRST_RUN_MS = 60 * 1000;
const EVERY_MS = 30 * 60 * 1000;

/**
 * Keeps the demo car moving. Every half hour each tracker whose provider is 'demo' reports once,
 * so a demo's public tracking link shows a live car at any time of day. Real trackers are never
 * touched. Off under the test runner, like the other timed jobs.
 */
@Injectable()
export class DemoTrackersService
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(DemoTrackersService.name);
  private timer?: NodeJS.Timeout;
  private stopped = false;

  constructor(private readonly tracking: TrackingService) {}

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
      void this.tracking
        .reportDemoTrackers()
        .catch((error: unknown) =>
          this.logger.error('Could not move the demo trackers', error as Error),
        )
        .finally(() => this.schedule(EVERY_MS));
    }, delay);
    this.timer.unref();
  }
}
