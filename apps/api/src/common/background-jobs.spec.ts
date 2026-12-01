import { backgroundJobsEnabled } from './background-jobs';
import { GpsRetentionService } from '../tracking/gps-retention.service';

describe('background jobs', () => {
  it('are on unless BACKGROUND_JOBS is off', () => {
    expect(backgroundJobsEnabled({})).toBe(true);
    expect(backgroundJobsEnabled({ BACKGROUND_JOBS: 'on' })).toBe(true);
    expect(backgroundJobsEnabled({ BACKGROUND_JOBS: ' OFF ' })).toBe(false);
  });

  it('are off in the test runner, so a booted app starts no timer', () => {
    expect(process.env.BACKGROUND_JOBS).toBe('off');
    const timers = jest.spyOn(global, 'setTimeout');
    const service = new GpsRetentionService(
      {} as never,
      { get: () => undefined } as never,
    );
    jest.spyOn(console, 'log').mockImplementation();
    service.onApplicationBootstrap();
    expect(timers).not.toHaveBeenCalled();
    timers.mockRestore();
  });
});
