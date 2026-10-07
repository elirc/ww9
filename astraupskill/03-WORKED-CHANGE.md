# Promote a compatible request on the UTC timeline

The original promotion logic filtered entries by the canceled booking's resource-local date, compared local clock strings and then copied the entire canceled interval. That could overlook a request whose own timezone named a different date, compare incompatible clocks or give a thirty-minute request a sixty-minute booking.

The completed method obtains active entries for the organization and resource across local dates. The repository orders by createdAt and ID, making the candidate sequence deterministic. For each entry, waitlistUtcWindow converts its desired start and end using its own timezone and verifies that its duration fits the increasing same-day window. Invalid stored entries are skipped rather than causing a valid cancellation to fail.

The candidate start is the later of the released start and the requested window start. Its end is calculated from the entry's duration. Both must fit inside the released interval and the requested window. The service then reloads scheduling context through transaction-scoped repositories to verify the customer, active resource, lead time, availability rules, exceptions and current conflicts.

A compatible candidate becomes a new booking with the entry's timezone and membership attribution. The waitlist update requires that the same organization-owned entry is still ACTIVE. The promotion audit follows inside the same transaction. If that conditional update loses or persistence fails, the whole cancellation workflow rolls back; it does not silently move on after creating an orphan replacement.

No eligible candidate is a normal result: cancellation commits with promotedBooking null and its cancellation audit. Malformed, missing-customer, blocked or stale-window candidates can be skipped during preflight. Database and audit failures are not treated as harmless ineligibility. The regression tests distinguish those outcomes and verify that the replacement duration, timezone and entry linkage are actually retained.

## Source excerpt

From [src/services/bookingService.ts](../src/services/bookingService.ts), lines 315-347. The UTC window helper it calls is `waitlistUtcWindow()` at `src/lib/time/timezone.ts:35-40`.

```ts
  private async promoteWaitlistIfPossible(session: RequestSession, booking: Awaited<ReturnType<BookingRepository["cancel"]>>) {
    // Scan active entries because their local dates may differ across timezones.
    const entries = await this.waitlistRepository.findActiveEntriesForResource(session.organizationId, booking.resourceId);
    for (const entry of entries) {
      let input: Parameters<BookingService["createBooking"]>[1];
      try {
        const window = waitlistUtcWindow(entry);
        const start = DateTime.fromMillis(Math.max(booking.startsAtUtc.getTime(), window.start.toMillis()), { zone: entry.timezone });
        const end = start.plus({ minutes: entry.durationMinutes });
        if (end.toMillis() > booking.endsAtUtc.getTime() || end > window.end) continue;
        input = createBookingSchema.parse({ resourceId: booking.resourceId, customerId: entry.customerId,
          startsAtLocal: start.toISO()!, timezone: entry.timezone, durationMinutes: entry.durationMinutes,
          notes: "Auto-promoted from waitlist after a cancellation." });
        await this.loadSchedulingContext(session, input.resourceId, input.customerId, input.startsAtLocal, input.timezone, input.durationMinutes);
      } catch (error) {
        // Stale, malformed or ineligible entries are skipped; database/audit failures abort cancellation.
        if (error instanceof AppError && [400, 404, 409].includes(error.statusCode)) continue;
        if (error instanceof ZodError) continue;
        throw error;
      }
      const context = toUtcInterval(input.startsAtLocal, input.durationMinutes, input.timezone);
      const promoted = await this.bookingRepository.create({ organizationId: session.organizationId, resourceId: input.resourceId,
        customerId: input.customerId, createdByMembershipId: entry.createdByMembershipId,
        startsAtUtc: context.startUtc.toJSDate(), endsAtUtc: context.endUtc.toJSDate(), timezone: input.timezone,
        localStart: input.startsAtLocal, localEnd: context.localEndIso, notes: input.notes });
      await this.waitlistRepository.promote(session.organizationId, entry.id, promoted.id);
      await this.auditLogRepository.create({ organizationId: session.organizationId, actorUserId: session.userId,
        action: "waitlist.promoted", entityType: "waitlistEntry", entityId: entry.id, metadata: { promotedBookingId: promoted.id } });
      return promoted;
    }
    return null;
  }
}
```

## Course navigation

[README](README.md) / [01-CODEBASE-MAP](01-CODEBASE-MAP.md) / [02-CONCEPTS](02-CONCEPTS.md) / [03-WORKED-CHANGE](03-WORKED-CHANGE.md) / [04-TESTING-AND-DEBUGGING](04-TESTING-AND-DEBUGGING.md) / [05-PRACTICE](05-PRACTICE.md) / [06-SOLUTIONS-AND-REVIEW](06-SOLUTIONS-AND-REVIEW.md) / [07-TRACE-LAB](07-TRACE-LAB.md) / [VERIFICATION](VERIFICATION.md)
