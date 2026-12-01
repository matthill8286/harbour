import { composeBriefingEmail } from '../integrations/account-email';
import {
  localDateAndHour,
  readNotificationSettings,
  withNotificationSettings,
} from '../organisations/notification-settings';
import {
  buildBriefing,
  briefingIsEmpty,
  type BriefingSource,
} from './briefing';
import { BriefingService } from './briefing.service';

const empty: BriefingSource = {
  lateJobs: [],
  lateJobCount: 0,
  notReadyJobs: [],
  notReadyJobCount: 0,
  opsAlerts: [],
  opsAlertCount: 0,
  overdueTaskCount: 0,
};
const busy: BriefingSource = {
  lateJobs: [
    {
      id: 'j1',
      reference: 'CY-1',
      daysLate: 9,
      delayedBy: { name: 'Registration' },
    },
  ],
  lateJobCount: 12,
  notReadyJobs: [
    {
      id: 'j2',
      reference: 'CY-2',
      nextStage: { name: 'Registration' },
      missing: [
        { kind: 'document', label: 'V5C' },
        { kind: 'field', label: 'VIN' },
      ],
    },
    {
      id: 'j3',
      reference: 'CY-3',
      nextStage: { name: 'Greece' },
      missing: [{ kind: 'field', label: 'Registration country' }],
    },
  ],
  notReadyJobCount: 2,
  opsAlerts: [
    {
      importJobId: 'j4',
      reference: 'CY-4',
      title: 'Tracker quiet for 3 days',
      aiSummary:
        'Why it matters: it went quiet. Next: open Tracking and sync the unit.',
    },
  ],
  opsAlertCount: 1,
  overdueTaskCount: 3,
};

describe('the briefing', () => {
  it('is empty on an empty morning', () => {
    expect(briefingIsEmpty(buildBriefing(empty, 0))).toBe(true);
  });

  it('is not empty when only a drafted update is waiting', () => {
    expect(briefingIsEmpty(buildBriefing(empty, 1))).toBe(false);
  });

  it('gives each job on a busy morning one problem and one next step', () => {
    const briefing = buildBriefing(busy, 2);
    expect(briefingIsEmpty(briefing)).toBe(false);
    expect(briefing.late).toEqual([
      {
        jobId: 'j1',
        reference: 'CY-1',
        problem:
          'Predicted 9 days later than expected, waiting at Registration.',
        next: 'Update the expected delivery date, or send the customer the drafted update.',
      },
    ]);
    expect(briefing.notReady).toEqual([
      {
        jobId: 'j2',
        reference: 'CY-2',
        problem: 'Needs V5C and VIN before Registration.',
        next: 'Upload the missing documents in the Files tab.',
      },
      {
        jobId: 'j3',
        reference: 'CY-3',
        problem: 'Needs Registration country before Greece.',
        next: 'Fill in the missing details on the job.',
      },
    ]);
    // The triage note's own next step is reused.
    expect(briefing.stuck[0]).toMatchObject({
      problem: 'Tracker quiet for 3 days.',
      next: 'open Tracking and sync the unit.',
    });
    expect(briefing).toMatchObject({
      lateCount: 12,
      notReadyCount: 2,
      stuckCount: 1,
      overdueTaskCount: 3,
      updatesWaiting: 2,
    });
  });
});

describe('the briefing email', () => {
  const email = composeBriefingEmail({
    brandName: 'Demo Imports',
    boardUrl: 'https://harbour.test/',
    jobUrl: (id) => `https://harbour.test/jobs/${id}`,
    sections: [
      {
        heading: 'Predicted late',
        total: 12,
        items: [
          {
            jobId: 'j1',
            reference: 'CY-1 <b>',
            problem: 'Nine days late.',
            next: 'Update the date.',
          },
        ],
      },
      { heading: 'Not ready to move', total: 0, items: [] },
    ],
    notes: ['3 tasks are overdue.'],
  });

  it('counts the jobs, lists them with links and leaves out empty sections', () => {
    expect(email.subject).toBe('12 jobs need attention today');
    expect(email.text).toContain('Predicted late (12)');
    expect(email.text).toContain(
      '- CY-1 <b>: Nine days late. Next: Update the date.',
    );
    expect(email.text).toContain('And 11 more on the Board.');
    expect(email.text).toContain('3 tasks are overdue.');
    expect(email.text).not.toContain('Not ready to move');
    expect(email.html).toContain('href="https://harbour.test/jobs/j1"');
    // What a job is called is text, never markup.
    expect(email.html).toContain('CY-1 &lt;b&gt;');
  });
});

