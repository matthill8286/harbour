/**
 * Proves which fields each AI feature sends to the model. A new field in any
 * request fails here, so adding one is a decision and not an accident. No
 * cost, charge, supplier, margin or internal note is in any of them.
 */
import { ConfigService } from '@nestjs/config';
import { DashboardService } from '../dashboard/dashboard.service';
import { ImportJobsService } from '../import-jobs/import-jobs.service';

type Sent = { system: string; user: string };

const user = { id: 'u1', organisationId: 'org1' } as never;
const none = {} as never;

/** Stands in for the workspace gate and keeps what it was asked to send. */
function capture() {
  const sent: Array<{ organisationId: string; input: Sent }> = [];
  const ai = {
    provider: () => 'anthropic',
    completeJson: jest.fn((organisationId: string, input: Sent) => {
      sent.push({ organisationId, input });
      return Promise.resolve({});
    }),
    completeText: jest.fn((organisationId: string, input: Sent) => {
      sent.push({ organisationId, input });
      return Promise.resolve({ text: 'draft', source: 'anthropic' });
    }),
  };
  const payload = () =>
    JSON.parse(sent[0].input.user) as {
      alerts: Array<Record<string, unknown>>;
    };
  return { ai, sent, payload };
}

const FORBIDDEN =
  /cost|charge|supplier|margin|price|internal|imei|email|phone/i;

/** Every key in the payload, at any depth. */
function keysOf(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(keysOf);
  if (value && typeof value === 'object') {
    return Object.entries(value).flatMap(([key, inner]) => [
      key,
      ...keysOf(inner),
    ]);
  }
  return [];
}

describe('what each AI feature sends to the model', () => {
  it('a customer update draft sends the reference, stage, vehicle and the request', async () => {
    const { ai, sent, payload } = capture();
    const findFirst = jest.fn().mockResolvedValue({
      reference: 'IMP-0042',
      status: 'COLLECTED',
      routeId: null,
      vehicle: {
        make: 'Toyota',
        model: 'Alphard',
        variant: null,
        ukRegistration: 'AB12 CDE',
      },
    });
    const service = new ImportJobsService(
      { importJob: { findFirst } } as never,
      none,
      none,
      none,
      none,
      none,
      { workflowFor: () => Promise.resolve({ stages: [] }) } as never,
      ai as never,
    );
    await service.draftCustomerNote(user, 'j1', {
      intent: 'Tell them it was collected',
    });

    expect(sent[0].organisationId).toBe('org1');
    expect(Object.keys(payload()).sort()).toEqual([
      'intent',
      'reference',
      'statusLabel',
      'tone',
      'vehicleSummary',
    ]);
    // Only these columns are read for the draft, so nothing else can be sent.
    const read = (findFirst.mock.calls as Array<[{ select: object }]>)[0][0];
    expect(Object.keys(read.select).sort()).toEqual([
      'reference',
      'routeId',
      'status',
      'vehicle',
    ]);
    expect(keysOf(payload()).filter((key) => FORBIDDEN.test(key))).toEqual([]);
  });

  it('a route suggestion sends the stage, the last position and the route templates', async () => {
    const { ai, payload } = capture();
    const template = {
      id: 't1',
      code: 'CENTRAL',
      name: 'Central',
      waypoints: [{ latitude: 51.5, longitude: -0.1, name: 'Depot' }],
    };
    const service = new ImportJobsService(
      {
        importJob: {
          findFirst: jest.fn().mockResolvedValue({
            id: 'j1',
            status: 'COLLECTED',
            routeTemplateId: 't1',
            routeTemplate: template,
            locationEvents: [{ latitude: 50.1, longitude: 1.2 }],
          }),
        },
      } as never,
      none,
      none,
      none,
      none,
      { list: () => Promise.resolve([template]) } as never,
      none,
      ai as never,
    );
    await service.recommendRoute(user, 'j1');

    expect(Object.keys(payload()).sort()).toEqual([
      'currentTemplate',
      'currentTemplateId',
      'lastPing',
      'status',
      'templates',
    ]);
    expect([...new Set(keysOf(payload()))].sort()).toEqual([
      'code',
      'currentTemplate',
      'currentTemplateId',
      'id',
      'lastPing',
      'latitude',
      'longitude',
      'name',
      'sampleWaypoints',
      'status',
      'templates',
      'waypointCount',
    ]);
  });

  it('a Board triage note sends the alert, the job reference and the tracker serial', async () => {
    const { ai, sent, payload } = capture();
    const service = new DashboardService(
      none,
      {} as ConfigService,
      ai as never,
      none,
    ) as unknown as {
      askForPolish: (organisationId: string, alerts: unknown[]) => unknown;
    };
    await service.askForPolish('org1', [
      {
        kind: 'TRACKER_SILENT',
        importJobId: 'j1',
        reference: 'IMP-0042',
        title: 'Tracker silent',
        detail: 'No position for 9 hours',
        trackerSerial: 'TAT-001',
        aiSummary: 'Check the tracker',
        customerName: 'never sent',
        severity: 'high',
      },
    ]);

    expect(sent[0].organisationId).toBe('org1');
    expect(Object.keys(payload().alerts[0]).sort()).toEqual([
      'detail',
      'heuristicSummary',
      'importJobId',
      'kind',
      'reference',
      'title',
      'trackerSerial',
    ]);
    expect(sent[0].input.user).not.toContain('never sent');
  });
});
