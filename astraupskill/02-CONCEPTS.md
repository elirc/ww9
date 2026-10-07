# Why a version increment is not a concurrency check

Incrementing a version tells a later reader that something changed. It does not stop two writers that both read the same earlier version. A concurrency condition requires the expected value in the write predicate. The completed schedule update and cancellation compare the version that was read inside the transaction and require the row to remain CONFIRMED in the same organization.

Serializable isolation addresses a different race: two commands can both observe an empty overlap query and try to insert conflicting bookings. The database may abort a transaction that cannot fit a serial ordering. The helper recognizes Prisma's serialization-conflict code and retries the whole database-only workflow with fresh reads. Retrying just the final insert would reuse decisions from a stale snapshot and would not provide the same contract.

A transaction also controls atomicity. Cancellation, its audit, replacement creation, conditional waitlist promotion and promotion audit are one unit. If a later audit or conditional promotion fails, the cancellation must not remain alone. The in-memory fixture models this by cloning a draft and publishing it only after the callback succeeds; production uses the Prisma transaction client.

Timezones introduce an independent correctness problem. A waitlist date and clock window belong to that request's timezone. They must be converted to UTC before comparison with the released interval. A thirty-minute request fitting inside a sixty-minute cancellation receives thirty minutes. It does not inherit the larger duration just because that time became free.

These guarantees require different evidence. Query-shape assertions verify expected version and tenant predicates. Workflow tests verify that all steps use scoped repositories and that a late failure prevents draft publication. A live database test would be required to measure PostgreSQL's actual behavior under competing transactions. The documentation keeps that final claim separate from the tests completed here.

## Source excerpt

From [src/repositories/bookingRepository.ts](../src/repositories/bookingRepository.ts), lines 122-130. `updateSchedule()` (lines 93-120) uses the same `where` shape. The senior note at line 107 still calls version checks future work, and is now out of date.

```ts
  async cancel(organizationId: string, bookingId: string, expectedVersion: number, cancellationReason: string) {
    const result = await this.db.booking.updateMany({
      where: { id: bookingId, organizationId, status: "CONFIRMED", version: expectedVersion },
      data: { status: "CANCELED", cancellationReason, version: { increment: 1 } },
    });
    if (result.count !== 1) throw new AppError(409, "BOOKING_CHANGED", "The booking changed before cancellation.");
    return (await this.findById(organizationId, bookingId))!;
  }
}
```

## Course navigation

[README](README.md) / [01-CODEBASE-MAP](01-CODEBASE-MAP.md) / [02-CONCEPTS](02-CONCEPTS.md) / [03-WORKED-CHANGE](03-WORKED-CHANGE.md) / [04-TESTING-AND-DEBUGGING](04-TESTING-AND-DEBUGGING.md) / [05-PRACTICE](05-PRACTICE.md) / [06-SOLUTIONS-AND-REVIEW](06-SOLUTIONS-AND-REVIEW.md) / [07-TRACE-LAB](07-TRACE-LAB.md) / [VERIFICATION](VERIFICATION.md)
