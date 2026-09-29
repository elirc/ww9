# A cancellation and its replacement belong together

This scheduler manages organization-scoped resources, customers, bookings and waitlist requests. A cancellation may release time and immediately promote a compatible request. That makes cancellation a compound workflow: the original booking changes, a replacement may be created, a waitlist entry changes status and audit records explain both actions.

The original service performed those steps through ordinary repository instances without one shared transaction. A later promotion or audit failure could leave the cancellation committed alone. Reschedule and cancel also wrote by ID after reading status, so version increments did not actually prevent a stale writer from changing a booking. The completed workflow runs through transaction-scoped repositories with Serializable isolation and bounded retry of recognized serialization failures.

Waitlist matching now compares UTC intervals constructed from each entry's own timezone. It scans active entries in deterministic creation order, with ID as a tie breaker, and skips malformed or ineligible requests. The replacement uses the request's duration rather than inheriting the entire canceled appointment. Availability, customer scope, lead time and conflicts are checked again before promotion, and the entry must still be ACTIVE when changed.

This course connects the service, transaction helper, repository predicates and time conversion rules. Tests use explicit transaction-aware fixtures and actual repository methods with a mocked Prisma client. They establish orchestration, rollback behavior in the fixture and query construction. They do not claim that a real PostgreSQL concurrency experiment was run for this project.

Read the timezone chapter before changing promotion. A local date in Tokyo can correspond to the previous UTC date, while a New York clock may repeat or skip a time around daylight saving. The helper rejects nonexistent wall times and defines an earlier-instant policy for offset-free ambiguous times. Keep those rules and the verification scope visible when extending the scheduling model.

## Course navigation

[README](README.md) / [01-CODEBASE-MAP](01-CODEBASE-MAP.md) / [02-CONCEPTS](02-CONCEPTS.md) / [03-WORKED-CHANGE](03-WORKED-CHANGE.md) / [04-TESTING-AND-DEBUGGING](04-TESTING-AND-DEBUGGING.md) / [05-PRACTICE](05-PRACTICE.md) / [06-SOLUTIONS-AND-REVIEW](06-SOLUTIONS-AND-REVIEW.md) / [07-TRACE-LAB](07-TRACE-LAB.md) / [VERIFICATION](VERIFICATION.md)
