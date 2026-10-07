# Trace a serializable retry from fresh reads

Start with a create-booking command that passes permission and runtime validation. The service enters atomic, and the transaction helper begins its first Serializable attempt. It constructs all five repositories using the supplied transaction client and gives them to a scoped service instance. That instance reads the resource, customer and overlap set before deciding whether to write.

Assume the first attempt receives a Prisma P2034 error because of a concurrent scheduling operation. The helper catches only that recognized code and starts another complete transaction attempt. It does not reuse the previous repositories, overlap result or tentative booking. The second attempt therefore repeats the business reads against its own transaction snapshot.

Now trace a successful cancellation with a compatible waitlist entry. The scoped service reads the current booking and captures its version, performs a conditional cancellation, appends the cancellation audit, evaluates entries in FIFO order and constructs a candidate interval. The candidate is checked against resource availability and conflicts before creating the replacement. Conditional ACTIVE promotion and its audit complete the workflow.

Inject a failure at the last audit. The production transaction rejects, so the callback cannot return a successful cancellation response. In the test fixture, the draft is discarded and the previously retained graph remains unchanged. Explain why a catch block that merely logged this failure and returned the canceled booking would violate the intended contract.

Finally inspect the retry exhaustion test. Three recognized serialization failures become a typed 409. An unrelated connection or application error is thrown immediately without blind retry. This bounded policy is suitable only because the callback contains local database work. Adding an external notification or provider action requires an idempotency or outbox design before that action can safely participate in retries.

## Source excerpt

From [src/services/bookingService.ts](../src/services/bookingService.ts), lines 37-40. Every write method calls it after its permission check and parse, for example `createBooking()` at line 76 and `cancelBooking()` at line 131.

```ts
  private atomic<T>(work: (service: BookingService) => Promise<T>): Promise<T> {
    return this.transaction(repos => work(new BookingService(repos.resource, repos.customer,
      repos.booking, repos.waitlist, repos.audit, this.transaction, true)));
  }
```

## Course navigation

[README](README.md) / [01-CODEBASE-MAP](01-CODEBASE-MAP.md) / [02-CONCEPTS](02-CONCEPTS.md) / [03-WORKED-CHANGE](03-WORKED-CHANGE.md) / [04-TESTING-AND-DEBUGGING](04-TESTING-AND-DEBUGGING.md) / [05-PRACTICE](05-PRACTICE.md) / [06-SOLUTIONS-AND-REVIEW](06-SOLUTIONS-AND-REVIEW.md) / [07-TRACE-LAB](07-TRACE-LAB.md) / [VERIFICATION](VERIFICATION.md)
