/**
 * `/dates` — calendar and clock arithmetic. Pure: `Date`, `Intl` only.
 * No dependencies beyond `@leviro/toolkit-core`.
 */
export { type AgeResult, calculateAge } from './dates/age.js';
export {
  type CompiledCron,
  type CronNextRunOptions,
  cronNextRun,
  parseCron,
} from './dates/cron.js';
export { type DurationBreakdown, durationBetween } from './dates/duration.js';
export { gregorianToHijri, type HijriDate, hijriToGregorian } from './dates/hijri.js';
export {
  type DateToTimestamp,
  type FromTimestampOptions,
  fromDate,
  fromTimestamp,
  type TimestampParts,
  type TimestampUnit,
} from './dates/timestamp.js';
export {
  findMeetingSlots,
  getZoneInfo,
  type MeetingSlot,
  type MeetingSlotOptions,
  offsetLabel,
  wallToInstant,
  type ZoneInfo,
  zoneOffsetMs,
} from './dates/timezone.js';
