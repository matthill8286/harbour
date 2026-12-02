/**
 * Every rule a plan puts on a workspace is here, and the server checks them.
 *
 * Each plan's numbers are in HARBOUR_PLANS in the shared package. A plan caps
 * its team members. It does not cap jobs: jobs over the month's allowance are
 * allowed and cost extra, so they are counted and never refused. A licence
 * from the account service can still set its own ceiling on either. Nothing
 * here deletes data, and reading and exporting are never blocked.
 */
import { ForbiddenException } from '@nestjs/common';
import type { Prisma, SubscriptionPlan } from '@prisma/client';
import { HARBOUR_PLANS, planIncludesGps } from '@vip/shared';

export type PlanLimits = {
  /** Import jobs created in one UTC month. Plans set none: extra jobs are billed. */
  importJobsPerMonth: number | null;
  /** Team members who are active or invited. Customers are not counted. */
  activeStaff: number | null;
};

export type PlanLimitTable = Record<SubscriptionPlan, PlanLimits>;

export const PLAN_LIMITS: PlanLimitTable = {
  STARTER: {
    importJobsPerMonth: null,
    activeStaff: HARBOUR_PLANS.STARTER.staff,
  },
  DESK: { importJobsPerMonth: null, activeStaff: HARBOUR_PLANS.DESK.staff },
  NETWORK: {
    importJobsPerMonth: null,
    activeStaff: HARBOUR_PLANS.NETWORK.staff,
  },
};

/** Refuses live GPS tracking to a workspace whose plan does not include it. */
export async function assertPlanIncludesGps(
  db: Prisma.TransactionClient,
  organisationId: string,
  /** What the workspace's licence says about GPS, or null when it says nothing. A licence can grant it. */
  licenceGrantsGps: boolean | null = null,
): Promise<void> {
  if (licenceGrantsGps) return;
  const subscription = await db.subscription.findUnique({
    where: { organisationId },
    select: { plan: true, status: true },
  });
  if (planIncludesGps(subscription)) return;
  throw new ForbiddenException({
    statusCode: 403,
    code: 'plan_feature',
    message:
      'Live GPS tracking is in the Desk and Network plans. Change plan to use trackers.',
  });
}

const LAPSED = new Set(['PAST_DUE', 'SUSPENDED', 'CANCELLED']);

/**
 * A lapsed plan makes the workspace read-only only once a notice period has
 * ended, and only when that date has been set on the subscription.
 */
export function planIsReadOnly(
  subscription:
    { status: string; readOnlyFrom: Date | null } | null | undefined,
  now = new Date(),
): boolean {
  return Boolean(
    subscription?.readOnlyFrom &&
    LAPSED.has(subscription.status) &&
    subscription.readOnlyFrom <= now,
  );
}

/**
 * Refuses a change that would take a workspace past its plan or its licence.
 * `used` includes the change, and is counted only where there is a limit.
 * `licenceLimit` is the licence's own ceiling, and the lower of the two applies.
 */
export async function assertWithinPlan(
  db: Prisma.TransactionClient,
  organisationId: string,
  limit: keyof PlanLimits,
  used: () => number | Promise<number>,
  table: PlanLimitTable = PLAN_LIMITS,
  licenceLimit: number | null = null,
): Promise<void> {
  const planHasLimit = Object.values(table).some(
    (plan) => plan[limit] !== null,
  );
  if (!planHasLimit && licenceLimit === null) return;
  const subscription = planHasLimit
    ? await db.subscription.findUnique({
        where: { organisationId },
        select: { plan: true },
      })
    : null;
  const allowed = lowest(
    subscription ? table[subscription.plan][limit] : null,
    licenceLimit,
  );
  if (allowed === null || (await used()) <= allowed) return;
  throw new ForbiddenException({
    statusCode: 403,
    code: 'plan_limit_reached',
    message:
      limit === 'activeStaff'
        ? `Your plan allows ${allowed} team members.`
        : `Your plan allows ${allowed} new import jobs a month.`,
  });
}

const lowest = (a: number | null, b: number | null): number | null =>
  a === null ? b : b === null ? a : Math.min(a, b);

/** Team members who take up a place on the plan. */
export function countStaffSeats(
  db: Prisma.TransactionClient,
  organisationId: string,
) {
  return db.organisationMembership.count({
    where: {
      organisationId,
      role: { not: 'CUSTOMER' },
      status: { in: ['ACTIVE', 'INVITED'] },
    },
  });
}
