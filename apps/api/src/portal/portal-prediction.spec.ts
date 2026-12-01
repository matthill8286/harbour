import { PortalService } from './portal.service';

const user = { id: 'u1', organisationId: 'org1', customerId: 'c1' } as never;
const job = {
  id: 'j1',
  status: 'NEW',
  routeId: 'r1',
  expectedDeliveryDate: null,
  createdAt: new Date('2026-11-01T00:00:00Z'),
};
const prediction = {
  date: new Date('2026-12-20T00:00:00Z'),
  earliest: new Date('2026-12-15T00:00:00Z'),
  latest: new Date('2026-12-28T00:00:00Z'),
  estimate: true,
  basis: 'An internal explanation',
  daysLate: 9,
  late: true,
  delayedBy: { id: 's1', name: 'Registration' },
};

function make(customerPortalSettings: unknown) {
  const predictions = {
    forJobs: jest.fn().mockResolvedValue(new Map([['j1', prediction]])),
  };
  const prisma = {
    organisationSettings: {
      findUnique: jest.fn().mockResolvedValue({ customerPortalSettings }),
    },
  };
  const service = new PortalService(
    prisma as never,
    {} as never,
    {} as never,
    {} as never,
    predictions as never,
  ) as unknown as {
    predictedDelivery: (
      user: never,
      job: unknown,
      route: unknown,
    ) => Promise<unknown>;
  };
  return { service, predictions };
}

describe("a customer's predicted delivery date", () => {
  it('is not worked out or sent until the workspace switches it on', async () => {
    for (const settings of [null, {}, { showPredictedDelivery: false }]) {
      const { service, predictions } = make(settings);
      await expect(
        service.predictedDelivery(user, job, { stages: [] }),
      ).resolves.toBeNull();
      expect(predictions.forJobs).not.toHaveBeenCalled();
    }
  });

  it('is the dates only: what it rests on and what is late stay with staff', async () => {
    const { service } = make({ showPredictedDelivery: true });
    const shown = await service.predictedDelivery(user, job, { stages: [] });
    expect(shown).toEqual({
      date: prediction.date,
      earliest: prediction.earliest,
      latest: prediction.latest,
      estimate: true,
    });
    expect(JSON.stringify(shown)).not.toMatch(
      /internal|Registration|daysLate|delayedBy|basis/i,
    );
  });
});
