# Use transaction-aware fixtures without overstating them

The workflow fixture keeps bookings, waitlist entries and audit records in one state object. Each simulated transaction clones that object and gives the service repositories backed by the draft. Only a successful callback publishes the draft. Outer repositories are sentinels that throw if a mutation accidentally uses them, so a passing workflow proves the service switched to the scoped dependencies.

Cancellation tests cover a sixty-minute release promoting a thirty-minute New York request, deterministic FIFO selection, skipped incompatible entries, no eligible candidate and a late promotion-audit failure. The late failure compares the entire retained graph with the original snapshot. A repeated cancellation test issues two concurrent promises through the serialized fixture and verifies one replacement and one pair of audits. This checks orchestration under the fixture's model; it is not a live PostgreSQL concurrency result.

Create and reschedule tests cover adjacent half-open intervals, real conflict rejection, expected-version loss, direct malformed input, wrong organization and audit rollback. Waitlist creation checks that an impossible window fails before transaction entry and that a later audit failure rolls back the new request. A lead-time test injects the system clock and verifies that an otherwise matching request is skipped when its start is already too late.

The repository suite calls actual production repository methods with a mocked Prisma client and inspects their write predicates. It also exercises the real retry helper with recognized serialization errors, verifies three-attempt exhaustion and proves unrelated errors are not retried. Time tests cover DST gaps, both explicit offsets of a fold, date-boundary conversion and invalid slot steps.

When a test fails, inspect whether it concerns validation, time conversion, workflow ordering or query construction before broadening the fixture. TypeScript and lint checks run separately from Vitest. VERIFICATION records the terminal passing commands and actual totals accepted for the delivered source.

## Source excerpt

From [tests/repository-transactions.test.ts](../tests/repository-transactions.test.ts), lines 20-25. The in-memory transaction fixture is `fixture()` at `tests/scheduling-workflows.test.ts:13-39`; note its own comment at line 33 that it "is not evidence of live PostgreSQL isolation".

```ts
it("bounded serializable retry repeats only recognized serialization failures",async()=>{
 const collision=new Prisma.PrismaClientKnownRequestError("serialization",{code:"P2034",clientVersion:"6"});db.$transaction.mockRejectedValueOnce(collision).mockRejectedValueOnce(collision).mockImplementationOnce(async work=>work(db));
 expect(await runSchedulingTransaction(async repositories=>{await repositories.booking.cancel("org","book",1,"reason");return "saved";})).toBe("saved");expect(db.$transaction).toHaveBeenCalledTimes(3);expect(db.$transaction.mock.calls[0][1]).toEqual({isolationLevel:"Serializable",timeout:15000});
 vi.clearAllMocks();db.$transaction.mockRejectedValue(collision);await expect(runSchedulingTransaction(async()=>"unused")).rejects.toMatchObject({statusCode:409,code:"SCHEDULING_RETRY_EXHAUSTED"});expect(db.$transaction).toHaveBeenCalledTimes(3);
 vi.clearAllMocks();const unrelated=new Error("connection failed");db.$transaction.mockRejectedValue(unrelated);await expect(runSchedulingTransaction(async()=>"unused")).rejects.toBe(unrelated);expect(db.$transaction).toHaveBeenCalledTimes(1);
});
```

## Course navigation

[README](README.md) / [01-CODEBASE-MAP](01-CODEBASE-MAP.md) / [02-CONCEPTS](02-CONCEPTS.md) / [03-WORKED-CHANGE](03-WORKED-CHANGE.md) / [04-TESTING-AND-DEBUGGING](04-TESTING-AND-DEBUGGING.md) / [05-PRACTICE](05-PRACTICE.md) / [06-SOLUTIONS-AND-REVIEW](06-SOLUTIONS-AND-REVIEW.md) / [07-TRACE-LAB](07-TRACE-LAB.md) / [VERIFICATION](VERIFICATION.md)
