/**
 * What a workspace has chosen for its briefing and its customer updates, kept
 * in `OrganisationSettings.notificationSettings`. Everything is off until an
 * Admin turns it on.
 */
export type NotificationSettings = {
  /** Whether staff get the morning briefing email. */
  briefingEnabled: boolean;
  /** The hour of the day, in the workspace's own timezone, it is sent from. */
  briefingHour: number;
  /** Status codes whose drafted customer update is sent without waiting for staff. */
  autoSendStatuses: string[];
  /** Days a job must be predicted late before staff are warned. */
  lateWarningDays: number;
};

import { LATE_WARNING_DAYS, MAX_LATE_WARNING_DAYS } from '@vip/shared';

export const DEFAULT_BRIEFING_HOUR = 8;

export function readNotificationSettings(value: unknown): NotificationSettings {
  const raw =
    value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  const hour = raw.briefingHour;
  const late = raw.lateWarningDays;
  return {
    briefingEnabled: raw.briefingEnabled === true,
    briefingHour:
      typeof hour === 'number' &&
      Number.isInteger(hour) &&
      hour >= 0 &&
      hour <= 23
        ? hour
        : DEFAULT_BRIEFING_HOUR,
    autoSendStatuses: Array.isArray(raw.autoSendStatuses)
      ? [
          ...new Set(
            raw.autoSendStatuses.filter(
              (code): code is string => typeof code === 'string',
            ),
          ),
        ]
      : [],
    lateWarningDays:
      typeof late === 'number' &&
      Number.isInteger(late) &&
      late >= 0 &&
      late <= MAX_LATE_WARNING_DAYS
        ? late
        : LATE_WARNING_DAYS,
  };
}

/** The stored settings with some changed, keeping anything else that is there. */
export function withNotificationSettings(
  value: unknown,
  change: Partial<NotificationSettings>,
): Record<string, unknown> {
  const kept =
    value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  const defined = Object.fromEntries(
    Object.entries(change).filter(([, item]) => item !== undefined),
  );
  return { ...kept, ...readNotificationSettings({ ...kept, ...defined }) };
}

/** The date and the hour it is now in a timezone. An unknown timezone counts as UTC. */
export function localDateAndHour(
  now: Date,
  timezone: string,
): { date: string; hour: number } {
  const parts = (zone: string) =>
    new Intl.DateTimeFormat('en-CA', {
      timeZone: zone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(now);
  let found: Intl.DateTimeFormatPart[];
  try {
    found = parts(timezone);
  } catch {
    found = parts('UTC');
  }
  const part = (type: string) =>
    found.find((item) => item.type === type)?.value ?? '';
  return {
    date: `${part('year')}-${part('month')}-${part('day')}`,
    hour: Number(part('hour')),
  };
}
