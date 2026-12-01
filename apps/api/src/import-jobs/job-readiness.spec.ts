import {
  customerJourney,
  customerProgress,
  readinessSummary,
  stageReadiness,
  UK_CYPRUS_ROUTE_SEED,
  type RouteWorkflow,
} from '@vip/shared';
import {
  jobReadiness,
  needsAttention,
  type ReadinessJob,
} from './job-readiness';

/** The seeded UK → Cyprus route, with its default requirements. */
const route: Pick<RouteWorkflow, 'stages'> = {
  stages: UK_CYPRUS_ROUTE_SEED.stages.map((stage, index) => ({
    id: `stage-${index}`,
    name: stage.name,
    customerName: stage.customerName,
    customerVisible: stage.customerVisible,
    requiredDocuments: [...stage.requiredDocuments],
    requiredFields: [...stage.requiredFields],
    statuses: stage.statuses.map((status) => ({ ...status })),
  })),
};

const job = (overrides: Partial<ReadinessJob> = {}): ReadinessJob => ({
  status: 'NEW',
  registrationCountry: null,
  expectedDeliveryDate: null,
  vehicle: {
    vin: null,
    ukRegistration: 'KN19 XPL',
    make: 'BMW',
    model: null,
    colour: null,
    year: null,
  },
  documents: [],
  ...overrides,
});

describe('a job against its next stage', () => {
  it('lists the documents and details the next stage needs', () => {
    const readiness = jobReadiness(route, job());
    expect(readiness).toEqual({
      nextStage: { id: 'stage-1', name: 'Registration' },
      ready: false,
      atStageEnd: false,
      missing: [
        { kind: 'document', key: 'V5C', label: 'V5C' },
        {
          kind: 'document',
          key: 'PURCHASE_INVOICE',
          label: 'Purchase invoice',
        },
        { kind: 'field', key: 'vin', label: 'VIN' },
        { kind: 'field', key: 'model', label: 'Model' },
      ],
    });
    expect(readinessSummary(readiness)).toBe(
      'Needs V5C, Purchase invoice, VIN and Model before Registration.',
    );
  });

  it('is ready once it holds them, however many documents it has', () => {
    const readiness = jobReadiness(
      route,
      job({
        status: 'IN_TRANSIT_UK',
        vehicle: {
          vin: 'WBA8E9C50KK416532',
          ukRegistration: 'KN19 XPL',
          make: 'BMW',
          model: '320d',
          colour: null,
          year: null,
        },
        documents: [
          { type: 'V5C' },
          { type: 'PURCHASE_INVOICE' },
          { type: 'V5C' },
          { type: 'OTHER' },
        ],
      }),
    );
    expect(readiness).toMatchObject({
      ready: true,
      missing: [],
      atStageEnd: true,
    });
    expect(readinessSummary(readiness)).toBe('Ready for Registration.');
  });

  it('checks the stage after the one the job is in, not a later one', () => {
    const readiness = jobReadiness(route, job({ status: 'AT_GREECE' }));
    expect(readiness.nextStage?.name).toBe('Shipping');
    expect(readiness.missing).toEqual([
      { kind: 'document', key: 'TRANSPORT', label: 'Transport document' },
    ]);
    expect(readiness.atStageEnd).toBe(true);
  });

  it('counts a blank detail as missing', () => {
    const readiness = jobReadiness(
      route,
      job({
        status: 'REGISTERED',
        registrationCountry: '  ',
        documents: [{ type: 'REGISTRATION' }],
      }),
    );
    expect(readiness.missing).toEqual([
      {
        kind: 'field',
        key: 'registrationCountry',
        label: 'Registration country',
      },
    ]);
  });

  it('has nothing to check in the last stage, when closed, or off the route', () => {
    for (const status of [
      'ARRIVED_CYPRUS',
      'COMPLETED',
      'CANCELLED',
      'A_STATUS_FROM_ANOTHER_ROUTE',
    ]) {
      expect(jobReadiness(route, job({ status }))).toEqual({
        nextStage: null,
        ready: true,
        missing: [],
        atStageEnd: false,
      });
    }
    expect(jobReadiness(null, job()).ready).toBe(true);
  });

  it('is ready when the next stage requires nothing', () => {
    const plain = {
      stages: route.stages.map((stage) => ({
        ...stage,
        requiredDocuments: [],
        requiredFields: [],
      })),
    };
    expect(
      stageReadiness(plain, { status: 'NEW', documentTypes: [], values: {} }),
    ).toMatchObject({ ready: true, nextStage: { name: 'Registration' } });
  });
});

describe('a not-ready job on the Board', () => {
  const now = new Date('2026-12-01T09:00:00Z');
  const notReady = jobReadiness(route, job());
  const atEnd = jobReadiness(route, job({ status: 'IN_TRANSIT_UK' }));

  it('is listed when its next move enters the stage it is not ready for', () => {
    expect(needsAttention(atEnd, null, now)).toBe(true);
  });

  it('is listed when delivery is expected within three days', () => {
    expect(
      needsAttention(notReady, new Date('2026-12-04T08:00:00Z'), now),
    ).toBe(true);
    expect(
      needsAttention(notReady, new Date('2026-12-05T10:00:00Z'), now),
    ).toBe(false);
    expect(needsAttention(notReady, null, now)).toBe(false);
  });

  it('is listed when it is predicted to enter that stage within three days', () => {
    expect(
      needsAttention(notReady, null, now, new Date('2026-12-03T09:00:00Z')),
    ).toBe(true);
    expect(
      needsAttention(notReady, null, now, new Date('2026-12-09T09:00:00Z')),
    ).toBe(false);
    // A far stage date does not hide a delivery that is expected this week.
    expect(
      needsAttention(
        notReady,
        new Date('2026-12-02T09:00:00Z'),
        now,
        new Date('2026-12-09T09:00:00Z'),
      ),
    ).toBe(true);
  });

  it('is never listed when it is ready', () => {
    const ready = jobReadiness(route, job({ status: 'ARRIVED_CYPRUS' }));
    expect(needsAttention(ready, now, now)).toBe(false);
  });
});

describe('the customer portal', () => {
  it("is given no stage requirement in a job's progress or journey", () => {
    const shown = JSON.stringify([
      customerProgress(route, 'NEW'),
      customerJourney(route, 'NEW'),
    ]);
    expect(shown).not.toMatch(/required|V5C|PURCHASE_INVOICE|vin/i);
  });
});
