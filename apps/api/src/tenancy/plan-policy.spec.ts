import { ForbiddenException } from '@nestjs/common';
import { extraJobs, planIncludesGps } from '@vip/shared';
import {
  assertPlanIncludesGps,
  assertWithinPlan,
  PLAN_LIMITS,
  type PlanLimitTable,
} from './plan-policy';

const database = (plan = 'STARTER') => ({
  subscription: { findUnique: jest.fn().mockResolvedValue({ plan }) },
});
/** A table with no plan limits, for checking a licence's limit on its own. */
const NO_LIMITS: PlanLimitTable = {
  STARTER: { importJobsPerMonth: null, activeStaff: null },
  DESK: { importJobsPerMonth: null, activeStaff: null },
  NETWORK: { importJobsPerMonth: null, activeStaff: null },
};
const limited: PlanLimitTable = {
  ...NO_LIMITS,
  STARTER: { importJobsPerMonth: null, activeStaff: 2 },
};

describe('plan limits', () => {
  it('caps team members on Starter and Desk, and never caps jobs', () => {
    expect(PLAN_LIMITS).toEqual({
      STARTER: { importJobsPerMonth: null, activeStaff: 3 },
      DESK: { importJobsPerMonth: null, activeStaff: 10 },
      NETWORK: { importJobsPerMonth: null, activeStaff: null },
    });
  });

  it('asks the database nothing while no plan has a limit', async () => {
    const db = database();
    const used = jest.fn();
    await assertWithinPlan(db as never, 'org', 'importJobsPerMonth', used);
    expect(db.subscription.findUnique).not.toHaveBeenCalled();
    expect(used).not.toHaveBeenCalled();
  });

  it('allows up to a defined limit and refuses past it', async () => {
    const check = (used: number, plan?: string) =>
      assertWithinPlan(
        database(plan) as never,
        'org',
        'activeStaff',
        () => used,
        limited,
      );
    await expect(check(2)).resolves.toBeUndefined();
    await expect(check(3)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(check(3, 'DESK')).resolves.toBeUndefined();
  });

  describe("with a licence's own limit", () => {
    it('applies it where the plan sets none, without reading the subscription', async () => {
      const db = database();
      await expect(
        assertWithinPlan(
          db as never,
          'org',
          'activeStaff',
          () => 3,
          NO_LIMITS,
          3,
        ),
      ).resolves.toBeUndefined();
      await expect(
        assertWithinPlan(
          db as never,
          'org',
          'activeStaff',
          () => 4,
          NO_LIMITS,
          3,
        ),
      ).rejects.toMatchObject({ response: { code: 'plan_limit_reached' } });
      expect(db.subscription.findUnique).not.toHaveBeenCalled();
    });

    it('applies the lower of the plan and the licence', async () => {
      const within = (used: number, licenceLimit: number | null) =>
        assertWithinPlan(
          database() as never,
          'org',
          'activeStaff',
          () => used,
          limited,
          licenceLimit,
        );
      await expect(within(2, 5)).resolves.toBeUndefined();
      await expect(within(3, 5)).rejects.toBeInstanceOf(ForbiddenException);
      await expect(within(2, 1)).rejects.toBeInstanceOf(ForbiddenException);
      await expect(within(2, null)).resolves.toBeUndefined();
    });

    it('counts monthly import jobs against the licence', async () => {
      await expect(
        assertWithinPlan(
          database() as never,
          'org',
          'importJobsPerMonth',
          () => 21,
          PLAN_LIMITS,
          20,
        ),
      ).rejects.toMatchObject({
        response: { message: 'Your plan allows 20 new import jobs a month.' },
      });
    });
  });
});

describe('the agreed plans', () => {
  it('refuse a fourth team member on Starter and allow ten on Desk', async () => {
    const staff = (plan: string, used: number) =>
      assertWithinPlan(
        database(plan) as never,
        'org',
        'activeStaff',
        () => used,
      );
    await expect(staff('STARTER', 3)).resolves.toBeUndefined();
    await expect(staff('STARTER', 4)).rejects.toMatchObject({
      response: {
        code: 'plan_limit_reached',
        message: 'Your plan allows 3 team members.',
      },
    });
    await expect(staff('DESK', 10)).resolves.toBeUndefined();
    await expect(staff('DESK', 11)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(staff('NETWORK', 500)).resolves.toBeUndefined();
  });

  it('never refuse a job: one over the allowance costs extra', async () => {
    await expect(
      assertWithinPlan(
        database('STARTER') as never,
        'org',
        'importJobsPerMonth',
        () => 400,
      ),
    ).resolves.toBeUndefined();
    expect(extraJobs('STARTER', 30)).toBe(5);
    expect(extraJobs('DESK', 75)).toBe(0);
    expect(extraJobs('NETWORK', 9_999)).toBe(0);
  });
});

describe('live GPS tracking', () => {
  const subscription = (plan: string, status = 'ACTIVE') => ({
    subscription: { findUnique: jest.fn().mockResolvedValue({ plan, status }) },
  });

  it('is in Desk and Network, and during any trial', async () => {
    await expect(
      assertPlanIncludesGps(subscription('DESK') as never, 'org'),
    ).resolves.toBeUndefined();
    await expect(
      assertPlanIncludesGps(subscription('NETWORK') as never, 'org'),
    ).resolves.toBeUndefined();
    await expect(
      assertPlanIncludesGps(subscription('STARTER', 'TRIAL') as never, 'org'),
    ).resolves.toBeUndefined();
    expect(planIncludesGps(null)).toBe(true);
  });

  it('is allowed on any plan when the licence grants it', async () => {
    const db = subscription('STARTER');
    await expect(
      assertPlanIncludesGps(db as never, 'org', true),
    ).resolves.toBeUndefined();
    expect(db.subscription.findUnique).not.toHaveBeenCalled();
    await expect(
      assertPlanIncludesGps(subscription('STARTER') as never, 'org', false),
    ).rejects.toMatchObject({
      response: { code: 'plan_feature' },
    });
  });

  it('is refused on a paid Starter plan', async () => {
    await expect(
      assertPlanIncludesGps(subscription('STARTER') as never, 'org'),
    ).rejects.toMatchObject({
      response: { code: 'plan_feature' },
    });
  });
});
