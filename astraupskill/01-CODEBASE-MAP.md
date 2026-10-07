# Follow the transaction client through every repository

BookingService exposes list, create, reschedule and cancel methods. Permission checks remain at the service boundary. Create and reschedule parse their runtime schemas, while cancellation parses its reason. Mutation calls enter the atomic helper, which obtains transaction-scoped ResourceRepository, CustomerRepository, BookingRepository, WaitlistRepository and AuditLogRepository instances from scheduling-transaction.ts.

The scoped service instance executes the workflow without opening another transaction. Its repositories all use the Prisma transaction client. Reads that decide status, expected version, customer membership, availability and conflicts therefore occur inside the same boundary as the writes they authorize. List operations continue to use their ordinary organization-scoped read repository and validate optional date bounds.

BookingRepository encodes half-open conflict queries using startsAtUtc less than the requested end and endsAtUtc greater than the requested start. Schedule updates and cancellation now use updateMany with organizationId, booking ID, CONFIRMED status and expected version. A zero-row result raises a typed conflict before any follow-up read. WaitlistRepository similarly requires organization and ACTIVE status for promotion.

The transaction helper retries only Prisma P2034 serialization failures, at most three attempts. Each attempt receives newly constructed repository instances over the new transaction client. Unknown errors propagate without retry. The final exhausted conflict becomes a 409 application error. No external calendar, payment or notification operation is included in this retryable callback.

Time conversion lives in timezone.ts; availability rules and preview iteration live in availability.ts. AvailabilityService fetches the resource first so its day query uses the resource timezone rather than the organization timezone. WaitlistService validates the requested local window before creating a row and stores its audit in the same transaction. These paths share primitives without assuming that every caller's local date names the same UTC day.

## Source excerpt

From [src/lib/db/scheduling-transaction.ts](../src/lib/db/scheduling-transaction.ts), lines 10-29. The service side of the same boundary is `atomic()` at `src/services/bookingService.ts:37-40`, and the conditional writes are at `src/repositories/bookingRepository.ts:103-129` and `src/repositories/waitlistRepository.ts:70-76`.

```ts
export interface SchedulingRepositories {
  resource: ResourceRepository; customer: CustomerRepository; booking: BookingRepository;
  waitlist: WaitlistRepository; audit: AuditLogRepository;
}
export type SchedulingTransaction = <T>(work: (repositories: SchedulingRepositories) => Promise<T>) => Promise<T>;

// Only local database work belongs here: retrying external effects would need idempotency.
export const runSchedulingTransaction: SchedulingTransaction = async work => {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      return await prisma.$transaction(tx => work({ resource: new ResourceRepository(tx),
        customer: new CustomerRepository(tx), booking: new BookingRepository(tx),
        waitlist: new WaitlistRepository(tx), audit: new AuditLogRepository(tx) }),
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 15_000 });
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2034") throw error;
      if (attempt === 2) throw new AppError(409, "SCHEDULING_RETRY_EXHAUSTED", "The calendar changed concurrently. Retry the request.");
    }
  }
  throw new Error("Unreachable scheduling retry state.");
};
```

## Course navigation

[README](README.md) / [01-CODEBASE-MAP](01-CODEBASE-MAP.md) / [02-CONCEPTS](02-CONCEPTS.md) / [03-WORKED-CHANGE](03-WORKED-CHANGE.md) / [04-TESTING-AND-DEBUGGING](04-TESTING-AND-DEBUGGING.md) / [05-PRACTICE](05-PRACTICE.md) / [06-SOLUTIONS-AND-REVIEW](06-SOLUTIONS-AND-REVIEW.md) / [07-TRACE-LAB](07-TRACE-LAB.md) / [VERIFICATION](VERIFICATION.md)