describe('the briefing settings', () => {
  it('are off, at eight, with nothing sending by itself, until set', () => {
    expect(readNotificationSettings(null)).toEqual({
      briefingEnabled: false,
      briefingHour: 8,
      autoSendStatuses: [],
      lateWarningDays: 3,
    });
    expect(
      readNotificationSettings({
        briefingEnabled: 'yes',
        briefingHour: 99,
        autoSendStatuses: ['A', 'A', 7],
        lateWarningDays: 61,
      }),
    ).toEqual({
      briefingEnabled: false,
      briefingHour: 8,
      autoSendStatuses: ['A'],
      lateWarningDays: 3,
    });
    expect(readNotificationSettings({ lateWarningDays: 10 })).toMatchObject({
      lateWarningDays: 10,
    });
  });

  it('change one at a time and keep the rest', () => {
    const on = withNotificationSettings(
      { other: 1 },
      { briefingEnabled: true },
    );
    expect(on).toEqual({
      other: 1,
      briefingEnabled: true,
      briefingHour: 8,
      autoSendStatuses: [],
      lateWarningDays: 3,
    });
    expect(
      withNotificationSettings(on, {
        briefingHour: 6,
        briefingEnabled: undefined,
      }),
    ).toMatchObject({ briefingEnabled: true, briefingHour: 6 });
  });

  it("reads the date and hour in the workspace's own timezone", () => {
    const now = new Date('2026-12-01T22:30:00Z');
    expect(localDateAndHour(now, 'Europe/London')).toEqual({
      date: '2026-12-01',
      hour: 22,
    });
    expect(localDateAndHour(now, 'Asia/Nicosia')).toEqual({
      date: '2026-12-02',
      hour: 0,
    });
    expect(localDateAndHour(now, 'Not/AZone')).toEqual({
      date: '2026-12-01',
      hour: 22,
    });
  });
});

describe('the morning run', () => {
  const at = (iso: string) => new Date(iso);

  function make(options: {
    board?: BriefingSource;
    settings?: unknown;
    lastBriefingOn?: string | null;
    waiting?: number;
    claimed?: number;
  }) {
    const prisma = {
      organisation: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'org1',
            timezone: 'Europe/London',
            settings: {
              notificationSettings: options.settings ?? {
                briefingEnabled: true,
                briefingHour: 8,
              },
              lastBriefingOn: options.lastBriefingOn ?? null,
            },
          },
        ]),
      },
      organisationSettings: {
        updateMany: jest
          .fn()
          .mockResolvedValue({ count: options.claimed ?? 1 }),
      },
    };
    const dashboard = {
      get: jest.fn().mockResolvedValue({
        ...(options.board ?? empty),
        lateJobs: (options.board ?? empty).lateJobs.map((job) => ({
          ...job,
          earliest: at('2026-12-10T00:00:00Z'),
          latest: at('2026-12-14T00:00:00Z'),
        })),
      }),
    };
    const drafts = {
      forPredictedLate: jest.fn().mockResolvedValue(null),
      waiting: jest
        .fn()
        .mockResolvedValue({ shown: [], total: options.waiting ?? 0 }),
    };
    const notifications = { sendBriefing: jest.fn().mockResolvedValue(2) };
    const service = new BriefingService(
      prisma as never,
      dashboard as never,
      drafts as never,
      notifications as never,
    );
    return { service, prisma, dashboard, drafts, notifications };
  }

  it('sends nothing on an empty morning, and does not look again that day', async () => {
    const { service, prisma, notifications } = make({});
    await expect(service.runDue(at('2026-12-01T08:05:00Z'))).resolves.toEqual({
      sent: 0,
      quiet: 1,
    });
    expect(notifications.sendBriefing).not.toHaveBeenCalled();
    expect(prisma.organisationSettings.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: { lastBriefingOn: '2026-12-01' } }),
    );
  });

  it('drafts the late updates and emails the team on a busy morning', async () => {
    const { service, drafts, notifications } = make({
      board: busy,
      waiting: 1,
    });
    await expect(service.runDue(at('2026-12-01T08:05:00Z'))).resolves.toEqual({
      sent: 1,
      quiet: 0,
    });
    expect(drafts.forPredictedLate).toHaveBeenCalledWith(
      'org1',
      'j1',
      expect.objectContaining({
        earliest: at('2026-12-10T00:00:00Z'),
        latest: at('2026-12-14T00:00:00Z'),
      }),
    );
    const [organisationId, sent] = notifications.sendBriefing.mock.calls[0] as [
      string,
      { sections: Array<{ heading: string; total: number }>; notes: string[] },
    ];
    expect(organisationId).toBe('org1');
    expect(sent.sections.map((s) => [s.heading, s.total])).toEqual([
      ['Predicted late', 12],
      ['Not ready to move', 2],
      ['Trackers to check', 1],
    ]);
    expect(sent.notes).toEqual([
      '3 tasks are overdue.',
      '1 customer update is drafted and waiting for you to send.',
    ]);
  });

  it.each([
    ['it is switched off', { settings: {} }, '2026-12-01T09:00:00Z'],
    ['its hour has not come', {}, '2026-12-01T07:59:00Z'],
    [
      'it already ran today',
      { lastBriefingOn: '2026-12-01' },
      '2026-12-01T09:00:00Z',
    ],
    ['another copy claimed the day', { claimed: 0 }, '2026-12-01T09:00:00Z'],
  ])('does nothing when %s', async (_why, options, now) => {
    const { service, dashboard, notifications } = make({
      board: busy,
      ...options,
    });
    await expect(service.runDue(at(now))).resolves.toEqual({
      sent: 0,
      quiet: 0,
    });
    expect(dashboard.get).not.toHaveBeenCalled();
    expect(notifications.sendBriefing).not.toHaveBeenCalled();
  });

  it("uses the workspace's own hour", async () => {
    const { service, notifications } = make({
      board: busy,
      settings: { briefingEnabled: true, briefingHour: 6 },
    });
    await service.runDue(at('2026-12-01T06:10:00Z'));
    expect(notifications.sendBriefing).toHaveBeenCalledTimes(1);
  });
});
