import { AppError } from "@/lib/errors/app-error";
import { isValidIanaTimezone } from "@/lib/time/timezone";
/**
 * What this file does:
 * Implements timezone-aware slot generation and overlap checks for resources.
 * What calls it:
 * src/services/availabilityService.ts and src/services/bookingService.ts.
 * What it calls:
 * Luxon and the interval helpers in src/lib/time/timezone.ts.
 * One thing a junior engineer would likely get wrong when writing something similar:
 * Generating slots from stored UTC timestamps directly instead of reconstructing the day in the resource's local timezone.
 */
import { DateTime, Interval } from "luxon";

export type RuleWindow = {
  dayOfWeek: number;
  startTimeLocal: string;
  endTimeLocal: string;
};

export type BusyWindow = {
  startsAtUtc: Date;
  endsAtUtc: Date;
};

export type CandidateSlot = {
  startsAtUtc: string;
  endsAtUtc: string;
  startsAtLocal: string;
  endsAtLocal: string;
};

function toLocalDateTime(date: DateTime, time: string) {
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new AppError(400, "INVALID_RULE_TIME", "A valid local clock time is required.");
  const [hour, minute] = time.split(":").map(Number);
  return date.set({ hour, minute, second: 0, millisecond: 0 });
}

export function isSlotCoveredByRules(
  requestedLocalStart: DateTime,
  requestedLocalEnd: DateTime,
  rules: RuleWindow[],
) {
  if (!requestedLocalStart.isValid || !requestedLocalEnd.isValid || requestedLocalEnd <= requestedLocalStart) return false;
  return rules.some((rule) => {
    if (rule.dayOfWeek !== requestedLocalStart.weekday) {
      return false;
    }

    const ruleStart = toLocalDateTime(requestedLocalStart.startOf("day"), rule.startTimeLocal);
    const ruleEnd = toLocalDateTime(requestedLocalStart.startOf("day"), rule.endTimeLocal);
    return requestedLocalStart >= ruleStart && requestedLocalEnd <= ruleEnd;
  });
}

export function hasOverlap(candidate: Interval, busyWindows: BusyWindow[]) {
  return busyWindows.some((window) =>
    candidate.overlaps(
      Interval.fromDateTimes(
        DateTime.fromJSDate(window.startsAtUtc, { zone: "utc" }),
        DateTime.fromJSDate(window.endsAtUtc, { zone: "utc" }),
      ),
    ),
  );
}

export function generateSlotsForDay(params: {
  date: DateTime;
  timezone: string;
  durationMinutes: number;
  slotIntervalMinutes: number;
  rules: RuleWindow[];
  busyWindows: BusyWindow[];
}) {
  if (!params.date.isValid || !isValidIanaTimezone(params.timezone) ||
      ![params.durationMinutes, params.slotIntervalMinutes].every(value => Number.isSafeInteger(value) && value > 0 && value <= 1440))
    throw new AppError(400, "INVALID_SLOT_CONFIG", "Valid dates and positive whole-minute intervals are required.");
  const slots: CandidateSlot[] = [];
  const seen = new Set<string>();
  const { date, timezone, durationMinutes, slotIntervalMinutes, rules, busyWindows } = params;

  rules
    .filter((rule) => rule.dayOfWeek === date.weekday)
    .forEach((rule) => {
      const localDate = date.setZone(timezone);
      let cursor = toLocalDateTime(localDate, rule.startTimeLocal);
      const ruleEnd = toLocalDateTime(localDate, rule.endTimeLocal);
      if (ruleEnd <= cursor) throw new AppError(400, "INVALID_RULE_WINDOW", "Availability rules must increase within one day.");

      while (cursor.plus({ minutes: durationMinutes }) <= ruleEnd) {
        const end = cursor.plus({ minutes: durationMinutes });
        const utcInterval = Interval.fromDateTimes(cursor.toUTC(), end.toUTC());

        // ⚠️ SENIOR NOTE: overlap checks happen on UTC intervals so exception windows and bookings compare in one canonical timeline.
        const key = cursor.toUTC().toISO()!;
        if (!hasOverlap(utcInterval, busyWindows) && !seen.has(key)) {
          seen.add(key);
          slots.push({
            startsAtUtc: cursor.toUTC().toISO() ?? "",
            endsAtUtc: end.toUTC().toISO() ?? "",
            startsAtLocal: cursor.setZone(timezone).toISO() ?? "",
            endsAtLocal: end.setZone(timezone).toISO() ?? "",
          });
        }

        cursor = cursor.plus({ minutes: slotIntervalMinutes });
      }
    });

  return slots;
}
