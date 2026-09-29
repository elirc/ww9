# Scheduling exercises with explicit invariants

Exercise one: cancel a UTC appointment from 10:00 to 11:00 and provide a New York waitlist window from 06:00 to 07:00 on a September date. Request thirty minutes. Predict the replacement's UTC interval, local timezone and duration before invoking the service. Then use a Tokyo window whose local date differs from UTC and explain why filtering candidates by one resource-local date would be unsafe.

Exercise two: create three entries with the same creation timestamp. Make the first too long for the released interval and give the other two compatible windows. Order their IDs deliberately. Verify the first compatible entry in the repository's deterministic ordering is promoted, while the others remain ACTIVE. The test should inspect stored linkage, not only the returned booking.

Exercise three: force the promotion audit to fail after cancellation, replacement creation and waitlist mutation. Compare the entire retained state with an independent before snapshot. Repeat with a conditional promotion failure. Both failures must abort the cancellation rather than leave a canceled source and an unexplained replacement.

Exercise four: inspect the actual updateSchedule where object. Remove expected version in a local experiment and identify the repository assertion that fails. Explain why increasing version in data cannot compensate for the missing predicate. Restore the condition and repeat the exercise for organization scope and CONFIRMED status.

Exercise five: pass an offset-free repeated local clock time around the autumn DST transition, then the two explicit valid offsets. Predict which instant the helper chooses in each case. A nonexistent spring-gap time must reject. Finally propose a disposable PostgreSQL concurrency test for two overlapping creates, keeping that proposed test separate from the in-memory fixture evidence already recorded.

## Course navigation

[README](README.md) / [01-CODEBASE-MAP](01-CODEBASE-MAP.md) / [02-CONCEPTS](02-CONCEPTS.md) / [03-WORKED-CHANGE](03-WORKED-CHANGE.md) / [04-TESTING-AND-DEBUGGING](04-TESTING-AND-DEBUGGING.md) / [05-PRACTICE](05-PRACTICE.md) / [06-SOLUTIONS-AND-REVIEW](06-SOLUTIONS-AND-REVIEW.md) / [07-TRACE-LAB](07-TRACE-LAB.md) / [VERIFICATION](VERIFICATION.md)
