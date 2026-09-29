/**
 * What this file does:
 * Houses the timezone and interval helpers that scheduling services rely on.
 * What calls it:
 * Validation schemas and services in src/lib/validation/* and src/services/*.
 * What it calls:
 * Luxon DateTime/Interval.
 * One thing a junior engineer would likely get wrong when writing something similar:
 * Mixing local timestamps and UTC timestamps in the same comparison, which quietly corrupts conflict detection.
 */
import { DateTime, Interval } from "luxon";
import { AppError } from "@/lib/errors/app-error";

export function isValidIanaTimezone(timezone: string) {
  return DateTime.now().setZone(timezone).isValid;
}

export function toUtcInterval(localStartIso: string, durationMinutes: number, timezone: string) {
  if (!Number.isSafeInteger(durationMinutes) || durationMinutes <= 0 || durationMinutes > 1440 ||
      typeof timezone !== "string" || !isValidIanaTimezone(timezone))
    throw new AppError(400, "INVALID_INTERVAL", "A valid timezone and positive whole-minute duration are required.");
  const shape = typeof localStartIso === "string" && /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:\d{2})?$/.exec(localStartIso);
  if (!shape) throw new AppError(400, "INVALID_LOCAL_TIME", "Expected a local ISO date and time.");
  let start = DateTime.fromISO(localStartIso, { zone: timezone });
  const wallTime = shape[1] + ":" + (shape[2] ?? "00") + "." + (shape[3] ?? "").padEnd(3, "0");
  if (!start.isValid || start.toFormat("yyyy-MM-dd'T'HH:mm:ss.SSS") !== wallTime)
    throw new AppError(400, "INVALID_LOCAL_TIME", "The local time does not exist or its offset disagrees with the timezone.");
  // For an offset-free folded clock time, choose the earlier instant deterministically.
  if (!shape[4]) start = start.getPossibleOffsets().sort((a, b) => a.toMillis() - b.toMillis())[0];
  const end = start.plus({ minutes: durationMinutes });
  if (!end.isValid || end <= start) throw new AppError(400, "INVALID_INTERVAL", "The interval end is invalid.");
  return { startUtc: start.toUTC(), endUtc: end.toUTC(), localEndIso: end.toISO()! };
}

export function waitlistUtcWindow(input: { desiredDate: string; desiredStartTimeLocal: string; desiredEndTimeLocal: string; durationMinutes: number; timezone: string }) {
  const start = toUtcInterval(`${input.desiredDate}T${input.desiredStartTimeLocal}`, input.durationMinutes, input.timezone);
  const end = toUtcInterval(`${input.desiredDate}T${input.desiredEndTimeLocal}`, 1, input.timezone).startUtc;
  if (end <= start.startUtc || start.endUtc > end) throw new AppError(400, "INVALID_WAITLIST_WINDOW", "The requested duration must fit an increasing same-day window.");
  return { start: start.startUtc, end };
}

export function overlaps(leftStartIsoUtc: string, leftEndIsoUtc: string, rightStartIsoUtc: string, rightEndIsoUtc: string) {
  return Interval.fromDateTimes(DateTime.fromISO(leftStartIsoUtc), DateTime.fromISO(leftEndIsoUtc)).overlaps(
    Interval.fromDateTimes(DateTime.fromISO(rightStartIsoUtc), DateTime.fromISO(rightEndIsoUtc)),
  );
}

export function coerceDate(value: string, timezone: string) {
  const date = DateTime.fromISO(value, { zone: timezone });

  if (!date.isValid || !/^\d{4}-\d{2}-\d{2}$/.test(value) || date.toISODate() !== value) {
    throw new AppError(400, "INVALID_DATE", "The requested date is invalid.");
  }

  return date.startOf("day");
}
