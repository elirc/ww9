# Distinguish ineligibility from a failed transaction

The September New York request beginning at 06:00 corresponds to 10:00 UTC. With a thirty-minute duration, its replacement ends at 10:30 UTC even though the released appointment ends at 11:00. The stored booking retains the request timezone and calculated local endpoint. A Tokyo midnight request may correspond to the preceding UTC date, so each candidate's window must be converted before comparing dates or intervals.

FIFO applies among compatible entries. The repository orders creation time first and ID second. A request that is too long, outside the released window, blocked by availability or no longer inside lead-time rules is skipped during preflight. A later compatible entry can then win. Once a replacement is being written, a failed conditional promotion or audit is a transaction failure, not a reason to continue to another candidate.

The rollback comparison must include the source booking, replacement list, waitlist status and audits. Inspecting only the canceled source can miss an orphan replacement or a misleading event. The sentinel outer repositories provide another proof point: mutations must use the repositories created from the transaction client, not dependencies that happen to return similar values outside the boundary.

Expected version belongs in the where clause together with organization, ID and CONFIRMED status. The increment belongs in data after that predicate matches. Count zero is a conflict and must not trigger an unconditional fallback. Waitlist promotion applies the analogous ACTIVE condition.

For ambiguous local times without an offset, the helper selects the earlier possible instant deterministically. An explicit valid offset can select the later occurrence. An offset that disagrees with the supplied timezone's local wall time is rejected. Spring-gap round-trip mismatch is also rejected. Review those rules alongside the tests before changing how clients submit timestamps, and retain the distinction between checked conversion behavior and untested production database concurrency.

## Source excerpt

From [src/lib/time/timezone.ts](../src/lib/time/timezone.ts), lines 18-33. The gap and fold cases are pinned in `tests/time-boundaries.test.ts:5-12`.

```ts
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
```

## Course navigation

[README](README.md) / [01-CODEBASE-MAP](01-CODEBASE-MAP.md) / [02-CONCEPTS](02-CONCEPTS.md) / [03-WORKED-CHANGE](03-WORKED-CHANGE.md) / [04-TESTING-AND-DEBUGGING](04-TESTING-AND-DEBUGGING.md) / [05-PRACTICE](05-PRACTICE.md) / [06-SOLUTIONS-AND-REVIEW](06-SOLUTIONS-AND-REVIEW.md) / [07-TRACE-LAB](07-TRACE-LAB.md) / [VERIFICATION](VERIFICATION.md)
