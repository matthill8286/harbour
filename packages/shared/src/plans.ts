/**
 * Harbour's plans, as agreed in the go-to-market plan of 30 November 2026.
 * Prices are in pounds a month and exclude VAT. Null means no limit.
 */
export const SUBSCRIPTION_PLANS = ['STARTER', 'DESK', 'NETWORK'] as const;
export type SubscriptionPlan = (typeof SUBSCRIPTION_PLANS)[number];

export type HarbourPlan = {
  name: string;
  pricePerMonth: number;
  /** Jobs included each month. More are allowed, at EXTRA_JOB_PRICE each. */
  jobsIncluded: number | null;
  /** Team members who are active or invited. Customers are not counted. */
  staff: number | null;
  /** Live GPS tracking with Harbour's trackers. */
  gps: boolean;
  /** One line for the Workspace page. */
  includes: string;
};

export const HARBOUR_PLANS: Record<SubscriptionPlan, HarbourPlan> = {
  STARTER: {
    name: 'Starter',
    pricePerMonth: 89,
    jobsIncluded: 25,
    staff: 3,
    gps: false,
    includes: 'Jobs, customers, documents and a branded customer portal',
  },
  DESK: {
    name: 'Desk',
    pricePerMonth: 199,
    jobsIncluded: 75,
    staff: 10,
    gps: true,
    includes: 'Everything in Starter, plus live GPS tracking',
  },
  NETWORK: {
    name: 'Network',
    pricePerMonth: 399,
    jobsIncluded: null,
    staff: null,
    gps: true,
    includes: 'Everything in Desk, plus several branches and priority support',
  },
};

/** Each job over a plan's monthly allowance, in pounds. */
export const EXTRA_JOB_PRICE = 4;
/** Each GPS tracker, in pounds a month. The hardware is sold at cost. */
export const TRACKER_PRICE = 9;

/**
 * Whether a workspace's plan gives it live GPS tracking. A workspace on trial
 * gets it whatever plan it chose, so it can try the whole product. One with no
 * plan recorded is not limited, as before plans existed.
 */
export function planIncludesGps(
  subscription: { plan: string; status: string } | null | undefined,
): boolean {
  if (!subscription || subscription.status === 'TRIAL') return true;
  const plan = HARBOUR_PLANS[subscription.plan as SubscriptionPlan];
  return plan ? plan.gps : true;
}

/** Jobs over the month's allowance, which cost EXTRA_JOB_PRICE each. */
export function extraJobs(
  plan: SubscriptionPlan,
  jobsThisMonth: number,
): number {
  const included = HARBOUR_PLANS[plan].jobsIncluded;
  return included === null ? 0 : Math.max(0, jobsThisMonth - included);
}

/**
 * The Harbour plan a licence from the account service names, such as `desk`, or
 * null for a plan Harbour does not know.
 */
export function planOfLicence(plan: string): SubscriptionPlan | null {
  const key = plan.trim().toUpperCase();
  return (SUBSCRIPTION_PLANS as readonly string[]).includes(key)
    ? (key as SubscriptionPlan)
    : null;
}
