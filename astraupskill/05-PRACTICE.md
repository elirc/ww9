# Scheduling exercises with explicit invariants

Write each prediction down before you run anything. Check it against the cited source and tests.

1. **Goal:** Cancel a UTC appointment from 10:00 to 11:00, with a New York waitlist window of 06:00-07:00 on a September date and a 30-minute duration. Predict the replacement's UTC interval, timezone and duration. Then use a Tokyo window whose local date differs from the UTC date, and explain why filtering candidates by one resource-local date would be unsafe. **Check:** `tests/scheduling-workflows.test.ts:41-45` expects 10:00Z-10:30Z with timezone `America/New_York`. The repository query has no date filter (`src/repositories/waitlistRepository.ts:55-68`), and `waitlistUtcWindow()` converts each entry in its own zone (`src/lib/time/timezone.ts:35-40`).

2. **Goal:** Create three entries with the same creation timestamp. Make the first too long for the released interval, give the other two compatible windows, and order their IDs deliberately. Predict which entry is promoted. **Check:** the first compatible entry in `createdAt`, then `id` order wins (`waitlistRepository.ts:66`), and the others stay `ACTIVE`. Compare with `tests/scheduling-workflows.test.ts:46-50`, and assert the stored `promotedBookingId` linkage, not only the returned booking.

3. **Goal:** Force the promotion audit to fail after cancellation, replacement creation and waitlist mutation. Then repeat with a conditional promotion failure (`WAITLIST_CHANGED`). **Check:** both abort the whole cancellation. The retained state equals an independent before-snapshot (`tests/scheduling-workflows.test.ts:55-57`). The promotion failure is a 409 thrown after the preflight `try` block (`src/services/bookingService.ts:340`), so it is not skipped like an ineligible entry.

4. **Goal:** In a local experiment, remove `version: params.expectedVersion` from the `updateSchedule()` `where` (`src/repositories/bookingRepository.ts:105`). **Check:** `rescheduling and promotion reject a conditional loser without an unrestricted fallback` (`tests/repository-transactions.test.ts:12-16`) fails. Explain why `version: { increment: 1 }` in `data` cannot compensate. Restore the line and repeat for `organizationId` and `status: "CONFIRMED"`.

5. **Goal:** Pass `2026-11-01T01:30` in `America/New_York` with no offset, then with `-04:00` and `-05:00`, then the spring-gap time `2026-03-08T02:30`. Predict each result. **Check:** no offset gives the earlier instant, 05:30Z. `-05:00` gives 06:30Z. The gap time throws 400 `INVALID_LOCAL_TIME` (`tests/time-boundaries.test.ts:6-12`; implementation at `timezone.ts:24-29`).

6. **Goal:** Propose a disposable-PostgreSQL test for two overlapping creates. **Check:** the proposal asserts one stored booking, one 409 (`BOOKING_CONFLICT` or `SCHEDULING_RETRY_EXHAUSTED`), and no audit row for the loser. Keep it separate from the in-memory fixture evidence already recorded.

## Course navigation

[README](README.md) / [01-CODEBASE-MAP](01-CODEBASE-MAP.md) / [02-CONCEPTS](02-CONCEPTS.md) / [03-WORKED-CHANGE](03-WORKED-CHANGE.md) / [04-TESTING-AND-DEBUGGING](04-TESTING-AND-DEBUGGING.md) / [05-PRACTICE](05-PRACTICE.md) / [06-SOLUTIONS-AND-REVIEW](06-SOLUTIONS-AND-REVIEW.md) / [07-TRACE-LAB](07-TRACE-LAB.md) / [VERIFICATION](VERIFICATION.md)
