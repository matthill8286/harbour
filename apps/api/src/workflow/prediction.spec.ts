import {
  LATE_WARNING_DAYS,
  predictDelivery,
  UK_CYPRUS_ROUTE_SEED,
  type RouteWorkflow,
  type StatusDuration,
} from '@vip/shared';
import {
  portalShowsPrediction,
  withPrediction,
} from '../organisations/portal-settings';

const route: Pick<RouteWorkflow, 'stages'> = {
  stages: UK_CYPRUS_ROUTE_SEED.stages.map((stage, index) => ({
    ...stage,
    id: `stage-${index}`,
    statuses: [...stage.statuses],
  })),
};
const now = new Date('2026-12-01T09:00:00Z');
const DAY = 86_400_000;
const daysFromNow = (date: Date) => (date.getTime() - now.getTime()) / DAY;
const ago = (days: number) => new Date(now.getTime() - days * DAY);
const ahead = (days: number) => new Date(now.getTime() + days * DAY);

/** Every status measured from ten jobs: 1 day quick, 2 typical, 4 slow. */
const history: Record<string, StatusDuration> = Object.fromEntries(
  route.stages
    .flatMap((stage) => stage.statuses)
    .map((status) => [
      status.code,
      { quick: 1, typical: 2, slow: 4, samples: 10 },
    ]),
);

describe('a job in a workspace with history', () => {
  it("is predicted from the workspace's own times, with a range", () => {
    // At SHIPPING_TO_CYPRUS for half a day. Ahead: the rest of it, then ARRIVED_CYPRUS.
    const prediction = predictDelivery(route, {
      status: 'SHIPPING_TO_CYPRUS',
      statusSince: ago(0.5),
      expectedDeliveryDate: null,
      measured: history,
      now,
    })!;
    expect(daysFromNow(prediction.date)).toBeCloseTo(1.5 + 2);
    expect(daysFromNow(prediction.earliest)).toBeCloseTo(0.5 + 1);
    expect(daysFromNow(prediction.latest)).toBeCloseTo(3.5 + 4);
    expect(prediction.estimate).toBe(false);
    expect(prediction.basis).toMatch(/past jobs/);
    expect(prediction).toMatchObject({
      daysLate: null,
      late: false,
      delayedBy: null,
    });
  });

  it('is not given negative days when it has overstayed its status', () => {
    const prediction = predictDelivery(route, {
      status: 'ARRIVED_CYPRUS',
      statusSince: ago(30),
      expectedDeliveryDate: null,
      measured: history,
      now,
    })!;
    // Nothing lies between here and the last status, so it is a day away.
    expect(daysFromNow(prediction.date)).toBeCloseTo(1);
    expect(prediction.earliest.getTime()).toBeLessThanOrEqual(
      prediction.date.getTime(),
    );
    expect(prediction.latest.getTime()).toBeGreaterThanOrEqual(
      prediction.date.getTime(),
    );
  });
});

describe('a job in a workspace without history', () => {
  it("uses the platform's typical times and says it is an estimate", () => {
    const prediction = predictDelivery(route, {
      status: 'AT_GREECE',
      statusSince: now,
      expectedDeliveryDate: null,
      measured: {},
      now,
    })!;
    // AT_GREECE 2 days, SHIPPING_TO_CYPRUS 4, ARRIVED_CYPRUS 2.
    expect(daysFromNow(prediction.date)).toBeCloseTo(8);
    expect(prediction.estimate).toBe(true);
    expect(prediction.basis).toMatch(/estimate/);
  });

  it('counts a status with too few past jobs as an estimate', () => {
    const prediction = predictDelivery(route, {
      status: 'AT_GREECE',
      statusSince: now,
      expectedDeliveryDate: null,
      measured: {
        ...history,
        SHIPPING_TO_CYPRUS: { quick: 1, typical: 1, slow: 1, samples: 4 },
      },
      now,
    })!;
    expect(prediction.estimate).toBe(true);
    // Its own 2 days, the platform's 4 for shipping, its own 2.
    expect(daysFromNow(prediction.date)).toBeCloseTo(8);
  });
});

describe('GPS', () => {
  const input = {
    status: 'IN_TRANSIT_TO_GREECE',
    statusSince: now,
    expectedDeliveryDate: null,
    measured: history,
    now,
  };

  it('changes nothing for a job with no GPS', () => {
    const without = predictDelivery(route, input)!;
    const absent = predictDelivery(route, {
      ...input,
      nearDestination: false,
    })!;
    expect(without).toEqual(absent);
    expect(daysFromNow(without.date)).toBeCloseTo(8);
  });

  it('brings the date in when the vehicle is at its destination', () => {
    const near = predictDelivery(route, { ...input, nearDestination: true })!;
    expect(daysFromNow(near.date)).toBeCloseTo(2);
    expect(near.basis).toMatch(/GPS/);
    expect(near.earliest.getTime()).toBeLessThanOrEqual(near.date.getTime());
    expect(near.latest.getTime()).toBeGreaterThanOrEqual(near.date.getTime());
  });
});

