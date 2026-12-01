import {
  stageReadiness,
  type ReadinessFacts,
  type RouteWorkflow,
  type StageReadiness,
} from '@vip/shared';

/** The parts of a job the readiness check reads. */
export type ReadinessJob = {
  status: string;
  registrationCountry: string | null;
  expectedDeliveryDate: Date | null;
  vehicle: {
    vin: string | null;
    ukRegistration: string | null;
    make: string | null;
    model: string | null;
    colour: string | null;
    year: number | null;
  } | null;
  documents: ReadonlyArray<{ type: string }>;
};

/** The columns to read for a readiness check, and nothing more. */
export const readinessSelect = {
  status: true,
  registrationCountry: true,
  expectedDeliveryDate: true,
  vehicle: {
    select: {
      vin: true,
      ukRegistration: true,
      make: true,
      model: true,
      colour: true,
      year: true,
    },
  },
  documents: { select: { type: true } },
} as const;

export function readinessFacts(job: ReadinessJob): ReadinessFacts {
  return {
    status: job.status,
    documentTypes: (job.documents ?? []).map((document) => document.type),
    values: {
      ...job.vehicle,
      registrationCountry: job.registrationCountry,
      expectedDeliveryDate: job.expectedDeliveryDate,
    },
  };
}

/** Whether the job has what its next stage requires. A job with no route is ready. */
export function jobReadiness(
  route: Pick<RouteWorkflow, 'stages'> | null | undefined,
  job: ReadinessJob,
): StageReadiness {
  return stageReadiness(route ?? { stages: [] }, readinessFacts(job));
}

/** A job is due to move when its next stage is this many days away or fewer. */
export const DUE_TO_MOVE_DAYS = 3;

/**
 * Whether a job that is not ready needs attention now. It does when its next
 * status change takes it into the stage it is not ready for, when it is
 * predicted to move into that stage within three days, or when its expected
 * delivery is within three days.
 */
export function needsAttention(
  readiness: StageReadiness,
  expectedDeliveryDate: Date | null,
  now: Date,
  /** When the job is predicted to move into its next stage, where that is known. */
  entersNextStageOn?: Date | null,
): boolean {
  if (readiness.ready) return false;
  if (readiness.atStageEnd) return true;
  const limit = now.getTime() + DUE_TO_MOVE_DAYS * 24 * 60 * 60 * 1000;
  return [entersNextStageOn, expectedDeliveryDate].some(
    (date) => date && date.getTime() <= limit,
  );
}
