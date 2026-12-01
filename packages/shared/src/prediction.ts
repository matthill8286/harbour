/**
 * When a job is likely to be delivered. It is worked out from how long jobs
 * spend at each status of the route: this workspace's own past jobs where there
 * are enough of them, and the platform's typical times where there are not.
 * It is statistics, with no language model.
 */
import {
  isTerminalStatus,
  routeStatusCodes,
  type RouteWorkflow,
} from './workflow';

/** How long jobs spend at one status, in days. */
export type StatusDuration = {
  /** A quick job, a typical job and a slow job: the 25th, 50th and 75th percentile. */
  quick: number;
  typical: number;
  slow: number;
  /** How many past jobs this was measured from. */
  samples: number;
};

/** Fewer past jobs than this at a status, and the platform's typical time is used. */
export const MIN_PREDICTION_SAMPLES = 5;

/**
 * Staff are warned when the predicted date is more than this many days after
 * the expected one, unless the workspace has set its own limit.
 */
export const LATE_WARNING_DAYS = 3;

/** The widest late limit a workspace can set. */
export const MAX_LATE_WARNING_DAYS = 60;

/** When GPS shows the vehicle at its destination, delivery is at most this many days away. */
export const NEAR_DESTINATION_DAYS = 2;

/** Typical days at each status of the seeded UK → Cyprus route. */
export const DEFAULT_STATUS_DAYS: Record<string, number> = {
  NEW: 2,
  CONFIRMED: 2,
  READY_FOR_COLLECTION: 2,
  COLLECTED: 1,
  IN_TRANSIT_UK: 3,
  ARRIVED_REGISTRATION_COUNTRY: 2,
  REGISTRATION_IN_PROGRESS: 7,
  REGISTERED: 2,
  IN_TRANSIT_TO_GREECE: 2,
  AT_GREECE: 2,
  SHIPPING_TO_CYPRUS: 4,
  ARRIVED_CYPRUS: 2,
};

/** Typical days at a status the platform knows nothing about. */
export const DEFAULT_DAYS = 3;

/** The platform's typical time at a status, with a range a third either side. */
export function defaultDuration(status: string): StatusDuration {
  const typical = DEFAULT_STATUS_DAYS[status] ?? DEFAULT_DAYS;
  return {
    quick: typical * (2 / 3),
    typical,
    slow: typical * (4 / 3),
    samples: 0,
  };
}

export type PredictionInput = {
  status: string;
  /** When the job reached its current status. */
  statusSince: Date;
  expectedDeliveryDate: Date | null;
  /** Measured times for this workspace and route, by status code. */
  measured: Readonly<Record<string, StatusDuration | undefined>>;
  /** True when GPS shows the vehicle at the route's destination. Left out with no GPS. */
  nearDestination?: boolean;
  /** Days late before staff are warned. The workspace sets it; the default is three. */
  lateWarningDays?: number;
  now: Date;
};

export type DeliveryPrediction = {
  /** The most likely delivery date, with the earliest and latest likely dates. */
  date: Date;
  earliest: Date;
  latest: Date;
  /** True when a platform typical time was used, because the workspace has too little history. */
  estimate: boolean;
  /** One sentence on what the date rests on. */
  basis: string;
  /** Days the predicted date falls after the expected one. Null with no expected date. */
  daysLate: number | null;
  /** True when it is later than expected by more than the warning limit. */
  late: boolean;
  /** The stage holding the job up, or the longest stage still ahead. Null when not late. */
  delayedBy: { id: string; name: string } | null;
  /** Each stage still ahead, with the date the job is likely to move into it. */
  stages: Array<{ id: string; name: string; entersOn: Date }>;
};

const DAY = 24 * 60 * 60 * 1000;
const addDays = (from: Date, days: number) =>
  new Date(from.getTime() + days * DAY);

/**
 * Predicts when a job reaches the route's last status, which is delivery. A
 * closed job, a job already at the last status, and a job whose status is not
 * on its route have no prediction.
 */