describe('a late job', () => {
  it('is warned about only past the limit, and names the stage holding it up', () => {
    const base = {
      status: 'REGISTRATION_IN_PROGRESS',
      measured: history,
      now,
    };
    // Overstayed registration: 9 days where a slow job takes 4. 1 day left there, then 5 statuses of 2 days = 11 ahead.
    const late = predictDelivery(route, {
      ...base,
      statusSince: ago(9),
      expectedDeliveryDate: ahead(11 - LATE_WARNING_DAYS - 1),
    })!;
    expect(late).toMatchObject({
      daysLate: LATE_WARNING_DAYS + 1,
      late: true,
      delayedBy: { id: 'stage-1', name: 'Registration' },
    });
    const onTime = predictDelivery(route, {
      ...base,
      statusSince: ago(9),
      expectedDeliveryDate: ahead(11 - LATE_WARNING_DAYS),
    })!;
    expect(onTime).toMatchObject({
      daysLate: LATE_WARNING_DAYS,
      late: false,
      delayedBy: null,
    });
  });

  it('names the longest wait still ahead when the job is not stuck', () => {
    const prediction = predictDelivery(route, {
      status: 'NEW',
      statusSince: now,
      expectedDeliveryDate: ahead(2),
      measured: {},
      now,
    })!;
    // The platform's longest typical time is registration, at 7 days.
    expect(prediction.late).toBe(true);
    expect(prediction.delayedBy).toEqual({
      id: 'stage-1',
      name: 'Registration',
    });
  });
});

describe('the stages ahead', () => {
  it('each get the date the job is likely to move into them', () => {
    // At CONFIRMED for a day, with 2 typical days at every status.
    const prediction = predictDelivery(route, {
      status: 'CONFIRMED',
      statusSince: ago(1),
      expectedDeliveryDate: null,
      measured: history,
      now,
    })!;
    // 1 day left here, then READY_FOR_COLLECTION, COLLECTED and IN_TRANSIT_UK.
    expect(
      prediction.stages.map((stage) => [
        stage.name,
        Math.round(daysFromNow(stage.entersOn)),
      ]),
    ).toEqual([
      ['Registration', 7],
      ['Greece', 13],
      ['Shipping', 17],
      ['Cyprus', 19],
    ]);
    // The job's own stage is not ahead of it.
    expect(prediction.stages.map((stage) => stage.name)).not.toContain('UK');
  });

  it('end with delivery, when only the last status is left in the last stage', () => {
    const prediction = predictDelivery(route, {
      status: 'SHIPPING_TO_CYPRUS',
      statusSince: now,
      expectedDeliveryDate: null,
      measured: history,
      now,
    })!;
    expect(prediction.stages.map((stage) => stage.name)).toEqual(['Cyprus']);
    expect(daysFromNow(prediction.stages[0].entersOn)).toBeCloseTo(2);
    expect(prediction.stages[0].entersOn.getTime()).toBeLessThanOrEqual(
      prediction.date.getTime(),
    );
  });

  it('are never after a delivery that GPS has brought in', () => {
    const prediction = predictDelivery(route, {
      status: 'IN_TRANSIT_TO_GREECE',
      statusSince: now,
      expectedDeliveryDate: null,
      measured: history,
      nearDestination: true,
      now,
    })!;
    for (const stage of prediction.stages) {
      expect(stage.entersOn.getTime()).toBeLessThanOrEqual(
        prediction.date.getTime(),
      );
    }
  });
});

describe("the workspace's late limit", () => {
  const input = {
    status: 'SHIPPING_TO_CYPRUS',
    statusSince: now,
    // 2 days here and 2 at ARRIVED_CYPRUS: delivery in 4 days, expected today.
    expectedDeliveryDate: now,
    measured: history,
    now,
  };

  it('is three days unless set', () => {
    expect(predictDelivery(route, input)).toMatchObject({
      daysLate: 4,
      late: true,
    });
    expect(
      predictDelivery(route, { ...input, lateWarningDays: -1 }),
    ).toMatchObject({ late: true });
  });

  it('widens or narrows the warning', () => {
    expect(
      predictDelivery(route, { ...input, lateWarningDays: 7 }),
    ).toMatchObject({ daysLate: 4, late: false, delayedBy: null });
    expect(
      predictDelivery(route, {
        ...input,
        expectedDeliveryDate: ahead(3),
        lateWarningDays: 0,
      }),
    ).toMatchObject({ daysLate: 1, late: true });
  });
});

describe('no prediction', () => {
  it.each([
    'COMPLETED',
    'CANCELLED',
    'READY_FOR_CUSTOMER_COLLECTION',
    'UNKNOWN',
  ])('for a job at %s', (status) => {
    expect(
      predictDelivery(route, {
        status,
        statusSince: now,
        expectedDeliveryDate: null,
        measured: history,
        now,
      }),
    ).toBeNull();
  });
});

describe('the portal setting', () => {
  it('is off until switched on, and keeps other settings', () => {
    expect(portalShowsPrediction(null)).toBe(false);
    expect(portalShowsPrediction({ showPredictedDelivery: 'yes' })).toBe(false);
    expect(portalShowsPrediction([true])).toBe(false);
    const on = withPrediction({ other: 1 }, true);
    expect(on).toEqual({ other: 1, showPredictedDelivery: true });
    expect(portalShowsPrediction(on)).toBe(true);
    expect(portalShowsPrediction(withPrediction(on, false))).toBe(false);
  });
});
