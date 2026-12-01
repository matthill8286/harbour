/**
 * The morning briefing: the jobs that need someone today, each with one next
 * step. It is built from what the Board already shows, so the email and the
 * Board never disagree.
 */
export type BriefingItem = {
  jobId: string;
  reference: string;
  /** What is wrong, in one sentence. */
  problem: string;
  /** The one thing to do next. */
  next: string;
};

export type Briefing = {
  late: BriefingItem[];
  notReady: BriefingItem[];
  stuck: BriefingItem[];
  /** Counts of everything, including what the short lists leave out. */
  lateCount: number;
  notReadyCount: number;
  stuckCount: number;
  overdueTaskCount: number;
  updatesWaiting: number;
};

/** The parts of the Board a briefing is made from. */
export type BriefingSource = {
  lateJobs: Array<{
    id: string;
    reference: string;
    daysLate: number | null;
    delayedBy: { name: string } | null;
  }>;
  lateJobCount: number;
  notReadyJobs: Array<{
    id: string;
    reference: string;
    nextStage: { name: string } | null;
    missing: Array<{ kind: string; label: string }>;
  }>;
  notReadyJobCount: number;
  opsAlerts: Array<{
    importJobId: string;
    reference: string;
    title: string;
    aiSummary?: string;
  }>;
  opsAlertCount: number;
  overdueTaskCount: number;
};

const listOf = (labels: string[]) =>
  labels.length > 1
    ? `${labels.slice(0, -1).join(', ')} and ${labels[labels.length - 1]}`
    : (labels[0] ?? '');

/** The triage note's next step, which follows "Next:" in it. */
function nextStepOf(summary: string | undefined): string {
  const next = summary?.split(/Next:\s*/i)[1]?.trim();
  return next || 'Open the job and check its tracker.';
}

export function buildBriefing(
  board: BriefingSource,
  updatesWaiting: number,
): Briefing {
  return {
    late: board.lateJobs.map((job) => ({
      jobId: job.id,
      reference: job.reference,
      problem: `Predicted ${job.daysLate} days later than expected${job.delayedBy ? `, waiting at ${job.delayedBy.name}` : ''}.`,
      next: 'Update the expected delivery date, or send the customer the drafted update.',
    })),
    notReady: board.notReadyJobs.map((job) => {
      const documents = job.missing.some((item) => item.kind === 'document');
      return {
        jobId: job.id,
        reference: job.reference,
        problem: `Needs ${listOf(job.missing.map((item) => item.label))} before ${job.nextStage?.name ?? 'its next stage'}.`,
        next: documents
          ? 'Upload the missing documents in the Files tab.'
          : 'Fill in the missing details on the job.',
      };
    }),
    stuck: board.opsAlerts.map((alert) => ({
      jobId: alert.importJobId,
      reference: alert.reference,
      problem: `${alert.title.replace(/\.$/, '')}.`,
      next: nextStepOf(alert.aiSummary),
    })),
    lateCount: board.lateJobCount,
    notReadyCount: board.notReadyJobCount,
    stuckCount: board.opsAlertCount,
    overdueTaskCount: board.overdueTaskCount,
    updatesWaiting,
  };
}

/** An empty morning sends nothing. */
export const briefingIsEmpty = (briefing: Briefing) =>
  briefing.lateCount +
    briefing.notReadyCount +
    briefing.stuckCount +
    briefing.overdueTaskCount +
    briefing.updatesWaiting ===
  0;
