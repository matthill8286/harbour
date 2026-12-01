/**
 * Whether this process runs the timed background jobs: GPS retention, the
 * closure emails and the morning briefing. They are on unless
 * BACKGROUND_JOBS=off. The test runner turns them off, because they act on
 * every workspace in the database, so a test suite that starts the whole app
 * would otherwise delete or send things another suite is still using.
 */
export const backgroundJobsEnabled = (env: NodeJS.ProcessEnv = process.env) =>
  env.BACKGROUND_JOBS?.trim().toLowerCase() !== 'off';