export function predictDelivery(
  route: Pick<RouteWorkflow, 'stages'>,
  input: PredictionInput,
): DeliveryPrediction | null {
  if (isTerminalStatus(input.status)) return null;
  const codes = routeStatusCodes(route);
  const at = codes.indexOf(input.status);
  if (at < 0 || at === codes.length - 1) return null;

  let estimate = false;
  const durationOf = (status: string): StatusDuration => {
    const measured = input.measured[status];
    if (measured && measured.samples >= MIN_PREDICTION_SAMPLES) return measured;
    estimate = true;
    return defaultDuration(status);
  };
  const stageOf = (status: string) =>
    route.stages.find((stage) =>
      stage.statuses.some((item) => item.code === status),
    );

  const elapsed = Math.max(
    0,
    (input.now.getTime() - input.statusSince.getTime()) / DAY,
  );
  const current = durationOf(input.status);
  // Time still to spend where it is. A job past its usual time is not given
  // negative days: it is assumed to move on within a day.
  const left = (usual: number) =>
    Math.max(usual - elapsed, elapsed > usual ? 1 : 0);
  let quick = left(current.quick);
  let typical = left(current.typical);
  let slow = left(current.slow);

  // The longest wait still ahead, for naming what a late job is waiting on.
  let longest = { status: input.status, days: typical };
  // Days from now until the job moves into each stage ahead of the one it is in.
  const currentStage = stageOf(input.status);
  const entries = new Map<string, { name: string; days: number }>();
  const enters = (status: string, days: number) => {
    const stage = stageOf(status);
    if (stage && stage !== currentStage && !entries.has(stage.id)) {
      entries.set(stage.id, { name: stage.name, days });
    }
  };
  // Every status between here and the last one. Reaching the last is delivery.
  for (const status of codes.slice(at + 1, -1)) {
    enters(status, typical);
    const duration = durationOf(status);
    quick += duration.quick;
    typical += duration.typical;
    slow += duration.slow;
    if (duration.typical > longest.days) {
      longest = { status, days: duration.typical };
    }
  }
  enters(codes[codes.length - 1], typical);

  let basis = estimate
    ? 'An estimate from typical times for this route, because this workspace has too few finished jobs to measure its own.'
    : "Worked out from how long this workspace's past jobs took at each remaining status.";
  if (input.nearDestination && typical > NEAR_DESTINATION_DAYS) {
    quick = Math.min(quick, NEAR_DESTINATION_DAYS / 2);
    typical = NEAR_DESTINATION_DAYS;
    slow = Math.min(slow, NEAR_DESTINATION_DAYS * 2);
    basis = 'GPS shows the vehicle at its destination, so delivery is close.';
    // No stage can be entered after the delivery it leads to.
    for (const entry of entries.values()) {
      entry.days = Math.min(entry.days, typical);
    }
  }

  const date = addDays(input.now, typical);
  const daysLate = input.expectedDeliveryDate
    ? Math.round((date.getTime() - input.expectedDeliveryDate.getTime()) / DAY)
    : null;
  const limit =
    typeof input.lateWarningDays === 'number' && input.lateWarningDays >= 0
      ? input.lateWarningDays
      : LATE_WARNING_DAYS;
  const late = daysLate !== null && daysLate > limit;
  // A job that has overstayed its current status is held up there. Otherwise
  // the longest wait still ahead explains the date.
  const cause = elapsed > current.slow ? input.status : longest.status;
  const stage = late ? stageOf(cause) : undefined;
  return {
    date,
    earliest: addDays(input.now, Math.min(quick, typical)),
    latest: addDays(input.now, Math.max(slow, typical)),
    estimate,
    basis,
    daysLate,
    late,
    delayedBy: stage ? { id: stage.id, name: stage.name } : null,
    stages: [...entries].map(([id, entry]) => ({
      id,
      name: entry.name,
      entersOn: addDays(input.now, entry.days),
    })),
  };
}
